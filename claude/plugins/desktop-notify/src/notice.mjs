import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const powershell = [
  "-NoLogo",
  "-NoProfile",
  "-NonInteractive",
  "-ExecutionPolicy",
  "Bypass",
  "-File",
];

export function defaultDataDir(env = process.env) {
  const claudeDir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  return (
    env.CLAUDE_PLUGIN_DATA ||
    path.join(claudeDir, "plugins", "data", "desktop-notify-dawn-plugins")
  );
}

export function plain(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/!?\[([^\]\n]+)\]\((?:<[^>]*>|[^)\n]+)\)/g, "$1")
    .replace(/^[ \t]*(?:\x60{3}|~~~)[^\n]*$/gm, "")
    .replace(/^ {0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, "")
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, "$1")
    .replace(/(?<![\w\x60])__(\S(?:.*?\S)?)__(?![\w\x60])/g, "$1")
    .replace(/(\x60+)(.+?)\1/g, "$2")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{12,}/g, "[已隐藏]")
    .replace(/\bAIza[0-9A-Za-z_-]{35}/g, "[已隐藏]")
    .replace(/\bAKIA[0-9A-Z]{16}/g, "[已隐藏]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[已隐藏]")
    .replace(/\b(Bearer)\s+[\w.+/=-]{12,}/gi, "$1 [已隐藏]")
    .replace(
      /([?&](?:access_token|api[_-]?key|token|signature|x-amz-signature)=)[^&#\s]+/gi,
      "$1[已隐藏]",
    )
    .replace(
      /(["']?(?:x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|password)["']?\s*[:=]\s*["']?)[^"'\s&,;}。；，！？]+/gi,
      "$1[已隐藏]",
    )
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function excerpt(s, limit) {
  const points = Array.from(s);
  return points.length > limit
    ? points.slice(0, limit - 1).join("").trimEnd() + "…"
    : s;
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

const titleTypeRe = /(?<!\\)"type"\s*:\s*"(?:custom-title|ai-title)"/;
const userTypeRe = /(?<!\\)"type"\s*:\s*"user"/;
const sidechainRe = /(?<!\\)"isSidechain"\s*:\s*true\b/;
const skipUserRe =
  /(?<!\\)"(?:isMeta|isCompactSummary)"\s*:\s*true\b|(?<!\\)"toolUseResult"\s*:|(?<!\\)"type"\s*:\s*"tool_result"/;

async function transcript(event) {
  const state = {
    custom: "",
    automatic: "",
    prompt: "",
    interrupted: false,
  };
  const file = event.transcript_path;
  if (
    !event.session_id ||
    typeof file !== "string" ||
    path.basename(file) !== event.session_id + ".jsonl"
  ) {
    return state;
  }
  const needInterrupt = event.hook_event_name === "Stop";
  try {
    const stream = fs.createReadStream(file, { encoding: "utf8" });
    for await (const line of createInterface({
      input: stream,
      crlfDelay: Infinity,
    })) {
      if (
        !line.includes('"user"') &&
        !line.includes('"custom-title"') &&
        !line.includes('"ai-title"')
      ) {
        continue;
      }
      const isTitle = titleTypeRe.test(line);
      const isUser = !isTitle && userTypeRe.test(line);
      if (!isTitle && !isUser) continue;
      if (sidechainRe.test(line)) continue;
      if (isUser && ((!needInterrupt && state.prompt) || skipUserRe.test(line))) {
        continue;
      }
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (!row || row.isSidechain || (row.sessionId && row.sessionId !== event.session_id)) {
        continue;
      }
      const content = row.message?.content;
      if (row.type === "custom-title") state.custom = plain(row.customTitle);
      if (row.type === "ai-title") state.automatic = plain(row.aiTitle);
      if (
        row.type === "user" &&
        !row.isMeta &&
        !row.isCompactSummary &&
        !("toolUseResult" in row)
      ) {
        if (Array.isArray(content) && content.some((p) => p?.type === "tool_result")) {
          continue;
        }
        const value =
          typeof content === "string"
            ? content
            : Array.isArray(content)
              ? content
                  .filter((p) => p?.type === "text")
                  .map((p) => p.text)
                  .join(" ")
              : "";
        const prompt = value
          .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
          .trim();
        const interrupted = prompt.startsWith("[Request interrupted");
        if (needInterrupt) state.interrupted = interrupted;
        if (!interrupted && !prompt.startsWith("<") && !state.prompt) {
          state.prompt = plain(prompt);
        }
      }
    }
  } catch (e) {
    if (!["ENOENT", "EACCES", "EPERM", "EBUSY", "EISDIR"].includes(e.code)) throw e;
  }
  return state;
}

const errors = Object.assign(Object.create(null), {
  rate_limit: "API 请求受到限流。",
  authentication_failed: "API 身份验证失败。",
  oauth_org_not_allowed: "当前组织不允许此 OAuth 登录。",
  account_on_hold: "API 账户已暂停。",
  billing_error: "API 账户计费出错。",
  invalid_request: "API 请求参数无效。",
  model_not_found: "找不到请求的模型。",
  server_error: "API 服务端出错。",
  max_output_tokens: "已达到最大输出 token 数。",
  cloud_credential_error: "云服务凭据出错。",
  overloaded: "服务过载",
  verification_required: "需要账号验证",
  unknown: "API 请求失败，服务端未提供原因。",
});

const known = Object.assign(Object.create(null), {
  "too many requests": "请求频率超限",
  "rate limit reached": "请求频率超限",
  "resource exhausted": "资源配额已耗尽",
  resource_exhausted: "资源配额已耗尽",
  unauthorized: "身份验证失败",
  forbidden: "访问被拒绝",
  "internal server error": "服务端内部错误",
  "service unavailable": "服务暂时不可用",
  "bad gateway": "网关错误",
  "gateway timeout": "网关超时",
  overloaded: "服务过载",
});

function errorText(value) {
  let text =
    typeof value === "string" ? value.trim().replace(/^API Error\s*:\s*/i, "") : "";
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const json = JSON.parse(text.slice(start, end + 1));
      const reason = json.error?.message ?? json.message ?? json.error;
      if (typeof reason === "string") {
        text = [text.slice(0, start).replace(/[\s:·-]+$/, ""), reason]
          .filter(Boolean)
          .join(" · ");
      }
    } catch {}
  }
  const cleaned = plain(text);
  const match = cleaned.match(/^(?:(?:HTTP\s+)?([45]\d\d)\s*[:·-]?\s*)?(.+?)\.?$/i);
  const key = match?.[2]?.toLowerCase();
  return key && Object.hasOwn(known, key)
    ? (match[1] ? "HTTP " + match[1] + " · " : "") + known[key]
    : cleaned;
}

export async function notice(event, env = process.env) {
  if (!event || event.agent_id || env.CLAUDE_SUPPRESS_NOTIFICATIONS === "1") {
    return null;
  }

  const name = event.hook_event_name;
  let fallbackTitle = "会话回复";
  let body = "";

  if (name === "Notification") {
    const kind = event.notification_type;
    const message = plain(event.message);
    if (kind === "permission_prompt") {
      if (
        message !== "Claude Code needs your approval for the plan" &&
        !/^Claude(?: Code)? needs your permission to use ExitPlanMode(?:\s*[:：].*)?$/i.test(
          message,
        )
      ) {
        return null;
      }
      fallbackTitle = "计划审批";
      body = "计划已就绪，需要批准。";
    } else if (kind === "elicitation_dialog" || kind === "elicitation_url_dialog") {
      const url = kind === "elicitation_url_dialog";
      fallbackTitle = url ? "MCP 确认" : "MCP 表单";
      const specific =
        message &&
        !["Claude Code needs your input", "An MCP server needs your input"].includes(message)
          ? message
          : "";
      body = url
        ? "MCP 确认：" + (specific || "请打开终端给出的链接，在浏览器中确认。")
        : "MCP 表单：" + (specific || "请填写服务请求的表单。");
    } else {
      return null;
    }
  } else if (
    !["Stop", "StopFailure", "PreToolUse"].includes(name) ||
    (name === "PreToolUse" && event.tool_name !== "AskUserQuestion")
  ) {
    return null;
  }

  const state = await transcript(event);
  const title =
    state.custom ||
    state.automatic ||
    state.prompt ||
    plain(path.basename(event.cwd || "")) ||
    (name === "PreToolUse" ? "需要你的输入" : fallbackTitle);

  if (name === "Stop") {
    body = plain(event.last_assistant_message);
    if (!body || state.interrupted) return null;
  } else if (name === "StopFailure") {
    const details = errorText(event.error_details);
    const reply = errorText(event.last_assistant_message);
    const mappedError =
      typeof event.error === "string" && Object.hasOwn(errors, event.error)
        ? errors[event.error]
        : "";
    body =
      details && reply
        ? reply.toLowerCase().includes(details.toLowerCase())
          ? reply
          : details.toLowerCase().includes(reply.toLowerCase())
            ? details
            : details + " · " + reply
        : details || reply || mappedError || plain(event.error) || errors.unknown;
  } else if (name === "PreToolUse") {
    body = questionBody(event.tool_input?.questions);
  }

  body = excerpt(plain(body), 240);
  return body ? { title: excerpt(title, 80), body } : null;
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

export function deliver(item, dataDir = defaultDataDir(), options = {}) {
  if (process.platform === "win32") {
    const icon = path.join(dataDir, "Claude.png");
    if (!fs.existsSync(icon)) return { ok: false, reason: "uninitialized" };
    // Windows PowerShell 5.1 在 detached: true（DETACHED_PROCESS）下因缺少控制台句柄会以退出码 0 静默跳过脚本；
    // 且 Windows Toast 无阻塞式授权弹窗，改为隐藏窗口同步投递以保证 stdin 送达并感知失败。
    const preview = Boolean(options.preview);
    const args = [
      ...powershell,
      path.join(pluginRoot, "windows", "notify.ps1"),
      ...(preview ? ["-Preview"] : []),
      "-Icon",
      icon,
    ];
    const r = spawnSync(winPowerShell(), args, {
      input: JSON.stringify(item),
      encoding: "utf8",
      env: winPsEnv(),
      windowsHide: true,
      timeout: 7000,
      stdio: ["pipe", preview ? "pipe" : "ignore", "pipe"],
    });
    if (r.error || r.status !== 0) {
      return {
        ok: false,
        reason: "failed",
        error: r.error?.message || plain(r.stderr || "") || `exit ${r.status}`,
      };
    }
    return { ok: true, output: preview ? r.stdout : "" };
  }
  if (process.platform === "darwin") {
    const exe = path.join(dataDir, "Claude Code.app", "Contents", "MacOS", "Notify");
    if (!fs.existsSync(exe)) return { ok: false, reason: "uninitialized" };
    // 脱离钩子进程异步投递，避免首次授权弹窗在超时中被强杀导致系统自动拒绝。
    const child = spawn(exe, [], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(item));
    child.unref();
    return { ok: true };
  }
  return { ok: false, reason: "unsupported" };
}
