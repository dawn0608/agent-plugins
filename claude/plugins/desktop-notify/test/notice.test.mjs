import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { notice, plain } from "../src/notice.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function run(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: 60000, ...options });
  assert.equal(r.status, 0, [r.error, r.stdout, r.stderr].filter(Boolean).join("\n"));
  return r.stdout;
}

describe("Claude desktop-notify", () => {
  test("结束、提问、审批与失败事件", async () => {
    assert.equal(
      (
        await notice({
          hook_event_name: "Stop",
          cwd: "/example",
          last_assistant_message: "**完成**",
        })
      ).body,
      "完成",
    );
    assert.match(
      (
        await notice({
          hook_event_name: "PreToolUse",
          tool_name: "AskUserQuestion",
          tool_input: { questions: [{}, {}] },
        })
      ).body,
      /2/,
    );
    assert.equal(
      (
        await notice({
          hook_event_name: "Notification",
          notification_type: "permission_prompt",
          message: "Claude Code needs your approval for the plan",
        })
      ).title,
      "计划审批",
    );
    assert.equal(
      (
        await notice({
          hook_event_name: "StopFailure",
          error_details: "503 Service unavailable",
        })
      ).body,
      "HTTP 503 · 服务暂时不可用",
    );
  });

  test("凭据遮盖、静音与子会话过滤", async () => {
    assert.ok(!plain("api_key=examplecredential").includes("examplecredential"));
    const event = { hook_event_name: "Stop", last_assistant_message: "hello" };
    assert.equal(await notice({ ...event, agent_id: "child" }), null);
    assert.equal(await notice(event, { CLAUDE_SUPPRESS_NOTIFICATIONS: "1" }), null);
  });

  test("自动标题、手动标题、中断与未完成任务", async () => {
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
      add({ type: "ai-title", aiTitle: "自动标题" });
      assert.equal((await notice(event)).title, "自动标题");
      add({ type: "custom-title", customTitle: "项目" });
      assert.equal((await notice(event)).title, "项目");
      add({
        type: "user",
        message: { content: "[Request interrupted by user]" },
      });
      assert.equal(await notice(event), null);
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
      assert.equal(await notice(event), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("entry.mjs --preview 与原生助手隔离安装卸载", () => {
    const payload = JSON.stringify({
      hook_event_name: "Stop",
      cwd: "/tmp/example",
      last_assistant_message: "hello world",
    });
    const out = run(process.execPath, [path.join(pluginRoot, "src", "entry.mjs"), "--preview"], {
      input: payload,
    });
    assert.deepEqual(JSON.parse(out), { title: "example", body: "hello world" });

    if (process.platform !== "darwin" && process.platform !== "win32") return;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-notify-setup-"));
    try {
      run(process.execPath, [
        path.join(pluginRoot, "scripts", "setup.mjs"),
        "--no-register",
        "--data-dir",
        dataDir,
      ]);
      if (process.platform === "darwin") {
        const app = path.join(dataDir, "Claude Code.app");
        assert.ok(fs.existsSync(path.join(app, "Contents", "MacOS", "Notify")));
        run("codesign", ["--verify", "--strict", app]);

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
        const icon = path.join(dataDir, "Claude.png");
        assert.ok(fs.existsSync(icon));
        const xml = run(
          "powershell.exe",
          [
            "-NoProfile",
            "-ExecutionPolicy",
            "RemoteSigned",
            "-File",
            path.join(pluginRoot, "windows", "notify.ps1"),
            "-Preview",
            "-Icon",
            icon,
          ],
          { input: JSON.stringify({ title: "测试 <&>", body: "完成 🎉" }) },
        );
        assert.match(xml, /测试 &lt;&amp;&gt;/);
        assert.match(xml, /完成 🎉/);
      }
      run(process.execPath, [
        path.join(pluginRoot, "scripts", "setup.mjs"),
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
