import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.join(pluginRoot, "src", "entry.mjs");

function run(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: 60000, ...options });
  assert.equal(r.status, 0, [r.error, r.stdout, r.stderr].filter(Boolean).join("\n"));
  return r.stdout;
}

function preview(event, rawPrefix = "") {
  const out = run(process.execPath, [entry, "--preview"], {
    input: rawPrefix + JSON.stringify(event),
  });
  return JSON.parse(out);
}

describe("Antigravity desktop-notify", () => {
  test("仅挂载 Stop 与 PreToolUse 钩子", () => {
    const hooks = JSON.parse(fs.readFileSync(path.join(pluginRoot, "hooks.json"), "utf8"));
    assert.deepEqual(Object.keys(hooks["desktop-notify"]).sort(), ["PreToolUse", "Stop"]);
  });

  test("提问、回复摘要、错误原因与过滤规则", () => {
    const askOne = {
      hookEventName: "PreToolUse",
      toolCall: { name: "ask_question", args: { questions: [{ question: "使用哪套方案？" }] } },
      lastUserInput: "合成测试 <&>",
    };
    assert.deepEqual(preview(askOne), {
      title: "合成测试 <&>",
      body: "需要回答：使用哪套方案？",
    });

    const askMany = {
      hookEventName: "PreToolUse",
      toolCall: {
        name: "ask_question",
        args: { questions: [{ question: "第一题" }, { question: "第二题" }] },
      },
      lastUserInput: "合成测试 <&>",
    };
    assert.deepEqual(preview(askMany), {
      title: "合成测试 <&>",
      body: "需要回答（2 题）：第一题",
    });

    const askFallback = {
      hookEventName: "PreToolUse",
      toolCall: { name: "ask_question", args: { questions: [{}, {}] } },
      lastUserInput: "合成测试 <&>",
    };
    assert.deepEqual(preview(askFallback), {
      title: "合成测试 <&>",
      body: "需要回答 2 个问题。",
    });
    assert.equal(preview(askFallback, "\uFEFF").title, askFallback.lastUserInput);
    assert.equal(
      preview({ ...askFallback, rootConversationId: "parent", conversationId: "child" }),
      null,
    );

    const decision = JSON.parse(
      run(process.execPath, [entry], {
        input: JSON.stringify(askOne),
        env: { ...process.env, AGY_SUPPRESS_NOTIFICATIONS: "1" },
      }),
    );
    assert.deepEqual(decision, { decision: "allow" });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-notify-test-"));
    try {
      const trace = path.join(dir, "fixture.jsonl");
      fs.writeFileSync(
        trace,
        [
          { type: "USER_INPUT", content: "测试主题" },
          { type: "PLANNER_RESPONSE", status: "DONE", content: "**完成**。\napi_key=examplevalue" },
        ]
          .map(JSON.stringify)
          .join("\n"),
      );
      const stop = {
        hookEventName: "Stop",
        fullyIdle: true,
        terminationReason: "NO_TOOL_CALL",
        transcriptPath: trace,
      };
      assert.deepEqual(preview(stop), {
        title: "测试主题",
        body: "完成。 api_key=[已隐藏]",
      });
      for (const change of [
        { fullyIdle: false },
        { lastUserInput: "另一次输入" },
        { continuationActive: true },
        { terminationReason: "USER_CANCELED" },
      ]) {
        assert.equal(preview({ ...stop, ...change }), null);
      }
      assert.equal(
        preview({ ...stop, terminationReason: "ERROR", error: "HTTP 429 Too Many Requests" }).body,
        "HTTP 429 · 请求频率超限",
      );
      assert.equal(preview({ ...stop, transcriptPath: path.join(dir, "missing") }), null);

      const stopDecision = JSON.parse(
        run(process.execPath, [entry], {
          input: JSON.stringify(stop),
          env: { ...process.env, AGY_SUPPRESS_NOTIFICATIONS: "1" },
        }),
      );
      assert.deepEqual(stopDecision, {});
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("原生通知助手隔离安装与卸载", () => {
    if (process.platform !== "darwin" && process.platform !== "win32") return;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-notify-setup-"));
    try {
      run(process.execPath, [
        path.join(pluginRoot, "scripts", "setup.mjs"),
        "--no-register",
        "--data-dir",
        dataDir,
      ]);
      if (process.platform === "darwin") {
        const app = path.join(dataDir, "Antigravity CLI.app");
        const notifyBin = path.join(app, "Contents", "MacOS", "Notify");
        assert.ok(fs.existsSync(notifyBin));
        run("codesign", ["--verify", "--strict", app]);
        assert.match(run("otool", ["-L", notifyBin]), /CoreServices/);
        const badInput = spawnSync(notifyBin, [], { input: "{}", encoding: "utf8", timeout: 10000 });
        assert.equal(badInput.status, 2);

        const customWav = path.join(dataDir, "sample.wav");
        fs.writeFileSync(customWav, Buffer.alloc(44));
        run(process.execPath, [
          path.join(pluginRoot, "scripts", "setup.mjs"),
          "--no-register",
          "--data-dir",
          dataDir,
          "--sound",
          customWav,
        ]);
        assert.ok(fs.existsSync(path.join(app, "Contents", "Resources", "Notify.wav")));
        run("codesign", ["--verify", "--strict", app]);

        run(process.execPath, [
          path.join(pluginRoot, "scripts", "setup.mjs"),
          "--no-register",
          "--data-dir",
          dataDir,
          "--default-sound",
        ]);
        assert.ok(!fs.existsSync(path.join(app, "Contents", "Resources", "Notify.wav")));
        run("codesign", ["--verify", "--strict", app]);
      } else {
        const icon = path.join(dataDir, "antigravity.png");
        assert.ok(fs.existsSync(icon));
        const psEnv = { ...process.env };
        for (const k of Object.keys(psEnv)) {
          if (k.toLowerCase() === "psmodulepath") delete psEnv[k];
        }
        const psBin = path.join(
          process.env.SystemRoot || "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        );
        const xml = run(
          fs.existsSync(psBin) ? psBin : "powershell.exe",
          [
            "-NoLogo",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            path.join(pluginRoot, "windows", "notify.ps1"),
            "-Preview",
            "-Icon",
            icon,
          ],
          { input: "\uFEFF" + JSON.stringify({ title: "合成测试 <&>\x07", body: "测试 🎉" }), env: psEnv },
        );
        assert.match(xml, /合成测试 &lt;&amp;&gt;/);
        assert.match(xml, /测试 🎉/);
        assert.match(xml, /appLogoOverride/);
      }
      run(process.execPath, [
        path.join(pluginRoot, "scripts", "setup.mjs"),
        "--uninstall",
        "--no-register",
        "--data-dir",
        dataDir,
      ]);
      assert.ok(!fs.existsSync(path.join(dataDir, "Antigravity CLI.app")));
      assert.ok(!fs.existsSync(path.join(dataDir, "antigravity.png")));
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
