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
const knownErrors = Object.assign(Object.create(null), {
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
const HEAD_BYTES = 65536;
const TAIL_WINDOWS = [65536, 262144, 1048576, 4194304];

function stateDir() {
  return path.join(os.homedir(), ".gemini", "antigravity-cli");
}

export function defaultDataDir() {
  return process.env.PLUGIN_DATA || path.join(stateDir(), "plugin_data", "desktop-notify");
}

export function plain(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/!?\[([^\]\n]+)\]\((?:<[^>]*>|[^)\n]+)\)/g, "$1")
    .replace(/^[ \t]*(?:```|~~~)[^\n]*$/gm, "")
    .replace(/^ {0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, "")
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, "$1")
    .replace(/(?<![\w`])__(\S(?:.*?\S)?)__(?![\w`])/g, "$1")
    .replace(/(`+)(.+?)\1/g, "$2")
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

function appendUtf8(bytes, text) {
  for (const b of Buffer.from(text, "utf8")) bytes.push(b);
}

export function parsePbtxtTitle(meta) {
  if (typeof meta !== "string") return "";
  const field = meta.match(
    /(?:^|\n)[ \t]*title\s*:\s*((?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')(?:\s*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'))*)/,
  );
  if (!field) return "";
  const bytes = [];
  const tokenRe = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g;
  const escapes = {
    a: 0x07,
    b: 0x08,
    f: 0x0c,
    n: 0x0a,
    r: 0x0d,
    t: 0x09,
    v: 0x0b,
    "\\": 0x5c,
    "'": 0x27,
    '"': 0x22,
    "?": 0x3f,
  };
  let token;
  while ((token = tokenRe.exec(field[1])) !== null) {
    const body = token[1] ?? token[2] ?? "";
    for (let i = 0; i < body.length; ) {
      if (body[i] !== "\\") {
        const cp = body.codePointAt(i);
        appendUtf8(bytes, String.fromCodePoint(cp));
        i += cp > 0xffff ? 2 : 1;
        continue;
      }
      i++;
      if (i >= body.length) break;
      const ch = body[i];
      if (ch >= "0" && ch <= "7") {
        const oct = body.slice(i, i + 3).match(/^[0-7]{1,3}/)[0];
        bytes.push(parseInt(oct, 8) & 0xff);
        i += oct.length;
      } else if (ch === "x" || ch === "X") {
        const hex = body.slice(i + 1, i + 3).match(/^[0-9a-fA-F]{1,2}/)?.[0];
        if (hex) {
          bytes.push(parseInt(hex, 16) & 0xff);
          i += 1 + hex.length;
        } else {
          bytes.push(ch.charCodeAt(0));
          i++;
        }
      } else if (ch === "u") {
        const hex = body.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          const code = parseInt(hex, 16);
          i += 5;
          if (
            code >= 0xd800 &&
            code <= 0xdbff &&
            body.slice(i, i + 2) === "\\u" &&
            /^[0-9a-fA-F]{4}$/.test(body.slice(i + 2, i + 6))
          ) {
            const low = parseInt(body.slice(i + 2, i + 6), 16);
            if (low >= 0xdc00 && low <= 0xdfff) {
              appendUtf8(
                bytes,
                String.fromCodePoint(0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00)),
              );
              i += 6;
              continue;
            }
          }
          appendUtf8(bytes, String.fromCharCode(code));
        } else {
          bytes.push(0x75);
          i++;
        }
      } else if (ch === "U") {
        const hex = body.slice(i + 1, i + 9);
        if (/^[0-9a-fA-F]{8}$/.test(hex)) {
          const cp = parseInt(hex, 16);
          if (cp <= 0x10ffff) appendUtf8(bytes, String.fromCodePoint(cp));
          i += 9;
        } else {
          bytes.push(0x55);
          i++;
        }
      } else if (Object.hasOwn(escapes, ch)) {
        bytes.push(escapes[ch]);
        i++;
      } else {
        const cp = body.codePointAt(i);
        appendUtf8(bytes, String.fromCodePoint(cp));
        i += cp > 0xffff ? 2 : 1;
      }
    }
  }
  return Buffer.from(bytes).toString("utf8");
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
    title = parsePbtxtTitle(meta);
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

export function resolveTranscriptPath(transcriptPath, conversationId) {
  const raw = typeof transcriptPath === "string" ? transcriptPath.trim() : "";
  const candidates = [];
  if (raw) {
    candidates.push(raw);
    // agy CLI 可能上报 `.gemini/antigravity/brain/...`，实际写入 `.gemini/antigravity-cli/brain/...`
    const cliAlt = raw.replace(
      /([\\/]\.gemini[\\/])antigravity([\\/]brain[\\/])/i,
      "$1antigravity-cli$2",
    );
    if (cliAlt !== raw) candidates.push(cliAlt);
  }
  const cid = typeof conversationId === "string" ? conversationId.trim() : "";
  if (cid && !/[\\/]/.test(cid) && cid !== "." && cid !== "..") {
    const derived = path.join(
      stateDir(),
      "brain",
      cid,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    if (!candidates.includes(derived)) candidates.push(derived);
  }
  for (const p of candidates) {
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return "";
}

function readSlice(fd, offset, length) {
  if (length <= 0) return "";
  const buf = Buffer.alloc(length);
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, buf, total, length - total, offset + total);
    if (n <= 0) break;
    total += n;
  }
  return buf.toString("utf8", 0, total);
}

function parseTranscriptRow(line) {
  if (!/"(?:USER_INPUT|PLANNER_RESPONSE)"/.test(line)) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function plannerReply(row) {
  const calls = row.tool_calls || [];
  return !calls.length && (!row.status || row.status === "DONE") ? row.content || "" : "";
}

async function scanStream(file, { needFirst, needReply }) {
  let first = "";
  let latest = "";
  let reply = "";
  const stream = fs.createReadStream(file, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      const row = parseTranscriptRow(line);
      if (!row) continue;
      if (row.type === "USER_INPUT") {
        const text = userText(row.content);
        if (needFirst && !first && text) first = text;
        if (needReply) {
          latest = text;
          reply = "";
        } else if (first) {
          break;
        }
      } else if (needReply && row.type === "PLANNER_RESPONSE") {
        reply = plannerReply(row);
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return { first, latest, reply };
}

async function transcript(
  transcriptPath,
  conversationId,
  { needFirst = true, needReply = true } = {},
) {
  let first = "";
  let latest = "";
  let reply = "";
  const file = resolveTranscriptPath(transcriptPath, conversationId);
  if (!file) return { first, latest, reply };

  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return { first, latest, reply };
  }
  if (!stat.isFile() || stat.size === 0) return { first, latest, reply };

  let fd;
  let coveredAll = false;
  let needTailFallback = false;
  let needHeadFallback = false;
  try {
    fd = fs.openSync(file, "r");

    if (needReply) {
      let foundReply = false;
      let foundLatest = false;
      let lastOffset = stat.size;
      for (const windowSize of TAIL_WINDOWS) {
        const tailBytes = Math.min(stat.size, windowSize);
        const offset = stat.size - tailBytes;
        const lines = readSlice(fd, offset, tailBytes).split("\n");
        if (offset > 0) lines.shift();

        foundReply = false;
        foundLatest = false;
        reply = "";
        latest = "";
        for (let i = lines.length - 1; i >= 0; i--) {
          const row = parseTranscriptRow(lines[i]);
          if (!row) continue;
          if (row.type === "USER_INPUT") {
            if (!foundReply) {
              reply = "";
              foundReply = true;
            }
            if (!foundLatest) {
              latest = userText(row.content);
              foundLatest = true;
            }
            if (foundReply && foundLatest) break;
          } else if (row.type === "PLANNER_RESPONSE" && !foundReply) {
            reply = plannerReply(row);
            foundReply = true;
            if (!reply) break;
          }
        }

        lastOffset = offset;
        if (offset === 0) {
          coveredAll = true;
          if (needFirst) {
            for (const line of lines) {
              const row = parseTranscriptRow(line);
              if (row?.type === "USER_INPUT") {
                const text = userText(row.content);
                if (text) {
                  first = text;
                  break;
                }
              }
            }
          }
          break;
        }
        if ((foundReply && !reply) || (foundReply && foundLatest)) break;
        if (tailBytes >= stat.size) break;
      }
      if (!coveredAll && (!foundReply || (reply && !foundLatest)) && lastOffset > 0) {
        needTailFallback = true;
      }
    }

    if (needFirst && !coveredAll && !needTailFallback) {
      const headBytes = Math.min(stat.size, HEAD_BYTES);
      const lines = readSlice(fd, 0, headBytes).split("\n");
      if (headBytes < stat.size) lines.pop();
      for (const line of lines) {
        const row = parseTranscriptRow(line);
        if (row?.type === "USER_INPUT") {
          const text = userText(row.content);
          if (text) {
            first = text;
            break;
          }
        }
      }
      if (!first && headBytes < stat.size) {
        needHeadFallback = true;
      }
    }
  } catch {
    return { first, latest, reply };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }

  try {
    if (needTailFallback) {
      return await scanStream(file, { needFirst, needReply: true });
    }
    if (needHeadFallback) {
      const head = await scanStream(file, { needFirst: true, needReply: false });
      first = head.first;
    }
  } catch {}
  return { first, latest, reply };
}

function winScript() {
  return path.join(pluginRoot, "windows", "notify.ps1");
}

export function failure(error, fallback) {
  let message =
    typeof error === "string" ? error.replace(/^\s*API Error\s*:\s*/i, "") : error?.message;
  if (!message) return fallback;
  const start = message.indexOf("{");
  const end = message.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const data = JSON.parse(message.slice(start, end + 1));
      const reason = data.error?.message ?? data.message ?? data.error;
      if (typeof reason === "string") {
        message = [message.slice(0, start).trim().replace(/[\s:·-]+$/, ""), reason]
          .filter(Boolean)
          .join(" · ");
      }
    } catch {}
  }
  const cleaned = plain(message);
  const m = cleaned.match(/^(?:(?:HTTP\s+)?([45]\d\d)\s*[:·-]?\s*)?(.+?)\.?$/i);
  const key = m?.[2]?.toLowerCase();
  const reason = key && Object.hasOwn(knownErrors, key) ? knownErrors[key] : null;
  return reason ? (m[1] ? "HTTP " + m[1] + " · " : "") + reason : cleaned || fallback;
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
  const needFirst = !info.title;
  const history =
    needReply || needFirst
      ? await transcript(
          event.transcriptPath || event.transcript_path,
          event.conversationId || event.conversation_id,
          { needFirst, needReply },
        )
      : {};
  const project = path.basename(event.cwd || event.workspacePaths?.[0] || "");
  const title = excerpt(
    info.title ||
      history.first ||
      prompt ||
      project ||
      (kind === "Stop" ? "会话回复" : "需要你的输入"),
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

export function deliver(notice, dataDir = defaultDataDir(), options = {}) {
  if (win) {
    const icon = path.join(dataDir, "antigravity.png");
    if (!fs.existsSync(icon)) return { ok: false, reason: "uninitialized" };
    // Windows PowerShell 5.1 在 detached: true（DETACHED_PROCESS）下因缺少控制台句柄会以退出码 0 静默跳过脚本；
    // 且 Windows Toast 无阻塞式授权弹窗，改为隐藏窗口同步投递以保证 stdin 送达并感知失败。
    const preview = Boolean(options.preview);
    const args = [...powershell, winScript(), ...(preview ? ["-Preview"] : []), "-Icon", icon];
    const r = spawnSync(winPowerShell(), args, {
      input: JSON.stringify(notice),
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
    const exe = path.join(dataDir, "Antigravity CLI.app", "Contents", "MacOS", "Notify");
    if (!fs.existsSync(exe)) return { ok: false, reason: "uninitialized" };
    // 脱离钩子进程异步投递，避免首次授权弹窗在超时中被强杀导致系统自动拒绝。
    const child = spawn(exe, [], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(notice));
    child.unref();
    return { ok: true };
  }
  return { ok: false, reason: "unsupported" };
}
