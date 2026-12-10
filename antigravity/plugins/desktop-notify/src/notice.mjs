import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  DatabaseSync = null;
}

const win = process.platform === "win32";
const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const powershell = [
  "-NoLogo",
  "-NoProfile",
  "-NonInteractive",
  "-ExecutionPolicy",
  "Bypass",
  "-File",
];
const completed = new Set([
  undefined,
  null,
  "",
  "NO_TOOL_CALL",
  "INJECTED_RESPONSE",
  "TERMINAL_STEP_TYPE",
  "TERMINAL_CUSTOM_HOOK",
]);
const limits = new Map([
  ["ERROR", "API 请求失败，服务端未提供原因。"],
  ["MAX_INVOCATIONS", "已达到模型调用次数上限。"],
  ["MAX_FORCED_INVOCATIONS", "已达到强制继续次数上限。"],
  ["MAX_TOKEN_BUDGET_EXCEEDED", "已达到本轮 token 预算上限。"],
]);

function stateDir() {
  return path.join(os.homedir(), ".gemini", "antigravity-cli");
}

export function defaultDataDir() {
  return process.env.PLUGIN_DATA || path.join(stateDir(), "plugin_data", "desktop-notify");
}

export function plain(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/!?\[([^\]\n]+)\]\((?:<[^>]*>|[^)\n]+)\)/g, "$1")
    .replace(/^\s*(?:```|~~~)[^\n]*$/gm, "")
    .replace(/^ {0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, "")
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, "$1")
    .replace(/(?<!\w)__(\S(?:.*?\S)?)__(?!\w)/g, "$1")
    .replace(/(`+)(.+?)\1/g, "$2")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{12,}/g, "[已隐藏]")
    .replace(/\b(Bearer)\s+[\w.+/=-]{12,}/gi, "$1 [已隐藏]")
    .replace(
      /([?&](?:access_token|api[_-]?key|token|signature|x-amz-signature)=)[^&#\s]+/gi,
      "$1[已隐藏]",
    )
    .replace(
      /(["']?(?:x-api-key|api[_-]?key|access_token|client_secret)["']?\s*[:=]\s*["']?)[^"'\s&,;}。；，！？]+/gi,
      "$1[已隐藏]",
    )
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function excerpt(value, limit) {
  const chars = Array.from(plain(value));
  return chars.length > limit
    ? chars.slice(0, limit - 1).join("").trimEnd() + "…"
    : chars.join("");
}

function questionBody(questions) {
  const list = Array.isArray(questions) ? questions : [];
  const count = Math.max(1, list.length);
  const first = plain(
    list.find((q) => typeof q?.question === "string" && q.question.trim())?.question,
  );
  if (first) {
    return count > 1 ? `需要回答（${count} 题）：${first}` : `需要回答：${first}`;
  }
  return `需要回答 ${count} 个问题。`;
}

function userText(value) {
  if (typeof value !== "string") return "";
  return (value.split("<USER_REQUEST>")[1] ?? value)
    .split("</USER_REQUEST>")[0]
    .split("<ADDITIONAL_METADATA>")[0]
    .trim();
}

function session(id) {
  let title = "";
  let child = false;
  if (typeof id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
    return { title, child };
  }
  const state = stateDir();
  try {
    const meta = fs.readFileSync(path.join(state, "annotations", id + ".pbtxt"), "utf8");
    const m = meta.match(/(?:^|\s)title\s*:\s*("(?:[^"\\]|\\.)*")/);
    if (m) title = JSON.parse(m[1]);
  } catch {}
  if (DatabaseSync) {
    let db;
    try {
      db = new DatabaseSync(path.join(state, "conversation_summaries.db"), {
        readOnly: true,
        timeout: 1000,
      });
      const row = db
        .prepare(
          "SELECT title,parent_conversation_id,nesting_depth FROM conversation_summaries WHERE conversation_id=?",
        )
        .get(id);
      title ||= row?.title || "";
      child = row
        ? Boolean(row.parent_conversation_id || row.nesting_depth)
        : Boolean(
            db
              .prepare(
                "SELECT 1 FROM conversation_parents WHERE conversation_id=? AND parent_id<>''",
              )
              .get(id),
          );
    } catch {
    } finally {
      db?.close();
    }
  }
  return { title, child };
}

async function transcript(file) {
  let first = "";
  let latest = "";
  let reply = "";
  if (typeof file === "string" && file) {
    try {
      const stream = fs.createReadStream(file, { encoding: "utf8" });
      for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
        if (!/"(?:USER_INPUT|PLANNER_RESPONSE)"/.test(line)) continue;
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          continue;
        }
        if (row?.type === "USER_INPUT") {
          latest = userText(row.content);
          first ||= latest;
          reply = "";
        } else if (row?.type === "PLANNER_RESPONSE") {
          const calls = row.tool_calls || [];
          reply = !calls.length && (!row.status || row.status === "DONE") ? row.content || "" : "";
        }
      }
    } catch {}
  }
  return { first, latest, reply };
}

function winScript() {
  return path.join(pluginRoot, "windows", "notify.ps1");
}

function failure(error, fallback) {
  let message =
    typeof error === "string" ? error.replace(/^\s*API Error\s*:\s*/i, "") : error?.message;
  if (!message) return fallback;
  const start = message.indexOf("{");
  if (start >= 0) {
    try {
      const data = JSON.parse(message.slice(start));
      const reason = data.error?.message || data.message;
      if (typeof reason === "string") {
        message = [message.slice(0, start).trim().replace(/[ :·-]+$/, ""), reason]
          .filter(Boolean)
          .join(" · ");
      }
    } catch {}
  }
  const m = message.trim().match(/^(?:(?:HTTP\s+)?([45]\d\d)\s*[:·-]?\s*)?(.+?)\.?$/i);
  const known = {
    "too many requests": "请求频率超限",
    "rate limit reached": "请求频率超限",
    unauthorized: "身份验证失败",
    "internal server error": "服务端内部错误",
    "service unavailable": "服务暂时不可用",
    "bad gateway": "网关错误",
  };
  const reason = m && Object.hasOwn(known, m[2].toLowerCase()) && known[m[2].toLowerCase()];
  return reason ? (m[1] ? "HTTP " + m[1] + " · " : "") + reason : message;
}

export async function notification(event) {
  const kind = event?.hookEventName;
  const reason = event?.terminationReason;
  if (event?.rootConversationId && event.rootConversationId !== event.conversationId) return null;
  if (kind === "Stop") {
    if (event.fullyIdle === false || (!completed.has(reason) && !limits.has(reason))) return null;
  } else if (kind !== "PreToolUse" || event.toolCall?.name !== "ask_question") {
    return null;
  }
  const info = session(event.conversationId);
  if (info.child) return null;
  const prompt = userText(event.lastUserInput);
  const needReply = kind === "Stop" && completed.has(reason);
  const history = needReply || !info.title ? await transcript(event.transcriptPath) : {};
  const project = path.basename(event.cwd || event.workspacePaths?.[0] || "");
  const title = excerpt(
    info.title || history.first || prompt || project || (kind === "Stop" ? "会话回复" : "需要你的输入"),
    80,
  );
  let body;
  if (kind === "PreToolUse") {
    body = questionBody(event.toolCall.args?.questions);
  } else if (limits.has(reason)) {
    body = failure(event.error, limits.get(reason));
  } else {
    if (event.continuationActive || (prompt && history.latest && prompt !== history.latest)) {
      return null;
    }
    body = history.reply;
  }
  body = excerpt(body, 240);
  return body ? { title, body } : null;
}

function winPowerShell() {
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  const full = path.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return fs.existsSync(full) ? full : "powershell.exe";
}

function winPsEnv() {
  // 从 PowerShell 7 启动时移除 PSModulePath，避免 Windows PowerShell 5.1 加载 PS7 模块冲突。
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "psmodulepath") delete env[key];
  }
  return env;
}

export function deliver(notice, dataDir = defaultDataDir()) {
  if (win) {
    const dataIcon = path.join(dataDir, "antigravity.png");
    const icon = fs.existsSync(dataIcon)
      ? dataIcon
      : path.join(pluginRoot, "assets", "antigravity.png");
    return (
      spawnSync(winPowerShell(), [...powershell, winScript(), "-Icon", icon], {
        input: JSON.stringify(notice),
        encoding: "utf8",
        env: winPsEnv(),
        windowsHide: true,
        timeout: 10000,
        stdio: ["pipe", "pipe", "pipe"],
      }).status === 0
    );
  }
  if (process.platform === "darwin") {
    // 优先沿用本机兼容的个人通知助手以保留自定义提示音。
    const legacy = path.join(os.homedir(), "Applications", "Antigravity CLI.app", "Contents");
    const helper = path.join(legacy, "MacOS", "Notify");
    let personal = false;
    try {
      personal =
        fs.statSync(helper).isFile() &&
        fs
          .readFileSync(path.join(legacy, "Info.plist"), "utf8")
          .includes("<string>local.dawn.antigravity-cli.notifier</string>");
    } catch {}
    const exe = personal
      ? helper
      : path.join(dataDir, "Antigravity CLI.app", "Contents", "MacOS", "Notify");
    if (!fs.existsSync(exe)) return false;
    // 脱离钩子进程异步投递，避免首次授权弹窗在超时中被强杀导致系统自动拒绝。
    const child = spawn(exe, [], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(notice));
    child.unref();
    return true;
  }
  return false;
}
