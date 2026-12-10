import { describe, expect, test } from "bun:test";
import { notice, plain } from "../src/notice.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
describe("Claude 通知", () => {
  test("结束、提问、审批与失败", async () => {
    expect(
      (
        await notice({
          hook_event_name: "Stop",
          cwd: "/example",
          last_assistant_message: "**完成**",
        })
      ).body,
    ).toBe("完成");
    expect(
      (
        await notice({
          hook_event_name: "PreToolUse",
          tool_name: "AskUserQuestion",
          tool_input: { questions: [{}, {}] },
        })
      ).body,
    ).toContain("2");
    expect(
      (
        await notice({
          hook_event_name: "Notification",
          notification_type: "permission_prompt",
          message: "Claude Code needs your approval for the plan",
        })
      ).title,
    ).toBe("计划审批");
    expect(
      (
        await notice({
          hook_event_name: "StopFailure",
          error_details: "503 Service unavailable",
        })
      ).body,
    ).toBe("HTTP 503 · 服务暂时不可用");
  });
  test("凭据遮盖，静音与子会话", async () => {
    expect(plain("api_key=examplecredential")).not.toContain(
      "examplecredential",
    );
    const event = { hook_event_name: "Stop", last_assistant_message: "hello" };
    expect(await notice({ ...event, agent_id: "child" })).toBeNull();
    expect(
      await notice(event, { CLAUDE_SUPPRESS_NOTIFICATIONS: "1" }),
    ).toBeNull();
  });
  test("自动标题、手动标题、中断与未完成任务", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-test-"));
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
      expect((await notice(event)).title).toBe("自动标题");
      add({ type: "custom-title", customTitle: "项目" });
      expect((await notice(event)).title).toBe("项目");
      add({
        type: "user",
        message: { content: "[Request interrupted by user]" },
      });
      expect(await notice(event)).toBeNull();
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
      expect(await notice(event)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
