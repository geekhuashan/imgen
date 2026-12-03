#!/usr/bin/env node
import { Command } from "commander";
import { randomUUID, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { ensureValidToken, defaultCodexHome } from "./auth.js";
import {
  generate,
  edit,
  usageError,
  REQUEST_TIMEOUT_S,
  type GenOptions,
  type RequestContext,
} from "./images.js";
import { loadOrCreateIdentity } from "./fingerprint.js";
import { ImpersonatedSession } from "./http.js";
import { saveImages } from "./output.js";
import { drawWithWebSession, manageWebSession } from "./web-session.js";

interface CliOptions {
  image?: string[];
  out?: string;
  count: string;
  size: string;
  quality: string;
  background: string;
  model: string;
  imageModel: string;
  backend: string;
  reasoningEffort: string;
  codexHome: string;
}

function jitter(minMs: number, maxMs: number): Promise<void> {
  const ms = minMs + randomInt(maxMs - minMs);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateMany(
  count: number, out: string, draw: () => Promise<{ b64: string; size: string }>,
): Promise<void> {
  const images: string[] = [];
  let lastSize = "";
  for (let i = 0; i < count; i++) {
    if (i > 0) await jitter(1500, 5000);
    if (count > 1) process.stderr.write(`生成中 ${i + 1}/${count}…\n`);
    const result = await draw();
    images.push(result.b64);
    lastSize = result.size || lastSize;
  }
  const paths = saveImages(images, out);
  console.log(`✓ 已保存 ${paths.length} 张图片${lastSize ? `（${lastSize}）` : ""}：`);
  for (const path of paths) console.log(`  ${path}`);
}

async function run(prompt: string, opts: CliOptions): Promise<void> {
  const n = Number.parseInt(opts.count, 10);
  if (!Number.isInteger(n) || n < 1) {
    throw usageError(`-n/--count 必须是正整数，收到: ${opts.count}`);
  }
  const out = opts.out ?? `./image-${Math.floor(Date.now() / 1000)}.png`;
  const imagePaths = opts.image ?? [];
  if (opts.backend === "chatgpt-web") {
    if (opts.imageModel !== "auto" || opts.quality !== "auto" ||
        ["model", "reasoningEffort"].some(name => program.getOptionValueSource(name) === "cli")) {
      throw usageError("chatgpt-web 由 ChatGPT 网页选择模型和质量，请省略 --image-model、--quality、--model 和 --reasoning-effort。");
    }
    await generateMany(n, out, () => drawWithWebSession({
      prompt, imagePaths, size: opts.size, background: opts.background,
    }));
    return;
  }


  if (opts.backend !== "chatgpt" && opts.backend !== "openai-api" && opts.backend !== "cliproxy") {
    throw usageError(`--backend 只支持 chatgpt、chatgpt-web、openai-api 或 cliproxy，收到: ${opts.backend}`);
  }
  const backend = opts.backend;
  let accessToken: string;
  let accountId = "";
  let identity;
  let baseUrl: string | undefined;
  if (backend === "openai-api") {
    accessToken = process.env["OPENAI_API_KEY"]?.trim() ?? "";
    if (!accessToken) {
      throw usageError("使用 --backend openai-api 前，请先设置 OPENAI_API_KEY");
    }
  } else if (backend === "cliproxy") {
    baseUrl = process.env["IMGEN_CLIPROXY_BASE_URL"]?.trim() || undefined;
    accessToken = process.env["CLIPROXY_API_KEY"]?.trim() ?? "";
    const keyFile = process.env["IMGEN_CLIPROXY_KEY_FILE"]?.trim();
    if (!accessToken && keyFile) accessToken = readFileSync(keyFile, "utf8").trim();
    if (!baseUrl || !accessToken) {
      throw usageError(
        "使用 --backend cliproxy 前，请设置 IMGEN_CLIPROXY_BASE_URL（如 https://host/v1），以及 CLIPROXY_API_KEY 或 IMGEN_CLIPROXY_KEY_FILE",
      );
    }
  } else {
    ({ accessToken, accountId } = await ensureValidToken(opts.codexHome));
    identity = loadOrCreateIdentity(opts.codexHome);
  }

  // One TLS session for the entire CLI run (matches real Codex connection reuse)
  const session = new ImpersonatedSession(
    REQUEST_TIMEOUT_S,
    identity?.tls.ja3 ?? "auto",
    identity?.tls.akamai ?? "auto",
  );

  try {
    const ctx: RequestContext = {
      backend,
      baseUrl,
      session,
      token: accessToken,
      accountId,
      identity,
      sessionId: randomUUID(),
      threadId: randomUUID(),
    };

    const base: GenOptions = {
      prompt,
      model: opts.model,
      imageModel:
        backend === "openai-api" && opts.imageModel === "auto"
          ? "gpt-image-2.5-sunburst"
          : opts.imageModel,
      reasoningEffort: opts.reasoningEffort,
      size: opts.size,
      quality: opts.quality,
      background: opts.background,
    };
    await generateMany(n, out, () => imagePaths.length
      ? edit(ctx, { ...base, imagePaths })
      : generate(ctx, base));
  } finally {
    session.close();
  }
}

const program = new Command();
program
  .name("imgen")
  .description("Codex 图片生成 CLI（文生图 + 图生图）")
  .argument("<prompt>", "图片描述")
  .option("-i, --image <path...>", "输入图（给了即图生图，1~5 张，可多次）")
  .option("-o, --out <path>", "输出路径（默认 ./image-<时间戳>.png）")
  .option("-n, --count <num>", "生成数量", "1")
  .option("-s, --size <size>", "尺寸，如 1024x1024 / 3840x2160（最长边 ≤3840），默认 auto", "auto")
  .option("-q, --quality <q>", "low|medium|high|xhigh|max|auto", "auto")
  .option("-b, --background <bg>", "transparent|opaque|auto", "auto")
  .option("-m, --model <model>", "编排模型（负责调用图片工具）", "gpt-5.6-luna")
  .option(
    "--image-model <model>",
    "图片模型：auto|gpt-image-2.5-sunburst|gpt-image-2.5-flare；仅 openai-api 生效，chatgpt/cliproxy 固定 gpt-image-2-codex",
    "auto",
  )
  .option(
    "--backend <backend>",
    "chatgpt（Codex 订阅额度）|chatgpt-web（已登录的 Chrome）|openai-api（官方 API Key）|cliproxy（CLIProxy 账号池）；默认取 IMGEN_BACKEND",
    process.env["IMGEN_BACKEND"]?.trim() || "chatgpt",
  )
  .option(
    "--reasoning-effort <effort>",
    "low|medium|high|xhigh|max|ultra；仅 openai-api 下发，chatgpt/cliproxy 用模型默认值",
    "medium",
  )
  .option("--codex-home <dir>", "codex 目录", defaultCodexHome())
  .action(async (prompt: string, opts: CliOptions) => {
    await run(prompt, opts);
  });

program.command("web-session")
  .description("管理可复用的 Chrome 生图连接")
  .argument("<action>", "start | status | stop")
  .action(manageWebSession);

program.parseAsync(process.argv).catch((error: unknown) => {
  const e = error as { message?: string; exitCode?: number };
  console.error(`✗ ${e.message ?? String(error)}`);
  process.exit(typeof e.exitCode === "number" ? e.exitCode : 1);
});
