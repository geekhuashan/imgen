import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
// Adapted from nothariharan/image-gen's CDP connection, reference upload and
// fresh-image detection. See THIRD-PARTY-NOTICES.md for attribution.
const IMAGES_URL = "https://chatgpt.com/images";
const CHATGPT_ORIGIN = new URL(IMAGES_URL).origin;
const GENERATED_IMAGE = '[data-message-author-role="assistant"] img, img[alt^="Generated image" i], img[alt^="已生成" i]';
async function chromeEndpoint() {
    const configured = process.env.IMGEN_CHROME_CDP_URL?.trim();
    if (configured) {
        let url;
        try {
            url = new URL(configured);
        }
        catch {
            throw new Error("IMGEN_CHROME_CDP_URL 必须是本机 Chrome 的 DevTools 地址。");
        }
        if (!["http:", "ws:"].includes(url.protocol) ||
            !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
            url.username || url.password) {
            throw new Error("IMGEN_CHROME_CDP_URL 只支持本机 Chrome DevTools 地址。");
        }
        return configured;
    }
    const activePortFile = join(homedir(), "Library", "Application Support", "Google", "Chrome", "DevToolsActivePort");
    const contents = await readFile(activePortFile, "utf8").catch(() => "");
    const [port, browserPath] = contents.trim().split(/\r?\n/);
    if (!port || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535 ||
        !browserPath || !/^\/devtools\/browser\/[\w-]+$/.test(browserPath)) {
        throw new Error("找不到已运行 Chrome 的 DevTools 连接。可在 chrome://inspect/#remote-debugging 启用连接，或设置 IMGEN_CHROME_CDP_URL。");
    }
    return `ws://127.0.0.1:${port}${browserPath}`;
}
async function attachReferences(page, paths) {
    if (paths.length === 0)
        return;
    if (paths.length > 5)
        throw new Error("参考图最多 5 张。");
    const inputs = page.locator('input[type="file"]');
    const multiple = page.locator('input[type="file"][multiple]').first();
    const input = await multiple.count() ? multiple : inputs.first();
    if (!(await input.count())) {
        const add = page.getByRole("button", { name: /add photos|add files|attach|upload|添加|上传|附件/i }).first();
        const chooser = page.waitForEvent("filechooser", { timeout: 12000 });
        await Promise.all([chooser.then(f => f.setFiles(paths.map(p => resolve(p)))), add.click({ timeout: 12000 })]);
    }
    else {
        await input.setInputFiles(paths.map(p => resolve(p)), { timeout: 12000 });
    }
    // A reference job must not silently turn into text-to-image.
    for (const path of paths) {
        const name = path.split(/[\\/]/).pop();
        await page.getByRole("img", { name, exact: true })
            .or(page.getByRole("button", { name }))
            .or(page.getByText(name, { exact: true })).first().waitFor({ timeout: 15000 }).catch(() => {
            throw new Error(`ChatGPT 未确认参考图已添加：${name}`);
        });
    }
}
export async function connectChatGPTWeb() {
    const endpoint = await chromeEndpoint();
    return chromium.connectOverCDP(endpoint, { timeout: 35000, noDefaults: true }).catch(() => {
        throw new Error("无法连接已运行的 Chrome。检查 DevTools 已启用，并在 Chrome 询问时允许连接。");
    });
}
export async function generateWithChatGPTWeb(options, sharedBrowser) {
    const browser = sharedBrowser ?? await connectChatGPTWeb();
    let page;
    try {
        const context = browser.contexts()[0];
        if (!context)
            throw new Error("Chrome 没有可用的已登录浏览上下文。");
        page = await context.newPage();
        await page.goto(IMAGES_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
        if (new URL(page.url()).origin !== CHATGPT_ORIGIN) {
            throw new Error("请先在 Chrome 登录 ChatGPT。");
        }
        // Uploading a reference switches the Images composer to edit mode.
        const composer = page.getByRole("textbox", {
            name: /describe a new image|describe or edit this image|(?:描述|编辑).*(?:图片|图像)/i,
        })
            .or(page.locator("#prompt-textarea")).first();
        await composer.waitFor({ timeout: 20000 }).catch(() => {
            throw new Error("ChatGPT 图像页未出现输入框。请检查登录状态、工作区的生图权限或浏览器验证。");
        });
        const account = page.getByRole("button", { name: /open profile menu|打开.*(?:个人资料|账号|账户).*菜单/i })
            .or(page.getByTestId("profile-button")).first();
        await account.waitFor({ timeout: 12000 }).catch(() => {
            throw new Error("ChatGPT 图像页没有显示已登录的账号菜单，请先在 Chrome 登录订阅账号。");
        });
        const previous = await page.locator(GENERATED_IMAGE).evaluateAll(images => images.map(image => image.currentSrc || image.src));
        await attachReferences(page, options.imagePaths);
        const prompt = [options.prompt];
        if (options.size !== "auto")
            prompt.push(`Requested canvas size or aspect ratio: ${options.size}.`);
        if (options.background !== "auto")
            prompt.push(`Requested background: ${options.background}.`);
        await composer.fill(prompt.join("\n\n"));
        await composer.locator("xpath=ancestor::form").locator('button[type="submit"]').click({ timeout: 20000 });
        const selected = await page.waitForFunction(({ selector, before }) => {
            if (document.querySelector('[data-testid="stop-button"]'))
                return false;
            const images = Array.from(document.querySelectorAll(selector));
            return images.reverse().find(img => {
                const src = img.currentSrc || img.src;
                if (!img.complete || img.naturalWidth < 256 || img.naturalHeight < 256 ||
                    !img.getClientRects().length || before.includes(src))
                    return false;
                try {
                    const url = new URL(src);
                    return url.origin === "https://chatgpt.com" ||
                        (url.protocol === "https:" && url.hostname.endsWith(".oaiusercontent.com"));
                }
                catch {
                    return false;
                }
            });
        }, { selector: GENERATED_IMAGE, before: previous }, { timeout: 240000, polling: 750 });
        const image = await selected.evaluate(async (node) => {
            const response = await fetch(node.currentSrc || node.src);
            if (!response.ok)
                throw new Error(`下载网页生图失败（HTTP ${response.status}）。`);
            const blob = await response.blob();
            const dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onerror = () => reject(new Error("读取网页图片失败。"));
                reader.onload = () => resolve(String(reader.result));
                reader.readAsDataURL(blob);
            });
            return { b64: dataUrl.slice(dataUrl.indexOf(",") + 1), size: `${node.naturalWidth}x${node.naturalHeight}` };
        });
        const bytes = Buffer.from(image.b64, "base64");
        if (!bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
            throw new Error("网页返回的文件不是 PNG。");
        }
        return image;
    }
    finally {
        await page?.close().catch(() => { });
        if (!sharedBrowser)
            await browser.close();
    }
}
