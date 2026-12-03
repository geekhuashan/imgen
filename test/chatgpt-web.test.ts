import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("chatgpt-web rejects a non-local Chrome endpoint even with an API credential present", () => {
  const run = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "--backend", "chatgpt-web", "test"], {
    env: {
      ...process.env,
      IMGEN_CHROME_CDP_URL: "https://example.test:9222",
      OPENAI_API_KEY: "YOUR_API_KEY",
    },
    encoding: "utf8",
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /只支持本机 Chrome DevTools/);
});

test("chatgpt-web rejects explicit image model selection", () => {
  const run = spawnSync(process.execPath, [
    "--import", "tsx", "src/cli.ts", "--backend", "chatgpt-web",
    "--image-model", "gpt-image-2.6-sunburst", "test",
  ], { encoding: "utf8" });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /由 ChatGPT 网页选择模型/);
});
