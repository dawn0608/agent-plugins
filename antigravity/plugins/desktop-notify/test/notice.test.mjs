import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { failure, parsePbtxtTitle, plain } from "../src/notice.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.join(pluginRoot, "src", "entry.mjs");
const setupScript = path.join(pluginRoot, "scripts", "setup.mjs");

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.DESKTOP_NOTIFY_SOUND;
  delete env.PLUGIN_DATA;
  delete env.AGY_SUPPRESS_NOTIFICATIONS;
  return { ...env, ...extra };
}

function run(bin, args, options = {}) {
  const { env, ...rest } = options;
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    timeout: 60000,
    env: cleanEnv(env),
    ...rest,
  });
  assert.equal(r.status, 0, [r.error, r.stdout, r.stderr].filter(Boolean).join("\n"));
  return r.stdout;
}

function preview(event, { rawPrefix = "", env = {} } = {}) {
  const out = run(process.execPath, [entry, "--preview"], {
    input: rawPrefix + JSON.stringify(event),
    env,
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
    assert.equal(preview(askFallback, { rawPrefix: "\uFEFF" }).title, askFallback.lastUserInput);
    assert.equal(
      preview({ ...askFallback, rootConversationId: "parent", conversationId: "child" }),
      null,
    );

    const decision = JSON.parse(
      run(process.execPath, [entry], {
        input: JSON.stringify(askOne),
        env: { AGY_SUPPRESS_NOTIFICATIONS: "1" },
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
          env: { AGY_SUPPRESS_NOTIFICATIONS: "1" },
        }),
      );
      assert.deepEqual(stopDecision, {});
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("plain 清理 ANSI、保留代码下划线并遮盖扩展凭据格式", () => {
    assert.equal(plain("\x1b[1m**加粗标题**\x1b[0m 与 `__init__` 以及 __强调__"), "加粗标题 与 __init__ 以及 强调");

    const googleKey = "AIza" + "AbCdEfGhIjKlMnOpQrStUvWxYz012345678";
    const awsKey = "AKIA" + "0123456789ABCDEF";
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123_-xyz";
    const redacted = plain(
      `g=${googleKey} aws=${awsKey} jwt=${jwt} password=topsecret refresh_token=ref12345 auth_token=auth9876`,
    );
    assert.ok(!redacted.includes(googleKey));
    assert.ok(!redacted.includes(awsKey));
    assert.ok(!redacted.includes("eyJhbGciOiJIUzI1NiJ9"));
    assert.ok(!redacted.includes("topsecret"));
    assert.ok(!redacted.includes("ref12345"));
    assert.ok(!redacted.includes("auth9876"));
  });

  test("failure 支持原型安全、字符串 error、尾随 JSON 文本与新增错误映射", () => {
    assert.equal(failure("constructor", "fallback"), "constructor");
    assert.equal(failure("toString", "fallback"), "toString");
    assert.equal(
      failure(
        'API Error: 429 {"error":{"message":"Rate limit reached"}} (request_id: req_123)',
        "fallback",
      ),
      "HTTP 429 · 请求频率超限",
    );
    assert.equal(failure('503 {"error":"overloaded"} trailing', "fallback"), "HTTP 503 · 服务过载");
    assert.equal(failure("HTTP 429 Resource Exhausted", "fallback"), "HTTP 429 · 资源配额已耗尽");
    assert.equal(failure("504 Gateway Timeout", "fallback"), "HTTP 504 · 网关超时");
    assert.equal(failure("403 Forbidden", "fallback"), "HTTP 403 · 访问被拒绝");
    assert.equal(failure("overloaded", "fallback"), "服务过载");
  });

  test(".pbtxt 标题解码、transcript 路径回退与大文件窗口扫描", () => {
    assert.equal(
      parsePbtxtTitle('title: "\\344\\270\\255\\346\\226\\207\\x20\\u6D4B\\u8BD5" " \\"OK\\" \'\\\'\\\\\\t\\n"'),
      '中文 测试 "OK" \'\'\\\t\n',
    );
    assert.equal(parsePbtxtTitle("title: '单引号\\344\\270\\255'\n  '拼接'"), "单引号中拼接");

    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "agy-notify-home-"));
    try {
      const cid = "11111111-2222-3333-4444-555555555555";
      const stateDir = path.join(fakeHome, ".gemini", "antigravity-cli");
      const annDir = path.join(stateDir, "annotations");
      const logsDir = path.join(stateDir, "brain", cid, ".system_generated", "logs");
      fs.mkdirSync(annDir, { recursive: true });
      fs.mkdirSync(logsDir, { recursive: true });

      fs.writeFileSync(
        path.join(annDir, cid + ".pbtxt"),
        'title: "\\344\\270\\255\\346\\226\\207\\344\\274\\232\\350\\257\\235" " #1"\n',
      );

      // 构造超过 200 KB 的大 transcript 文件：头部首条 USER_INPUT，中间大量无关事件，尾部最终回复
      const traceFile = path.join(logsDir, "transcript.jsonl");
      const lines = [JSON.stringify({ type: "USER_INPUT", content: "首条提问" })];
      const filler = JSON.stringify({ type: "TOOL_OUTPUT", content: "x".repeat(4000) });
      for (let i = 0; i < 60; i++) lines.push(filler);
      lines.push(JSON.stringify({ type: "USER_INPUT", content: "最新提问" }));
      lines.push(JSON.stringify({ type: "PLANNER_RESPONSE", status: "DONE", content: "大文件尾窗最终回复" }));
      fs.writeFileSync(traceFile, lines.join("\n") + "\n");

      const homeEnv = process.platform === "win32" ? { USERPROFILE: fakeHome } : { HOME: fakeHome };
      // 1) `.gemini/antigravity/` 路径回退到 `.gemini/antigravity-cli/` 且 `.pbtxt` 八进制 UTF-8 标题生效
      const legacyReportedPath = path.join(
        fakeHome,
        ".gemini",
        "antigravity",
        "brain",
        cid,
        ".system_generated",
        "logs",
        "transcript.jsonl",
      );
      assert.deepEqual(
        preview(
          {
            hookEventName: "Stop",
            fullyIdle: true,
            terminationReason: "NO_TOOL_CALL",
            conversationId: cid,
            transcriptPath: legacyReportedPath,
          },
          { env: homeEnv },
        ),
        { title: "中文会话 #1", body: "大文件尾窗最终回复" },
      );

      // 2) 移除 .pbtxt 并不传 transcriptPath，验证按 conversationId 推导路径并从头窗读取首条提问
      fs.rmSync(path.join(annDir, cid + ".pbtxt"));
      assert.deepEqual(
        preview(
          {
            hookEventName: "Stop",
            fullyIdle: true,
            terminationReason: "NO_TOOL_CALL",
            conversationId: cid,
          },
          { env: homeEnv },
        ),
        { title: "首条提问", body: "大文件尾窗最终回复" },
      );

      // 3) 缺少原生助手时，entry.mjs 向 stderr 输出初始化提示且 stdout 仍按协议放行
      if (process.platform === "darwin" || process.platform === "win32") {
        const emptyData = path.join(fakeHome, "empty-plugin-data");
        const r = spawnSync(process.execPath, [entry], {
          input: JSON.stringify({
            hookEventName: "PreToolUse",
            toolCall: { name: "ask_question", args: { questions: [{ question: "继续？" }] } },
            lastUserInput: "校验提示",
          }),
          encoding: "utf8",
          env: cleanEnv({ ...homeEnv, PLUGIN_DATA: emptyData }),
          timeout: 10000,
        });
        assert.equal(r.status, 0);
        assert.deepEqual(JSON.parse(r.stdout), { decision: "allow" });
        assert.match(r.stderr, /通知助手未初始化/);
        assert.ok(r.stderr.includes(`--data-dir "${emptyData}"`));
      }
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  test("setup.mjs 拒绝未知与缺失参数，并支持原生通知助手隔离安装与卸载", () => {
    const unknownFlag = spawnSync(process.execPath, [setupScript, "--uninstal"], {
      encoding: "utf8",
      env: cleanEnv(),
      timeout: 10000,
    });
    assert.equal(unknownFlag.status, 2);
    assert.match(unknownFlag.stderr, /未知参数/);

    const missingVal = spawnSync(process.execPath, [setupScript, "--data-dir"], {
      encoding: "utf8",
      env: cleanEnv(),
      timeout: 10000,
    });
    assert.equal(missingVal.status, 2);
    assert.match(missingVal.stderr, /缺少参数/);

    if (process.platform !== "darwin" && process.platform !== "win32") return;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-notify-setup-"));
    try {
      run(process.execPath, [setupScript, "--no-register", `--data-dir=${dataDir}`]);
      if (process.platform === "darwin") {
        const app = path.join(dataDir, "Antigravity CLI.app");
        const notifyBin = path.join(app, "Contents", "MacOS", "Notify");
        assert.ok(fs.existsSync(notifyBin));
        run("codesign", ["--verify", "--strict", app]);
        assert.match(run("otool", ["-L", notifyBin]), /CoreServices/);
        const badInput = spawnSync(notifyBin, [], { input: "{}", encoding: "utf8", timeout: 10000 });
        assert.equal(badInput.status, 2);

        const strictOut = path.join(dataDir, "notify-strict-check");
        run("clang", [
          "-Wall",
          "-Wextra",
          "-Werror",
          "-fobjc-arc",
          "-framework",
          "Foundation",
          "-framework",
          "UserNotifications",
          "-framework",
          "CoreServices",
          path.join(pluginRoot, "macos", "Notice.m"),
          "-o",
          strictOut,
        ]);
        const strictBad = spawnSync(strictOut, [], {
          input: "invalid-json",
          encoding: "utf8",
          timeout: 10000,
        });
        assert.equal(strictBad.status, 2);
        fs.rmSync(strictOut, { force: true });

        const customWav = path.join(dataDir, "sample.wav");
        fs.writeFileSync(customWav, Buffer.alloc(44));
        run(process.execPath, [
          setupScript,
          "--no-register",
          "--data-dir",
          dataDir,
          `--sound=${customWav}`,
        ]);
        assert.ok(fs.existsSync(path.join(app, "Contents", "Resources", "Notify.wav")));
        run("codesign", ["--verify", "--strict", app]);

        run(process.execPath, [
          setupScript,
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
        const psEnv = cleanEnv();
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
          { input: "\uFEFF" + JSON.stringify({ title: "合成测试 <&>\x07\uFFFF", body: "测试 🎉" }), env: psEnv },
        );
        assert.match(xml, /合成测试 &lt;&amp;&gt;/);
        assert.match(xml, /测试 🎉/);
        assert.match(xml, /appLogoOverride/);
      }
      run(process.execPath, [
        setupScript,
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
