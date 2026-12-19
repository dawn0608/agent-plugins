import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { notice, plain } from "../src/notice.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.join(pluginRoot, "src", "entry.mjs");
const setupScript = path.join(pluginRoot, "scripts", "setup.mjs");

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.DESKTOP_NOTIFY_SOUND;
  delete env.CLAUDE_PLUGIN_DATA;
  delete env.CLAUDE_SUPPRESS_NOTIFICATIONS;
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

describe("Claude desktop-notify", () => {
  test("hooks.json 为全部 4 个命令钩子设置 15 秒超时", () => {
    const config = JSON.parse(
      fs.readFileSync(path.join(pluginRoot, "hooks", "hooks.json"), "utf8"),
    );
    assert.deepEqual(Object.keys(config.hooks).sort(), [
      "Notification",
      "PreToolUse",
      "Stop",
      "StopFailure",
    ]);
    for (const entries of Object.values(config.hooks)) {
      for (const group of entries) {
        for (const hook of group.hooks) {
          assert.equal(hook.timeout, 15);
        }
      }
    }
  });

  test("结束、提问、计划审批、MCP 与失败事件", async () => {
    assert.deepEqual(
      await notice(
        {
          hook_event_name: "Stop",
          cwd: "/example",
          last_assistant_message: "**完成**",
        },
        {},
      ),
      { title: "example", body: "完成" },
    );
    assert.deepEqual(
      await notice(
        {
          hook_event_name: "PreToolUse",
          cwd: "/example",
          tool_name: "AskUserQuestion",
          tool_input: { questions: [{ question: "选择哪个方案？" }] },
        },
        {},
      ),
      { title: "example", body: "需要回答：选择哪个方案？" },
    );
    assert.deepEqual(
      await notice(
        {
          hook_event_name: "PreToolUse",
          cwd: "/example",
          tool_name: "AskUserQuestion",
          tool_input: { questions: [{ question: "第一题" }, { question: "第二题" }] },
        },
        {},
      ),
      { title: "example", body: "需要回答（2 题）：第一题" },
    );
    assert.deepEqual(
      await notice(
        {
          hook_event_name: "PreToolUse",
          tool_name: "AskUserQuestion",
          tool_input: { questions: [{}, {}] },
        },
        {},
      ),
      { title: "需要你的输入", body: "需要回答 2 个问题。" },
    );
    assert.deepEqual(
      await notice(
        {
          hook_event_name: "Notification",
          cwd: "/example",
          notification_type: "permission_prompt",
          message: "Claude Code needs your approval for the plan",
        },
        {},
      ),
      { title: "example", body: "计划已就绪，需要批准。" },
    );
    assert.deepEqual(
      await notice(
        {
          hook_event_name: "Notification",
          notification_type: "permission_prompt",
          message: "Claude Code needs your approval for the plan",
        },
        {},
      ),
      { title: "计划审批", body: "计划已就绪，需要批准。" },
    );
    assert.equal(
      await notice(
        {
          hook_event_name: "Notification",
          notification_type: "permission_prompt",
          message: "Claude Code needs your permission to use Bash",
        },
        {},
      ),
      null,
    );
    assert.deepEqual(
      await notice(
        {
          hook_event_name: "Notification",
          cwd: "/example",
          notification_type: "elicitation_dialog",
          message: "An MCP server needs your input",
        },
        {},
      ),
      { title: "example", body: "MCP 表单：请填写服务请求的表单。" },
    );
    assert.deepEqual(
      await notice(
        {
          hook_event_name: "Notification",
          cwd: "/example",
          notification_type: "elicitation_url_dialog",
          message: "请完成 OAuth 授权",
        },
        {},
      ),
      { title: "example", body: "MCP 确认：请完成 OAuth 授权" },
    );
    assert.equal(
      (
        await notice(
          {
            hook_event_name: "StopFailure",
            error_details: "503 Service unavailable",
          },
          {},
        )
      ).body,
      "HTTP 503 · 服务暂时不可用",
    );
    assert.equal(
      (await notice({ hook_event_name: "StopFailure", error: "overloaded" }, {})).body,
      "服务过载",
    );
    assert.equal(
      (await notice({ hook_event_name: "StopFailure", error: "verification_required" }, {})).body,
      "需要账号验证",
    );
    assert.equal(
      (
        await notice(
          {
            hook_event_name: "StopFailure",
            error_details:
              'API Error: 429 {"error":{"message":"Rate limit reached"}} (request_id: req_123)',
          },
          {},
        )
      ).body,
      "HTTP 429 · 请求频率超限",
    );
    assert.equal(
      (
        await notice(
          {
            hook_event_name: "StopFailure",
            error_details: "504 Gateway Timeout",
          },
          {},
        )
      ).body,
      "HTTP 504 · 网关超时",
    );
    assert.equal(
      (
        await notice(
          {
            hook_event_name: "StopFailure",
            error_details: "403 Forbidden",
          },
          {},
        )
      ).body,
      "HTTP 403 · 访问被拒绝",
    );
    assert.equal(
      (
        await notice(
          {
            hook_event_name: "StopFailure",
            error_details: "HTTP 429 Resource Exhausted",
          },
          {},
        )
      ).body,
      "HTTP 429 · 资源配额已耗尽",
    );
    // 原型链查找安全
    assert.equal(
      (await notice({ hook_event_name: "StopFailure", error: "constructor" }, {})).body,
      "constructor",
    );
    assert.equal(
      (await notice({ hook_event_name: "StopFailure", error_details: "toString" }, {})).body,
      "toString",
    );
  });

  test("凭据遮盖、ANSI/Markdown 清理、静音与子会话过滤", async () => {
    assert.equal(plain("\x1b[1m**加粗**\x1b[0m 与 `__init__` 以及 __强调__"), "加粗 与 __init__ 以及 强调");
    const googleKey = "AIza" + "AbCdEfGhIjKlMnOpQrStUvWxYz012345678";
    const awsKey = "AKIA" + "0123456789ABCDEF";
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123_-xyz";
    const redacted = plain(
      `api_key=examplecredential g=${googleKey} aws=${awsKey} jwt=${jwt} password=topsecret refresh_token=ref12345 auth_token=auth9876`,
    );
    assert.ok(!redacted.includes("examplecredential"));
    assert.ok(!redacted.includes(googleKey));
    assert.ok(!redacted.includes(awsKey));
    assert.ok(!redacted.includes("eyJhbGciOiJIUzI1NiJ9"));
    assert.ok(!redacted.includes("topsecret"));
    assert.ok(!redacted.includes("ref12345"));
    assert.ok(!redacted.includes("auth9876"));

    const event = { hook_event_name: "Stop", last_assistant_message: "hello" };
    assert.equal(await notice({ ...event, agent_id: "child" }, {}), null);
    assert.equal(await notice(event, { CLAUDE_SUPPRESS_NOTIFICATIONS: "1" }), null);
  });

  test("自动标题、手动标题、大文件预过滤、中断过滤与未完成待办放行", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-notify-test-"));
    try {
      const file = path.join(dir, "session.jsonl");
      const add = (row) => fs.appendFileSync(file, JSON.stringify(row) + "\n");
      const event = {
        hook_event_name: "Stop",
        session_id: "session",
        transcript_path: file,
        last_assistant_message: "done",
      };
      // 写入大量可预过滤的侧链、元数据、工具结果与助手大行
      add({ type: "user", isSidechain: true, message: { content: "侧链不应作为标题" } });
      add({ type: "user", isMeta: true, message: { content: "元数据不应作为标题" } });
      add({
        type: "user",
        toolUseResult: { stdout: "x".repeat(50000) },
        message: { content: [{ type: "tool_result", content: "y".repeat(50000) }] },
      });
      add({ type: "assistant", message: { content: "z".repeat(80000) } });
      add({ type: "user", message: { content: "真实首条提问" } });
      assert.equal((await notice(event, {})).title, "真实首条提问");

      add({ type: "ai-title", aiTitle: "自动标题" });
      assert.equal((await notice(event, {})).title, "自动标题");
      add({ type: "custom-title", customTitle: "项目" });
      assert.equal((await notice(event, {})).title, "项目");
      assert.equal(
        (
          await notice(
            {
              hook_event_name: "Notification",
              session_id: "session",
              transcript_path: file,
              notification_type: "permission_prompt",
              message: "Claude Code needs your approval for the plan",
            },
            {},
          )
        ).title,
        "项目",
      );
      add({
        type: "user",
        message: { content: "[Request interrupted by user]" },
      });
      // Stop 会因用户中断静默，但非 Stop 事件仍正常通知
      assert.equal(await notice(event, {}), null);
      assert.equal(
        (
          await notice(
            {
              hook_event_name: "PreToolUse",
              session_id: "session",
              transcript_path: file,
              tool_name: "AskUserQuestion",
              tool_input: { questions: [{ question: "确认？" }] },
            },
            {},
          )
        ).title,
        "项目",
      );
      add({ type: "user", message: { content: "继续" } });
      add({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              name: "TodoWrite",
              input: { todos: [{ status: "pending" }] },
            },
          ],
        },
      });
      assert.deepEqual(await notice(event, {}), { title: "项目", body: "done" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("entry.mjs --preview、缺失助手提示、setup 参数校验与隔离安装卸载", () => {
    const payload = JSON.stringify({
      hook_event_name: "Stop",
      cwd: "/tmp/example",
      last_assistant_message: "hello world",
    });
    const out = run(process.execPath, [entry, "--preview"], {
      input: "\uFEFF" + payload,
    });
    assert.deepEqual(JSON.parse(out), { title: "example", body: "hello world" });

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
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-notify-setup-"));
    try {
      const missingRun = spawnSync(process.execPath, [entry], {
        input: payload,
        encoding: "utf8",
        env: cleanEnv({ CLAUDE_PLUGIN_DATA: dataDir }),
        timeout: 10000,
      });
      assert.equal(missingRun.status, 0);
      assert.match(missingRun.stderr, /通知助手未初始化/);
      assert.ok(missingRun.stderr.includes(`--data-dir "${dataDir}"`));

      run(process.execPath, [setupScript, "--no-register", `--data-dir=${dataDir}`]);
      if (process.platform === "darwin") {
        const app = path.join(dataDir, "Claude Code.app");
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
        const icon = path.join(dataDir, "Claude.png");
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
          { input: "\uFEFF" + JSON.stringify({ title: "测试 <&>\x07\uFFFF", body: "完成 🎉" }), env: psEnv },
        );
        assert.match(xml, /测试 &lt;&amp;&gt;/);
        assert.match(xml, /完成 🎉/);
        assert.match(xml, /appLogoOverride/);
      }
      run(process.execPath, [
        setupScript,
        "--uninstall",
        "--no-register",
        "--data-dir",
        dataDir,
      ]);
      assert.ok(!fs.existsSync(path.join(dataDir, "Claude Code.app")));
      assert.ok(!fs.existsSync(path.join(dataDir, "Claude.png")));
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
