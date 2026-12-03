import { spawn } from "node:child_process";
import { lstat, mkdir, unlink } from "node:fs/promises";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright-core";
import { connectChatGPTWeb, generateWithChatGPTWeb, type WebImageOptions } from "./chatgpt-web.js";

const directory = join(homedir(), ".cache", "imgen-web");
const socket = join(directory, "chrome.sock");

interface SessionStatus {
  connected: boolean;
  pending: number;
}

interface WebImage {
  b64: string;
  size: string;
}

function callSession<T>(route: string, data?: WebImageOptions): Promise<T> {
  return new Promise((resolveReply, rejectReply) => {
    const req = request({ socketPath: socket, path: route, method: data ? "POST" : "GET" }, response => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("error", rejectReply);
      response.on("end", () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (response.statusCode !== 200) throw new Error(payload.error);
          resolveReply(payload as T);
        } catch (error) {
          rejectReply(error);
        }
      });
    });
    req.on("error", rejectReply);
    req.setTimeout(360000, () => req.destroy(new Error("等待本地网页生图会话超时。")));
    req.end(data ? JSON.stringify(data) : undefined);
  });
}

function missingSession(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ECONNREFUSED";
}

async function ensureSession(): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const dir = await lstat(directory);
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0) {
    throw new Error("imgen 网页会话目录必须由当前用户拥有，且仅对当前用户可访问。");
  }

  // Node normally removes its socket on close. Recover an abandoned socket
  // after a crash, but do not unlink another process's newly bound socket.
  const previous = await lstat(socket).catch(() => undefined);
  try {
    await callSession<SessionStatus>("/status");
    return;
  } catch (error) {
    if (!missingSession(error)) throw error;
    if (previous?.isSocket() && (error as NodeJS.ErrnoException).code === "ECONNREFUSED") {
      const current = await lstat(socket).catch(() => undefined);
      if (current?.ino === previous.ino && current.dev === previous.dev &&
          current.ctimeMs === previous.ctimeMs) {
        await unlink(socket).catch(error => {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        });
      }
    }
  }
  const entry = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [
    ...(entry.endsWith(".ts") ? process.execArgv : []), entry, "--worker",
  ], { detached: true, stdio: "ignore" });
  child.unref();

  for (let i = 0; i < 40; i++) {
    try {
      await callSession<SessionStatus>("/status");
      return;
    } catch (error) {
      if (!missingSession(error)) throw error;
      await delay(125);
    }
  }
  throw new Error("无法启动 imgen 本地网页会话。");
}

export async function drawWithWebSession(options: WebImageOptions): Promise<WebImage> {
  // An explicit endpoint belongs to just this invocation.
  if (process.env.IMGEN_CHROME_CDP_URL?.trim()) return generateWithChatGPTWeb(options);
  await ensureSession();
  return callSession<WebImage>("/generate", {
    ...options,
    imagePaths: options.imagePaths.map(path => resolve(path)),
  });
}

export async function manageWebSession(action: string): Promise<void> {
  if (action === "start") await ensureSession();
  if (action !== "start" && action !== "status" && action !== "stop") {
    throw new Error("请使用 imgen web-session start、status 或 stop。");
  }
  try {
    const status = await callSession<SessionStatus>(`/${action}`);
    console.log(action === "stop" ? "已断开 imgen 的 Chrome 连接。" :
      status.connected ? `Chrome 已连接，可复用（排队和进行中：${status.pending}）。` : "Chrome 尚未连接。");
  } catch (error) {
    if (action === "start" || !missingSession(error)) throw error;
    console.log("当前没有 imgen 网页会话。");
  }
}

async function executeRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const worker = sessionWorker;
  if (req.method === "GET" && req.url === "/status") {
    res.end(JSON.stringify(worker.status()));
    return;
  }
  if (req.method === "GET" && req.url === "/stop") {
    if (worker.status().pending) throw new Error("有网页生图任务正在运行，请稍后断开。");
    res.end(JSON.stringify({ connected: false, pending: 0 }));
    await worker.shutdown();
    return;
  }
  if (req.method === "GET" && req.url === "/start") {
    await worker.enqueue(async () => { await worker.connection(); });
    res.end(JSON.stringify(worker.status()));
    return;
  }
  if (req.method === "POST" && req.url === "/generate") {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const options = JSON.parse(Buffer.concat(chunks).toString("utf8")) as WebImageOptions;
    const result = await worker.enqueue(async () => generateWithChatGPTWeb(options, await worker.connection()));
    res.end(JSON.stringify(result));
    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: "未知的网页会话操作。" }));
}

const server = createServer((req, res) => {
  void executeRequest(req, res).catch((error: unknown) => {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  });
});

let browser: Browser | undefined;
let pending = 0;
let work = Promise.resolve();
const sessionWorker = {
  status: (): SessionStatus => ({ connected: browser?.isConnected() ?? false, pending }),
  async connection(): Promise<Browser> {
    if (!browser?.isConnected()) browser = await connectChatGPTWeb();
    return browser;
  },
  enqueue<T>(task: () => Promise<T>): Promise<T> {
    pending++;
    const result = work.then(task).finally(() => { pending--; });
    work = result.then(() => undefined, () => undefined);
    return result;
  },
  async shutdown(): Promise<void> {
    server.close();
    await browser?.close().catch(() => {});
  },
};

if (process.argv[2] === "--worker" &&
    process.argv[1] === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  server.on("error", () => { process.exitCode = 1; });
  server.listen(socket);
}
