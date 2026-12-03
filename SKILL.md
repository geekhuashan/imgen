---
name: imgen
description: Generate or edit raster images with the imgen CLI (outputs PNG). Use this WHENEVER the user wants to create/generate/draw/make an image, picture, logo, icon, illustration, wallpaper, sticker, avatar, or art from a text description — OR edit/modify/restyle/change an existing image (img2img). Triggers on phrasings like "画一张…", "生成一张…图", "做个 logo / 图标 / 贴纸", "把这张图改成…", "P 成…", "give me a picture of…", "turn this photo into…", "make me an image of…" — even when the user never says "imgen". Do NOT use for charts / diagrams / flowcharts (use code or mermaid), UI mockups / web pages (use frontend-design), or SVG vector graphics.
allowed-tools: Bash, Read
---

# imgen — 图片生成 / 编辑

用 `imgen` CLI 从文字生成图片，或对已有图片做编辑（图生图）。产出 PNG 文件。

## 何时用 / 不用

- **用**：文生图（"画/生成一张 X"）、图生图（"把这张图改成 X"）、logo / 图标 / 插画 / 壁纸 / 贴纸 / 头像 等位图。
- **不用**：图表 / 流程图 / 架构图（用代码或 mermaid）、UI 界面 / 网页（用 frontend-design）、SVG 矢量图。

## 文生图

```bash
imgen "<prompt，英文质量更好>" -o <输出.png>
```

## 图生图（编辑已有图）

用户给了图、或上文刚生成过图、或要"改这张"，把输入图给 `-i`：

```bash
imgen "<想怎么改>" -i <输入.png> -o <输出.png>
```

多张输入：`-i a.png -i b.png`（1~5 张）。

## 参数

| 参数 | 说明 |
|---|---|
| `-s, --size` | 如 `1024x1024` / `1024x1536` / `3840x2160`(4K)；最长边 ≤ 3840；默认 auto |
| `-q, --quality` | `low` / `medium` / `high` / `xhigh` / `max` / `auto`（默认 auto） |
| `-b, --background` | `transparent`（透明，做贴纸/图标）/ `opaque` / `auto` |
| `-n, --count` | 生成数量（>1 输出 `out-1.png` `out-2.png`…） |
| `--image-model` | 仅 `openai-api` 生效：`gpt-image-2.5-sunburst`（精细编辑/最终图）或 `gpt-image-2.5-flare`（快速日常出图）；默认 auto |
| `--backend` | `chatgpt` 用 Codex 订阅额度（默认）；`chatgpt-web` 用已登录 Chrome 的 ChatGPT「图像」；`openai-api` 需 `OPENAI_API_KEY` |

用户指定 ChatGPT 网页或订阅版 Images 时用 `imgen "<prompt>" --backend chatgpt-web -o out.png`。需要已登录 ChatGPT 的 Chrome 和已启用的本机 DevTools 连接。首次允许后复用连接，可用 `imgen web-session status` 查看、`imgen web-session stop` 断开。网页选择生图版本和质量，`-s` 和 `-b` 写入提示词。网页模式失败时直接报告错误。

## 流程

1. **判类型**：有输入图 → 图生图（`-i`）；否则文生图。
2. **选输出路径**：用户没指定就放当前目录、起个语义化文件名（如 `fox.png`）。
3. **把中文需求转成英文 prompt**（对英文响应更好），保留用户要的风格/构图细节。
4. **跑命令**：约 15-30 秒/张，给足超时（Bash `timeout` 设 180000 左右）。
5. **展示**：生成后用 **Read 工具读这张 PNG** 直接展示给用户，并报保存路径。
6. **失败**：把 imgen 的报错原样转达（401/403=账号问题、429=限流、400=参数如尺寸超限）。

明确要求 GPT Image 2.5 时使用官方 API 后端，并根据任务选择模型：

```bash
imgen "<prompt>" --backend openai-api --image-model gpt-image-2.5-sunburst -q high -o <输出.png>
```

不要把 `-m/--model` 当成图片模型；它只选择负责调用图片工具的编排模型。`chatgpt` 和 `cliproxy` 后端固定使用 `gpt-image-2-codex`，`--image-model` 和 `--reasoning-effort` 在这两个后端不生效，成功出图不能当作使用了 GPT Image 2.5 或 2.6 的证据。

## 例子

**Example 1 — 文生图**
用户：帮我画一张雪地里的红色狐狸，竖版
```bash
imgen "a red fox sitting in deep snow, cinematic, soft morning light" -s 1024x1536 -o fox.png
```
然后 Read `fox.png` 给用户看。

**Example 2 — 图生图**
用户：把 fox.png 改成夜晚霓虹风
```bash
imgen "make it nighttime with neon lighting, keep the fox and composition" -i fox.png -o fox-neon.png
```

**Example 3 — 透明贴纸**
用户：做个猫咪贴纸，要透明背景
```bash
imgen "a cute cartoon cat sticker, bold clean outline" -b transparent -o cat.png
```

## 注意

- 默认 `chatgpt` 后端需已完成 Codex CLI 登录；`openai-api` 后端需设置 `OPENAI_API_KEY`，两条认证链路互不替代。
- 分辨率上限：最长边 **3840px**（4K UHD `3840x2160` 可，`4096` 会被拒）。
