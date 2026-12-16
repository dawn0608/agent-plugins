/**
 * Custom status line for Antigravity CLI (agy), executed via Node.js.
 *
 * Split footer layout (Claude Code style):
 *   Left:  <permission/cycle mode> ‧ <account> ‧ 5h <XX%> ‧ 7d <XX%>
 *   Right: <dir> ‧ <model> ‧ <effort> ‧ <8-cell context bar> <XX%>
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BAR_WIDTH = 8;
const BAR_CELL = "▬";
const LEFT_MARGIN = 2;
const RIGHT_MARGIN = 2;
const RESET = "\x1b[0m";
const DIM = "\x1b[38;2;153;153;153m";
const SEP = ` ${DIM}‧${RESET} `;

const MODE_COLORS = {
  plan: "\x1b[1;38;2;56;189;248m",
  "accept-edits": "\x1b[1;38;2;192;132;252m",
  auto: "\x1b[1;38;2;70;167;88m",
  default: "\x1b[38;2;180;180;180m",
};

const BAR_RGB = {
  green: [0x46, 0xa7, 0x58],
  yellow: [0xf5, 0xd9, 0x0a],
  red: [0xe5, 0x48, 0x4d],
};
const TRACK_RGB = [0x99, 0x99, 0x99];
const MODEL_COLOR = "\x1b[38;2;215;119;87m";
const ACCOUNT_COLOR = "\x1b[38;2;116;199;236m";
const MAX_ACCOUNT_LEN = 16;

const fg = ([r, g, b], bold = false) => `\x1b[${bold ? "1;" : ""}38;2;${r};${g};${b}m`;

function formatAccountTag(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const at = s.indexOf("@");
  const core = at > 0 ? s.slice(0, at) : s;
  const trimmed = core.length > MAX_ACCOUNT_LEN ? `${core.slice(0, MAX_ACCOUNT_LEN - 1)}…` : core;
  return trimmed ? `@${trimmed}` : "";
}

function readAgyAuthRegistry() {
  try {
    const homeDir =
      process.platform === "win32"
        ? process.env.USERPROFILE || os.homedir()
        : process.env.HOME || os.homedir();
    const authHome =
      (process.env.AGY_AUTH_HOME || "").trim() ||
      path.join(homeDir, ".gemini", "antigravity-cli", "agy-auth");
    const fp = path.join(authHome, "registry.json");
    if (!fs.existsSync(fp)) return null;
    const reg = JSON.parse(fs.readFileSync(fp, "utf8"));
    return reg && typeof reg === "object" ? reg : null;
  } catch {
    return null;
  }
}

function resolveAccountTag(data) {
  const envEmail = (process.env.AGY_AUTH_EMAIL || "").trim().toLowerCase();
  const envAccount = (process.env.AGY_AUTH_ACCOUNT || "").trim();

  if (envEmail || envAccount) {
    if (envEmail) {
      const reg = readAgyAuthRegistry();
      const matched = Array.isArray(reg?.accounts)
        ? reg.accounts.find((a) => String(a?.account_key || "").toLowerCase() === envEmail)
        : null;
      if (matched?.alias) return formatAccountTag(matched.alias);
    }
    return formatAccountTag(envAccount || envEmail);
  }

  if (typeof data?.account === "string" && data.account.trim()) {
    const existing = data.account.trim();
    return existing.startsWith("@") ? existing : formatAccountTag(existing);
  }

  const reg = readAgyAuthRegistry();
  const activeKey = String(reg?.active_account_key || "").trim().toLowerCase();
  if (!activeKey) return "";
  const activeAcc = Array.isArray(reg?.accounts)
    ? reg.accounts.find((a) => String(a?.account_key || "").toLowerCase() === activeKey)
    : null;
  return formatAccountTag(activeAcc?.alias || activeAcc?.email || activeKey);
}

function displayWidth(text) {
  if (typeof Bun !== "undefined" && typeof Bun.stringWidth === "function") {
    return Bun.stringWidth(text);
  }
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "");
  let w = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0);
    w += cp > 0x2e7f && cp !== 0x25ac ? 2 : 1;
  }
  return w;
}

function dirName(p) {
  if (typeof p !== "string" || !p) return "";
  const cleaned = p.replace(/[\\/]+$/, "");
  if (!cleaned) return p[0];
  const segments = cleaned.split(/[\\/]+/).filter(Boolean);
  return segments[segments.length - 1] || cleaned;
}

function splitModelEffort(modelObj) {
  if (!modelObj || typeof modelObj !== "object") return ["", ""];
  let display = String(modelObj.display_name || modelObj.id || "").trim();
  let effort = String(modelObj.effort || "").trim();
  if (display) {
    const m = display.match(/^(.*?)\s*\((none|low|medium|high|xhigh|max)\)\s*$/i);
    if (m) {
      display = m[1].trim();
      if (!effort) effort = m[2].toLowerCase();
    }
  }
  const lower = effort.toLowerCase();
  effort = lower === "" || lower === "auto" || lower === "unset" ? "" : lower;
  return [display, effort];
}

function renderContextBar(percent, width = BAR_WIDTH) {
  const displayed = Math.max(0, Math.min(100, Math.round(percent)));
  const color = displayed < 70 ? BAR_RGB.green : displayed < 90 ? BAR_RGB.yellow : BAR_RGB.red;
  const label = `${fg(color)}${displayed}%${RESET}`;
  if (!width) return label;

  // footer-status uses bold cells, a proportional tint for the partial cell,
  // and regular weight for the label. Integer units keep whole cells stable.
  const used = displayed * width;
  const full = Math.floor(used / 100);
  const fraction = (used % 100) / 100;
  const empty = width - Math.ceil(used / 100);
  let bar = full ? fg(color, true) + BAR_CELL.repeat(full) : "";
  if (fraction) {
    const ink = color.map((v, i) => Math.round(TRACK_RGB[i] + (v - TRACK_RGB[i]) * fraction));
    bar += fg(ink, true) + BAR_CELL;
  }
  if (empty) bar += fg(TRACK_RGB, true) + BAR_CELL.repeat(empty);
  return `${bar}${RESET} ${label}`;
}

function quotaPrefix(data) {
  const hint = [data?.model?.display_name, data?.model?.id].filter(Boolean).join(" ").toLowerCase();
  if (hint) {
    if (/claude|sonnet|opus|haiku|gpt|codex|openai|anthropic|\bo[134]\b/.test(hint)) return "3p";
    if (hint.includes("gemini")) return "gemini";
  }
  // Some host versions expose only the active model group's buckets.
  const prefixes = new Set(Object.keys(data?.quota || {}).filter(k => /-(5h|weekly)$/.test(k)).map(k => k.replace(/-(5h|weekly)$/, "")));
  return prefixes.size === 1 ? [...prefixes][0] : "";
}

function renderQuotaSegments(data) {
  const quota = data?.quota || {};
  const prefix = quotaPrefix(data);
  if (!prefix) return [];
  const fmtBucket = (label, bucket) => {
    if (bucket.pending) return `${DIM}${label} …${RESET}`;
    const frac = bucket?.remaining_fraction;
    if (typeof frac !== "number" || !Number.isFinite(frac)) return "";
    const pct = Math.max(0, Math.min(100, frac * 100));
    const color = pct > 30 ? BAR_RGB.green : pct > 10 ? BAR_RGB.yellow : BAR_RGB.red;
    return `${DIM}${label}${RESET} ${fg(color)}${Math.round(pct)}%${RESET}`;
  };

  const out = [];
  for (const [label, suffix] of [
    ["5h", "5h"],
    ["7d", "weekly"],
  ]) {
    const b = quota[`${prefix}-${suffix}`];
    if (b && !b.disabled) {
      const rendered = fmtBucket(label, b);
      if (rendered) out.push(rendered);
    }
  }
  return out;
}

function formatStatus(data) {
  const rawCols = data?.terminal_width;
  const hasWidth = typeof rawCols === "number" && Number.isInteger(rawCols) && rawCols > 0;
  const cols = hasWidth ? rawCols : 120;
  const available = Math.max(1, cols - RIGHT_MARGIN - LEFT_MARGIN);

  const [modelName, effort] = splitModelEffort(data?.model);
  const modelSeg = modelName ? `${MODEL_COLOR}${modelName}${RESET}` : "";
  const effortSeg = effort ? `${DIM}${effort}${RESET}` : "";

  const cycleMode = String(data?.cycle_mode || "").trim() || "default";
  const modeColor = MODE_COLORS[cycleMode] || MODE_COLORS.default;
  const modeSeg = `${modeColor}${cycleMode}${RESET}`;
  const accountTag = resolveAccountTag(data);
  const accountSeg = accountTag ? `${ACCOUNT_COLOR}${accountTag}${RESET}` : "";
  const quotaSegs = renderQuotaSegments(data);

  const ws = data?.workspace && typeof data.workspace === "object" ? data.workspace : {};
  const dname = dirName(String(ws.current_dir || data?.cwd || ""));
  const dirSeg = dname ? `${DIM}${dname}${RESET}` : "";

  const ctx = data?.context_window && typeof data.context_window === "object" ? data.context_window : {};
  const measured = ctx.context_window_size !== 0 && !(ctx.current_usage === null && !ctx.used_percentage);
  const usedPct = measured && typeof ctx.used_percentage === "number" && Number.isFinite(ctx.used_percentage)
    ? ctx.used_percentage
    : null;

  const buildLeft = (includeAccount, includeQuota) => {
    const segs = [modeSeg];
    if (includeAccount && accountSeg) segs.push(accountSeg);
    if (includeQuota && quotaSegs.length > 0) segs.push(...quotaSegs);
    return segs.join(SEP);
  };

  const buildRight = (includeDir, includeModel, includeEffort, barW) => {
    const segs = [];
    if (includeDir && dirSeg) segs.push(dirSeg);
    if (includeModel && modelSeg) segs.push(modelSeg);
    if (includeEffort && effortSeg) segs.push(effortSeg);
    if (usedPct !== null) segs.push(renderContextBar(usedPct, barW));
    return segs.join(SEP);
  };

  const minGap = 2;
  // Prefer the full eight-cell bar. At smaller widths drop detail in order:
  // directory, model, effort, quota, then account tag.
  const layouts = [
    [true, true, cols >= 50, cols >= 50, cols >= 30],
    [true, true, false, cols >= 50, cols >= 30],
    [true, true, false, false, cols >= 30],
    [true, true, false, false, false],
    [true, false, false, false, false],
    [false, false, false, false, false],
  ];

  let leftContent = buildLeft(false, false);
  let rightContent = "";
  for (const [incA, incQ, incD, incM, incE] of layouts) {
    const lc = buildLeft(incA, incQ);
    const rc = buildRight(incD, incM, incE, BAR_WIDTH);
    if (displayWidth(lc) + (rc ? minGap + displayWidth(rc) : 0) <= available) {
      leftContent = lc;
      rightContent = rc;
      break;
    }
  }
  if (!rightContent && usedPct !== null) {
    // A very narrow window may only fit the context indicator.
    if (available < displayWidth(leftContent) + minGap + 4) leftContent = "";
    const room = available - (leftContent ? displayWidth(leftContent) + minGap : 0);
    rightContent = renderContextBar(usedPct, Math.max(0, Math.min(BAR_WIDTH, room - 5)));
  }
  if (!rightContent) return " ".repeat(LEFT_MARGIN) + leftContent;
  if (hasWidth) {
    const gap = Math.max(leftContent ? minGap : 0, available - displayWidth(leftContent) - displayWidth(rightContent));
    return " ".repeat(LEFT_MARGIN) + leftContent + " ".repeat(gap) + rightContent;
  }
  return " ".repeat(LEFT_MARGIN) + `${leftContent}  ${rightContent}`;
}

function tmuxFormat(line) {
  return line.replaceAll("#", "##").replaceAll("%", "%%")
    .replaceAll(RESET, "#[default]")
    .replace(/\x1b\[(1;)?38;2;(\d+);(\d+);(\d+)m/g, (_, bold, r, g, b) => {
      const rgb = [r, g, b].map(n => Number(n).toString(16).padStart(2, "0")).join("");
      return `#[${bold ? "bold," : ""}fg=#${rgb}]`;
    });
}
function safeLine(line) {
  return line.split(/(\x1b\[[0-9;]*m)/)
    .map((part, i) => i % 2 ? part : part.replace(/\p{Cc}/gu, "")).join("");
}
function read(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
}
function writeChanged(file, text) {
  if (read(file) === text) return false;
  const tmp = file + ".tmp." + process.pid;
  try {
    fs.writeFileSync(tmp, text, {mode: 0o600});
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(tmp, file); break; }
      catch (err) {
        if (process.platform !== "win32" || attempt >= 4 || !["EPERM", "EBUSY", "EACCES"].includes(err?.code)) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
      }
    }
  }
  finally { fs.rmSync(tmp, {force: true}); }
  return true;
}

const socket = process.env.AGY_STATUS_BAR_SOCKET;
const windowsCache = process.platform === "win32" && process.env.AGY_STATUS_BAR_WINDOWS_FILE;
const cache = windowsCache || process.env.AGY_STATUS_BAR_FILE;
const wrapped = socket && process.env.TMUX?.startsWith(socket + ",");
const compact = Boolean(windowsCache || (cache && process.env.AGY_STATUS_BAR_PTY === "1") ||
  (wrapped && cache === path.join(path.dirname(socket), "footer")));
const scheduled = Boolean(windowsCache || (compact && process.env.AGY_STATUS_BAR_REFRESH === "1"));
const stamp = s => createHash("sha256").update(s).digest("hex").slice(0, 32);

function normalizedBucket(bucket) {
  const value = bucket?.remaining_fraction;
  if (bucket?.disabled || !Number.isFinite(value)) return null;
  const reset = Date.parse(bucket.reset_time);
  return {remaining_fraction: value, reset: Number.isFinite(reset) ? Math.ceil(reset / 1000) : 0};
}
function snapshot(input) {
  // Cache only fields that determine this pane's display. No transcript or secret credential data.
  const model = input.model && {display_name: input.model.display_name, id: input.model.id, effort: input.model.effort};
  const ctx = input.context_window || {};
  const ready = ctx.context_window_size !== 0 && !(ctx.current_usage === null && !ctx.used_percentage);
  const account = resolveAccountTag(input);
  const state = {terminal_width: input.terminal_width, cycle_mode: input.cycle_mode,
    account, model, cwd: dirName(input.workspace?.current_dir || input.cwd),
    context_window: {used_percentage: ready && Number.isFinite(ctx.used_percentage) ? Math.round(ctx.used_percentage) : null}, quota: {}};
  const prefix = quotaPrefix(input);
  if (prefix) {
    for (const suffix of ["5h", "weekly"]) {
      const id = `${prefix}-${suffix}`;
      const bucket = normalizedBucket(input.quota?.[id]);
      if (bucket) state.quota[id] = bucket;
    }
  }
  return state;
}
function overrides() {
  try {
    const saved = JSON.parse(read(cache + ".quota"));
    return saved && typeof saved === "object" ? saved : {};
  } catch { return {}; }
}
function effectiveBucket(original, answer) {
  // Native data wins as soon as its window or reading changes. This also lets
  // a single reset lookup refresh its still-open sibling without hiding a later
  // native update that arrived while the query was running.
  return original.reset && answer?.forReset === original.reset &&
    answer.forFraction === original.remaining_fraction ? answer.bucket : original;
}
function presentation(state, confirmed, now = Date.now() / 1000) {
  const quota = {};
  let due = 0;
  for (const [id, original] of Object.entries(state.quota)) {
    const bucket = effectiveBucket(original, confirmed[id]);
    quota[id] = bucket.reset && bucket.reset <= now ? {pending: true} : bucket;
    if (bucket.reset && (!due || bucket.reset < due)) due = bucket.reset;
  }
  const line = safeLine(formatStatus({...state, quota}));
  return {line, due, tmux: tmuxFormat(line)};
}

// Native callbacks are the sole writer of footer. A renewal writes a separate
// presentation keyed to that exact native record, even if a resize or turn
// completes while the service request is in flight.
function terminalFooter(input) {
  const state = snapshot(input);
  const view = presentation(state, scheduled ? overrides() : {});
  if (!wrapped && !compact) return view.line;
  if (compact) {
    const data = JSON.stringify(state);
    const key = stamp(data + "\n" + view.line);
    const record = [state.terminal_width, view.line, key, view.due, view.tmux, data].join("\n");
    const changed = writeChanged(cache, record);
    if (scheduled || !changed) return view.line + "⠀";
  }
  const args = ["-S", socket, "set-option", "-g", "status-format[0]", view.tmux];
  if (!compact) args.push(";", "set-option", "-g", "status", "on");
  const result = spawnSync(process.env.AGY_STATUS_BAR_TMUX || "tmux", args, {stdio: "ignore", timeout: 1000});
  return compact ? view.line + "⠀" : result.status === 0 ? "⠀" : view.line;
}

function renew(command, flags) {
  const native = () => {
    const [, , key, , , json] = read(cache).split("\n");
    return {key, state: JSON.parse(json)};
  };
  const first = native();
  const confirmed = overrides();
  const now = Date.now() / 1000;
  const expired = Object.entries(first.state.quota).filter(([id, bucket]) => {
    const effective = effectiveBucket(bucket, confirmed[id]);
    return effective.reset && effective.reset <= now;
  });
  if (expired.length) {
    // The official CLI gets both windows in one metadata request. Keep it off
    // the UI thread; timeouts and stale service results are retried by the PTY.
    const reply = spawnSync(command, [...flags, "usage", "--json"], {
      windowsHide: true, encoding: "utf8", timeout: 20000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1024 * 1024
    });
    if (reply.status === 0) {
      let groups;
      try { groups = JSON.parse((reply.stdout || "").replace(/^\uFEFF/, ""))?.command?.data?.groups; } catch {}
      if (Array.isArray(groups)) {
        const buckets = new Map(groups.flatMap(g => Array.isArray(g.buckets) ? g.buckets.map(b => [b.id, b]) : []));
        for (const [id, original] of Object.entries(first.state.quota)) {
          const bucket = normalizedBucket(buckets.get(id));
          if (original.reset && bucket && (!bucket.reset || bucket.reset > Date.now() / 1000)) {
            confirmed[id] = {forReset: original.reset, forFraction: original.remaining_fraction, bucket};
          }
        }
        writeChanged(cache + ".quota", JSON.stringify(confirmed));
      }
    }
  }
  const {key, state} = native();
  const view = presentation(state, confirmed);
  writeChanged(cache + ".renewed", [key, view.line, view.due, view.tmux].join("\n"));
}

export function runStatusBar() {
  let input;
  try {
    if (process.argv[2] === "--refresh-expired") {
      if (scheduled) renew(process.argv[3], process.argv.slice(4));
    } else {
      input = JSON.parse(fs.readFileSync(0, "utf8").replace(/^\uFEFF/, "").trim() || "{}");
      process.stdout.write(terminalFooter(input || {}));
    }
  } catch {
    if (input) process.stdout.write(safeLine(formatStatus(input)));
    else if (process.argv[2] === undefined) { console.error("Invalid status line input."); process.exitCode = 1; }
  }
}

if (
  import.meta.main ||
  (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
) {
  runStatusBar();
}
