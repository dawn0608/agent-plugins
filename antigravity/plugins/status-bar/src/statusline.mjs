/**
 * Custom status line for Antigravity CLI (agy), executed via Node.js.
 *
 * Split footer layout (Claude Code style):
 *   Left:  <permission/cycle mode> ‧ 5h <XX%> ‧ 7d <XX%>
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

const EXPIRED_RETRY_BASE_S = 30;
const EXPIRED_RETRY_MAX_S = 600;
const POST_TURN_DELAY_S = 5;
const NATIVE_FRESH_GRACE_S = 60;
const POST_TURN_COOLDOWN_S = 90;
const GLOBAL_MIN_INTERVAL_S = 30;
const MAX_FETCHES_PER_HOUR = 20;
const LOCK_STALE_S = 30;
const TRANSCRIPT_TAIL_BYTES = 65536;
const TRANSCRIPT_TAIL_MAX_BYTES = 262144;
const TRANSCRIPT_HEAD_BYTES = 32768;
const QUOTA_STORE_VERSION = 2;
const WORKING_STATES = new Set(["working", "tool_use", "reviewing"]);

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

const fg = ([r, g, b], bold = false) => `\x1b[${bold ? "1;" : ""}38;2;${r};${g};${b}m`;

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const ZERO_WIDTH_CLUSTER_RE =
  /^[\p{Mn}\p{Me}\p{Cf}\p{Cc}\u200B-\u200D\uFE00-\uFE0F\u{E0100}-\u{E01EF}\u1160-\u11FF\uD7B0-\uD7FF]+$/u;
const EMOJI_PRESENTATION_RE = /\p{Emoji_Presentation}/u;
const EXTENDED_PICTOGRAPHIC_RE = /\p{Extended_Pictographic}/u;

function isFullwidthCodePoint(cp) {
  if (cp < 0x1100) return false;
  return (
    cp <= 0x115f ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x3247 && cp !== 0x303f) ||
    (cp >= 0x3250 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0xa4cf) ||
    (cp >= 0xa960 && cp <= 0xa97c) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1aff0 && cp <= 0x1b2ff) ||
    (cp >= 0x1f200 && cp <= 0x1f2ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function graphemeWidth(seg) {
  if (!seg || ZERO_WIDTH_CLUSTER_RE.test(seg)) return 0;
  if (
    EMOJI_PRESENTATION_RE.test(seg) ||
    (seg.includes("\uFE0F") && (EXTENDED_PICTOGRAPHIC_RE.test(seg) || seg.includes("\u20E3")))
  ) {
    return 2;
  }
  const cp = seg.codePointAt(0);
  return isFullwidthCodePoint(cp) ? 2 : 1;
}

function displayWidth(text) {
  const plain = String(text ?? "").replace(/\x1b\[[0-9;]*m/g, "");
  let w = 0;
  for (const { segment } of GRAPHEME_SEGMENTER.segment(plain)) {
    w += graphemeWidth(segment);
  }
  return w;
}

function truncatePlain(text, maxWidth) {
  if (maxWidth <= 0) return "";
  let out = "";
  let w = 0;
  for (const { segment } of GRAPHEME_SEGMENTER.segment(text)) {
    const sw = graphemeWidth(segment);
    if (w + sw > maxWidth) break;
    out += segment;
    w += sw;
  }
  return out;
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
    if (/claude|sonnet|opus|haiku|gpt|codex|openai|anthropic|(?<![a-z0-9])o[134](?![a-z0-9])/.test(hint)) return "3p";
    if (/gemini|(?<![a-z0-9])(neon|carbon|hydrogen|argon)(?![a-z0-9])|orchestrator/.test(hint)) return "gemini";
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
  const quotaSegs = renderQuotaSegments(data);

  const ws = data?.workspace && typeof data.workspace === "object" ? data.workspace : {};
  const dname = dirName(String(ws.current_dir || data?.cwd || ""));
  const dirSeg = dname ? `${DIM}${dname}${RESET}` : "";

  const ctx = data?.context_window && typeof data.context_window === "object" ? data.context_window : {};
  const measured = ctx.context_window_size !== 0 && !(ctx.current_usage === null && !ctx.used_percentage);
  const usedPct = measured && typeof ctx.used_percentage === "number" && Number.isFinite(ctx.used_percentage)
    ? ctx.used_percentage
    : null;

  if (hasWidth && cols < 16) {
    const pctLabel = usedPct !== null ? renderContextBar(usedPct, 0) : "";
    if (pctLabel && displayWidth(modeSeg) + 2 + displayWidth(pctLabel) <= cols) {
      const gap = cols - displayWidth(modeSeg) - displayWidth(pctLabel);
      return modeSeg + " ".repeat(gap) + pctLabel;
    }
    if (pctLabel) return displayWidth(pctLabel) <= cols ? pctLabel : "";
    if (displayWidth(modeSeg) <= cols) return modeSeg;
    const truncated = truncatePlain(cycleMode, cols);
    return truncated ? `${modeColor}${truncated}${RESET}` : "";
  }

  const buildLeft = (includeQuota) => {
    const segs = [modeSeg];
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
  // Prefer the full eight-cell bar. At smaller widths drop detail in the
  // reference plugin's order: directory, model, then effort.
  const layouts = [
    [true, cols >= 50, cols >= 50, cols >= 30],
    [true, false, cols >= 50, cols >= 30],
    [true, false, false, cols >= 30],
    [true, false, false, false],
    [false, false, false, false],
  ];

  let leftContent = buildLeft(false);
  let rightContent = "";
  for (const [incQ, incD, incM, incE] of layouts) {
    const lc = buildLeft(incQ);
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
  if (!file || read(file) === text) return false;
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + ".tmp." + process.pid + "." + Math.random().toString(36).slice(2, 8);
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

function normalizedBucket(bucket, now = Date.now() / 1000) {
  const value = bucket?.remaining_fraction;
  if (bucket?.disabled || !Number.isFinite(value)) return null;
  const reset = Date.parse(bucket.reset_time);
  if (Number.isFinite(reset)) return {remaining_fraction: value, reset: Math.ceil(reset / 1000)};
  const rel = Number(bucket?.reset_in_seconds);
  return {remaining_fraction: value, reset: Number.isFinite(rel) && rel > 0 ? Math.ceil(now + rel) : 0};
}

function estimateTokensFromChars(chars) {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  return Math.ceil(chars / 3.2);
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

function parseTranscriptHeadOverhead(fd, fileSize) {
  const text = readSlice(fd, 0, Math.min(fileSize, TRANSCRIPT_HEAD_BYTES));
  const lines = text.split("\n");
  let firstUserChars = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj?.type === "USER_INPUT" && typeof obj.content === "string") {
      firstUserChars += obj.content.length;
    } else if (obj?.type === "PLANNER_RESPONSE") {
      const totalIn = (Number(obj.input_tokens) || 0) + (Number(obj.cache_read_tokens) || 0);
      if (totalIn > 0) {
        const userEst = Math.min(Math.round(totalIn * 0.5), estimateTokensFromChars(firstUserChars));
        return Math.max(0, totalIn - userEst);
      }
    }
  }
  return null;
}

function resolveTranscriptPath(input) {
  const raw = typeof input?.transcript_path === "string" ? input.transcript_path.trim() : "";
  const candidates = [];
  if (raw) {
    candidates.push(raw);
    // agy CLI v1.5.x may emit `.gemini/antigravity/brain/...` while writing to `.gemini/antigravity-cli/brain/...`.
    const cliAlt = raw.replace(/([\\/]\.gemini[\\/])antigravity([\\/]brain[\\/])/i, "$1antigravity-cli$2");
    if (cliAlt !== raw) candidates.push(cliAlt);
  }
  const cid = typeof (input?.conversation_id || input?.session_id) === "string"
    ? String(input.conversation_id || input.session_id).trim()
    : "";
  if (cid && !/[\\/]/.test(cid) && cid !== "." && cid !== "..") {
    const derived = path.join(
      os.homedir(), ".gemini", "antigravity-cli", "brain", cid, ".system_generated", "logs", "transcript.jsonl",
    );
    if (!candidates.includes(derived)) candidates.push(derived);
  }
  for (const p of candidates) {
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  if (raw) {
    const cliAlt = raw.replace(/([\\/]\.gemini[\\/])antigravity([\\/]brain[\\/])/i, "$1antigravity-cli$2");
    return cliAlt !== raw ? cliAlt : raw;
  }
  return candidates[0] || "";
}

function inspectTranscript(transcriptPath, prevMeta) {
  if (typeof transcriptPath !== "string" || !transcriptPath.trim()) return null;
  let stat;
  try { stat = fs.statSync(transcriptPath); } catch { return null; }
  if (!stat.isFile() || stat.size === 0) return null;
  if (
    prevMeta &&
    prevMeta.path === transcriptPath &&
    prevMeta.size === stat.size &&
    prevMeta.mtimeMs === stat.mtimeMs
  ) {
    return prevMeta;
  }

  let fd;
  try {
    fd = fs.openSync(transcriptPath, "r");
    let lastPlanner = null;
    let lastCheckpoint = null;
    let trailingChars = 0;
    let tailBytes = Math.min(stat.size, TRANSCRIPT_TAIL_BYTES);
    for (let attempt = 0; attempt < 2; attempt++) {
      const offset = stat.size - tailBytes;
      const lines = readSlice(fd, offset, tailBytes).split("\n");
      if (offset > 0) lines.shift();
      lastPlanner = null;
      lastCheckpoint = null;
      trailingChars = 0;
      for (let i = lines.length - 1; i >= 0; i--) {
        const raw = lines[i].trim();
        if (!raw) continue;
        let obj;
        try { obj = JSON.parse(raw); } catch { continue; }
        const type = obj?.type;
        const status = obj?.status;
        const stepIndex = typeof obj?.step_index === "number" ? obj.step_index : -1;
        if (type === "PLANNER_RESPONSE" && (!status || status === "DONE")) {
          const tokens = (Number(obj.input_tokens) || 0) + (Number(obj.cache_read_tokens) || 0);
          lastPlanner = {stepIndex, tokens, outputTokens: Number(obj.output_tokens) || 0};
          break;
        }
        if (type === "CHECKPOINT" && status === "DONE" && !lastCheckpoint) {
          lastCheckpoint = {
            stepIndex,
            preTokens: (Number(obj.input_tokens) || 0) + (Number(obj.cache_read_tokens) || 0),
            outputTokens: Number(obj.output_tokens) || 0,
            contentLen: typeof obj.content === "string" ? obj.content.length : 0,
          };
          continue;
        }
        if (!lastPlanner && !lastCheckpoint && typeof obj?.content === "string") {
          trailingChars += obj.content.length;
        }
      }
      if (lastPlanner || lastCheckpoint || tailBytes >= stat.size || tailBytes >= TRANSCRIPT_TAIL_MAX_BYTES) break;
      tailBytes = Math.min(stat.size, TRANSCRIPT_TAIL_MAX_BYTES);
    }

    let baseOverhead = prevMeta?.path === transcriptPath && Number.isFinite(prevMeta.baseOverhead)
      ? prevMeta.baseOverhead
      : null;
    if (lastCheckpoint && !Number.isFinite(baseOverhead)) {
      baseOverhead = parseTranscriptHeadOverhead(fd, stat.size);
    }

    return {
      path: transcriptPath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      lastPlanner,
      lastCheckpoint,
      trailingChars,
      baseOverhead,
    };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function resolveContextPercent(rawCtx, transcriptInfo, session) {
  const ctx = rawCtx && typeof rawCtx === "object" ? rawCtx : {};
  const measured = ctx.measured !== undefined
    ? Boolean(ctx.measured)
    : ctx.context_window_size !== 0 && !(ctx.current_usage === null && !ctx.used_percentage);
  const rawPct = measured && typeof ctx.used_percentage === "number" && Number.isFinite(ctx.used_percentage)
    ? ctx.used_percentage
    : null;
  if (rawPct === null) return null;

  const cuTokens = Number.isFinite(ctx.current_usage_tokens)
    ? ctx.current_usage_tokens
    : ctx.current_usage && typeof ctx.current_usage === "object"
      ? (Number(ctx.current_usage.input_tokens) || 0) +
        (Number(ctx.current_usage.cache_read_input_tokens) || 0) +
        (Number(ctx.current_usage.cache_creation_input_tokens) || 0)
      : 0;

  // Completed CHECKPOINT after the last PLANNER_RESPONSE (manual /compact or auto-compact).
  if (transcriptInfo?.lastCheckpoint) {
    const cp = transcriptInfo.lastCheckpoint;
    const preTokens = cp.preTokens || transcriptInfo.lastPlanner?.tokens || cuTokens;
    const summaryTokens = cp.outputTokens || estimateTokensFromChars(cp.contentLen);
    const baseOverhead = Number.isFinite(transcriptInfo.baseOverhead)
      ? transcriptInfo.baseOverhead
      : Math.min(15000, Math.round(preTokens * 0.05));
    const postTokens = baseOverhead + summaryTokens + estimateTokensFromChars(transcriptInfo.trailingChars);

    if (preTokens > 0 && postTokens > 0 && postTokens < preTokens && rawPct > 0) {
      let stale = false;
      let refTokens = preTokens;
      if (cuTokens > 0) {
        stale = cuTokens >= preTokens * 0.75 && cuTokens > postTokens * 1.25;
        refTokens = cuTokens;
      } else if (Number.isFinite(ctx.context_window_size) && ctx.context_window_size > 0) {
        const minStalePct = (preTokens / ctx.context_window_size) * 100 * 0.85;
        stale = rawPct >= minStalePct && preTokens > postTokens * 1.25;
      } else {
        stale = preTokens > postTokens * 1.5 && rawPct > 10;
      }
      if (stale) {
        const estimated = (rawPct * postTokens) / refTokens;
        if (estimated < rawPct) return Math.max(1, Math.min(rawPct, estimated));
      }
    }
    return rawPct;
  }

  // Rewind within the same conversation where transcript step_index strictly decreased
  // while native used_percentage still holds the pre-rewind reading.
  const anchor = session?.rewindAnchor;
  if (
    anchor &&
    transcriptInfo?.lastPlanner &&
    transcriptInfo.path === anchor.transcriptPath &&
    transcriptInfo.lastPlanner.stepIndex === anchor.rewoundStep &&
    anchor.preTokens > 0 &&
    transcriptInfo.lastPlanner.tokens > 0 &&
    Math.abs(rawPct - anchor.rawUsedPct) < 0.5
  ) {
    const estimated = (rawPct * transcriptInfo.lastPlanner.tokens) / anchor.preTokens;
    return Math.max(1, Math.min(rawPct, estimated));
  }

  return rawPct;
}

function emptyQuotaStore() {
  return {
    version: QUOTA_STORE_VERSION,
    buckets: {},
    lastNativeChangeAt: 0,
    lastFetchAt: 0,
    nextAllowedFetchAt: 0,
    consecutiveFailures: 0,
    fetchHistory: [],
  };
}

function readQuotaStore(file) {
  if (!file) return emptyQuotaStore();
  try {
    const saved = JSON.parse(read(file));
    if (!saved || typeof saved !== "object" || saved.version !== QUOTA_STORE_VERSION) return emptyQuotaStore();
    return {
      version: QUOTA_STORE_VERSION,
      buckets: saved.buckets && typeof saved.buckets === "object" ? saved.buckets : {},
      lastNativeChangeAt: Number.isFinite(saved.lastNativeChangeAt) ? saved.lastNativeChangeAt : 0,
      lastFetchAt: Number.isFinite(saved.lastFetchAt) ? saved.lastFetchAt : 0,
      nextAllowedFetchAt: Number.isFinite(saved.nextAllowedFetchAt) ? saved.nextAllowedFetchAt : 0,
      consecutiveFailures: Number.isFinite(saved.consecutiveFailures) ? saved.consecutiveFailures : 0,
      fetchHistory: Array.isArray(saved.fetchHistory) ? saved.fetchHistory.filter(Number.isFinite) : [],
    };
  } catch {
    return emptyQuotaStore();
  }
}

function writeQuotaStore(file, store) {
  if (!file) return false;
  try {
    return writeChanged(file, JSON.stringify(store));
  } catch {
    return false;
  }
}

function sharedQuotaPathFor(input) {
  const email = typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
  if (email) {
    const tier = typeof input?.plan_tier === "string" ? input.plan_tier.trim().toLowerCase() : "";
    const dir =
      process.env.AGY_STATUS_BAR_CACHE_DIR ||
      path.join(os.homedir(), ".gemini", "antigravity-cli", "status-bar", "cache");
    return path.join(dir, `quota-${stamp(`acct:${email}|${tier}`)}.json`);
  }
  return cache ? cache + ".quota" : "";
}

function isNewerBucket(candidate, baseline, now, {authoritative = false, nativeIncreased = false} = {}) {
  if (!candidate || candidate.disabled || !Number.isFinite(candidate.remaining_fraction)) return false;
  if (!baseline) return true;

  const candObs = candidate.observedAt || 0;
  const baseObs = baseline.observedAt || 0;
  const obsNewer = authoritative ? candObs >= baseObs : candObs > baseObs;

  if (baseline.disabled) {
    return (authoritative || nativeIncreased || Boolean(candidate.fresh)) && obsNewer;
  }
  if (!Number.isFinite(baseline.remaining_fraction)) return true;

  const baseReset = baseline.reset || 0;
  const candReset = candidate.reset || 0;
  const baseExpired = baseReset > 0 && baseReset <= now;
  const candExpired = candReset > 0 && candReset <= now;

  if (baseExpired && !candExpired) return true;
  if (!baseExpired && candExpired) return false;

  if (baseReset > 0 && candReset > 0 && Math.abs(candReset - baseReset) > 60) {
    return candReset > baseReset;
  }

  if (baseReset === 0 && candReset > now) {
    if ((baseline.source === "usage" || baseline.fresh) && baseObs > candObs) return false;
    return true;
  }
  if (candReset === 0 && baseReset > now) {
    return (authoritative || nativeIncreased) && obsNewer;
  }

  if (candidate.remaining_fraction < baseline.remaining_fraction - 1e-6) return true;
  if (candidate.remaining_fraction > baseline.remaining_fraction + 1e-6) {
    return (authoritative || nativeIncreased) && obsNewer;
  }
  return false;
}

function readSessionState() {
  if (!cache) return {};
  try {
    const saved = JSON.parse(read(cache + ".session"));
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

function writeSessionState(session) {
  if (!cache) return;
  try { writeChanged(cache + ".session", JSON.stringify(session)); } catch {}
}

function normalizeAllQuotas(quotaObj, now) {
  const out = {};
  if (!quotaObj || typeof quotaObj !== "object") return out;
  for (const [id, raw] of Object.entries(quotaObj)) {
    if (!/-(5h|weekly)$/.test(id)) continue;
    if (raw?.disabled) {
      out[id] = {disabled: true};
      continue;
    }
    const b = normalizedBucket(raw, now);
    if (b) out[id] = b;
  }
  return out;
}

function snapshot(input, now, transcriptInfo, session, sharedQuotaPath, transcriptPath) {
  // Cache only fields that determine this pane's display and local/shared refresh hooks.
  const model = input.model && {display_name: input.model.display_name, id: input.model.id, effort: input.model.effort};
  const ctx = input.context_window && typeof input.context_window === "object" ? input.context_window : {};
  const measured = ctx.context_window_size !== 0 && !(ctx.current_usage === null && !ctx.used_percentage);
  const cu = ctx.current_usage && typeof ctx.current_usage === "object" ? ctx.current_usage : null;
  const cuTokens = cu
    ? (Number(cu.input_tokens) || 0) +
      (Number(cu.cache_read_input_tokens) || 0) +
      (Number(cu.cache_creation_input_tokens) || 0)
    : 0;
  const rawContext = {
    measured,
    context_window_size: Number.isFinite(ctx.context_window_size) ? ctx.context_window_size : undefined,
    used_percentage: measured && Number.isFinite(ctx.used_percentage) ? ctx.used_percentage : null,
    current_usage_tokens: cuTokens,
  };
  const effectivePct = resolveContextPercent(rawContext, transcriptInfo, session);
  const state = {
    terminal_width: input.terminal_width,
    cycle_mode: input.cycle_mode,
    model,
    cwd: dirName(input.workspace?.current_dir || input.cwd),
    context_window: {used_percentage: effectivePct !== null ? Math.round(effectivePct) : null},
    raw_context_window: rawContext,
    quota: {},
    has_quota: Boolean(input.quota && typeof input.quota === "object" && Object.keys(input.quota).length > 0),
    transcript_path: transcriptPath || "",
    shared_quota_path: sharedQuotaPath || "",
    native_quota_at: session?.nativeQuotaAt || 0,
    turn_work_at: session?.turnWorkAt || 0,
    post_turn_at: session?.postTurnAt || 0,
  };
  const prefix = quotaPrefix(input);
  if (prefix) {
    for (const suffix of ["5h", "weekly"]) {
      const id = `${prefix}-${suffix}`;
      const raw = input.quota?.[id];
      if (raw?.disabled) {
        state.quota[id] = {disabled: true};
      } else {
        const bucket = normalizedBucket(raw, now);
        if (bucket) state.quota[id] = bucket;
      }
    }
  }
  return state;
}

function recentFetchHistory(store, now) {
  const cutoff = now - 3600;
  return (store.fetchHistory || []).filter((t) => Number.isFinite(t) && t > cutoff && t <= now + 60);
}

function presentation(state, store, now = Date.now() / 1000, transcriptInfo = null, session = null) {
  const effectivePct = state.raw_context_window
    ? resolveContextPercent(state.raw_context_window, transcriptInfo, session)
    : state.context_window?.used_percentage ?? null;
  const context_window = {used_percentage: effectivePct !== null ? Math.round(effectivePct) : null};

  const buckets = store?.buckets || {};
  const quota = {};
  let expiryDue = 0;
  let hasExpired = false;
  const prefix = quotaPrefix(state);
  const ids = new Set(Object.keys(state.quota || {}));
  if (prefix && state.has_quota) {
    for (const suffix of ["5h", "weekly"]) {
      const id = `${prefix}-${suffix}`;
      if (!ids.has(id) && buckets[id] && !buckets[id].disabled && (!buckets[id].reset || buckets[id].reset > now)) {
        ids.add(id);
      }
    }
  }

  for (const id of ids) {
    const rawOriginal = state.quota?.[id] || null;
    if (rawOriginal?.disabled) continue;
    const original = rawOriginal ? {...rawOriginal, observedAt: state.native_quota_at || 0} : null;
    const shared = buckets[id] || null;
    if (shared?.disabled) {
      if (!original) continue;
      const sharedObs = shared.observedAt || 0;
      const origObs = original.observedAt || 0;
      const sharedNewer = shared.source === "usage" ? sharedObs >= origObs : sharedObs > origObs;
      if (sharedNewer) continue;
    }
    const bucket = original
      ? (isNewerBucket(shared, original, now, {authoritative: shared?.source === "usage"}) ? shared : original)
      : shared;
    if (!bucket || bucket.disabled) continue;
    const expired = bucket.reset > 0 && bucket.reset <= now;
    quota[id] = expired ? {pending: true} : bucket;
    if (expired) hasExpired = true;
    if (bucket.reset > 0 && (!expiryDue || bucket.reset < expiryDue)) expiryDue = bucket.reset;
  }

  const history = recentFetchHistory(store || emptyQuotaStore(), now);
  const hourCappedUntil = history.length >= MAX_FETCHES_PER_HOUR ? Math.ceil(history[0] + 3600) : 0;
  if (hasExpired) {
    expiryDue = Math.ceil(Math.max(
      expiryDue,
      store?.nextAllowedFetchAt || 0,
      store?.lastFetchAt ? store.lastFetchAt + GLOBAL_MIN_INTERVAL_S : 0,
      hourCappedUntil,
    ));
  } else if (expiryDue > 0) {
    expiryDue = Math.ceil(expiryDue);
  }

  let postDue = 0;
  if (
    !hasExpired &&
    state.post_turn_at > 0 &&
    Object.keys(quota).length > 0 &&
    (store?.lastNativeChangeAt || 0) < (state.turn_work_at || 0) &&
    (store?.lastFetchAt || 0) < (state.turn_work_at || 0) &&
    history.length < MAX_FETCHES_PER_HOUR
  ) {
    postDue = Math.ceil(Math.max(
      state.post_turn_at,
      (store?.lastNativeChangeAt || 0) + NATIVE_FRESH_GRACE_S,
      (store?.lastFetchAt || 0) + POST_TURN_COOLDOWN_S,
      store?.nextAllowedFetchAt || 0,
    ));
  }

  let due = 0;
  if (expiryDue > 0 && postDue > 0) due = Math.min(expiryDue, postDue);
  else due = expiryDue || postDue;

  const line = safeLine(formatStatus({...state, context_window, quota}));
  return {line, due, tmux: tmuxFormat(line)};
}

function updateSessionAndQuota(input, now, transcriptInfo, sharedQuotaPath, transcriptPath, prev = readSessionState()) {
  const prevRawQuota = prev.rawQuota && typeof prev.rawQuota === "object" ? prev.rawQuota : {};
  const allNative = normalizeAllQuotas(input.quota, now);

  let store = readQuotaStore(sharedQuotaPath);
  let storeChanged = false;
  let anyNativeChanged = false;
  let storeBucketUpdated = false;
  for (const [id, curr] of Object.entries(allNative)) {
    const old = prevRawQuota[id];
    if (curr.disabled) {
      if (old && !old.disabled) anyNativeChanged = true;
      if (!store.buckets[id]?.disabled) {
        store.buckets[id] = {disabled: true, observedAt: now, source: "native"};
        storeChanged = true;
        storeBucketUpdated = true;
      }
      continue;
    }
    const changed = Boolean(
      old &&
        (old.disabled ||
          Math.abs(old.remaining_fraction - curr.remaining_fraction) > 1e-6 ||
          Math.abs((old.reset || 0) - (curr.reset || 0)) > 60),
    );
    const increased = Boolean(
      old &&
        !old.disabled &&
        curr.remaining_fraction > old.remaining_fraction + 1e-6 &&
        Math.abs((curr.reset || 0) - (old.reset || 0)) <= 60,
    );
    if (changed) anyNativeChanged = true;
    const candidate = {...curr, observedAt: now, source: "native", fresh: changed};
    if (isNewerBucket(candidate, store.buckets[id], now, {nativeIncreased: increased})) {
      store.buckets[id] = {remaining_fraction: curr.remaining_fraction, reset: curr.reset, observedAt: now, source: "native"};
      storeChanged = true;
      storeBucketUpdated = true;
    }
  }
  if (anyNativeChanged || storeBucketUpdated) {
    store.lastNativeChangeAt = Math.max(store.lastNativeChangeAt || 0, now);
    storeChanged = true;
  }
  if (storeChanged && sharedQuotaPath) {
    writeQuotaStore(sharedQuotaPath, store);
  }

  const ctx = input.context_window && typeof input.context_window === "object" ? input.context_window : {};
  const rawUsedPct = typeof ctx.used_percentage === "number" && Number.isFinite(ctx.used_percentage)
    ? ctx.used_percentage
    : null;
  const tPath = transcriptPath || "";
  const sameTranscript = Boolean(tPath && prev.transcript?.path === tPath);
  const currPlannerStep = transcriptInfo?.lastPlanner?.stepIndex ?? -1;
  const currPlannerTokens = transcriptInfo?.lastPlanner?.tokens ?? 0;
  const currCheckpointStep = transcriptInfo?.lastCheckpoint?.stepIndex ?? -1;

  // Detect and maintain rewind anchor until native used_percentage updates or a new turn advances stepIndex.
  let rewindAnchor = null;
  if (
    sameTranscript &&
    !transcriptInfo?.lastCheckpoint &&
    currPlannerStep >= 0 &&
    rawUsedPct !== null
  ) {
    const hasActiveAnchor = Boolean(
      prev.rewindAnchor &&
      prev.rewindAnchor.transcriptPath === tPath &&
      Math.abs(rawUsedPct - prev.rewindAnchor.rawUsedPct) < 0.5,
    );
    if (hasActiveAnchor && prev.rewindAnchor.rewoundStep === currPlannerStep) {
      rewindAnchor = prev.rewindAnchor;
    } else if (
      hasActiveAnchor &&
      currPlannerStep < prev.rewindAnchor.rewoundStep &&
      currPlannerTokens > 0 &&
      currPlannerTokens < prev.rewindAnchor.preTokens * 0.85
    ) {
      rewindAnchor = {
        transcriptPath: tPath,
        rewoundStep: currPlannerStep,
        preTokens: prev.rewindAnchor.preTokens,
        rawUsedPct: prev.rewindAnchor.rawUsedPct,
      };
    } else if (
      Number.isFinite(prev.lastPlannerStep) &&
      prev.lastPlannerStep > currPlannerStep &&
      Number.isFinite(prev.lastPlannerTokens) &&
      prev.lastPlannerTokens > 0 &&
      currPlannerTokens > 0 &&
      currPlannerTokens < prev.lastPlannerTokens * 0.85 &&
      Number.isFinite(prev.rawUsedPct) &&
      Math.abs(rawUsedPct - prev.rawUsedPct) < 0.5
    ) {
      rewindAnchor = {
        transcriptPath: tPath,
        rewoundStep: currPlannerStep,
        preTokens: prev.lastPlannerTokens,
        rawUsedPct: prev.rawUsedPct,
      };
    }
  }

  const agentState = typeof input.agent_state === "string" ? input.agent_state.trim().toLowerCase() : "";
  const isWorking = WORKING_STATES.has(agentState);
  const wasWorking = WORKING_STATES.has(prev.lastAgentState || "");
  const pctChanged = rawUsedPct !== null && Number.isFinite(prev.rawUsedPct) && Math.abs(rawUsedPct - prev.rawUsedPct) >= 0.05;
  const stepAdvanced = sameTranscript && currPlannerStep > (prev.lastPlannerStep ?? -1);
  const checkpointAdvanced = sameTranscript && currCheckpointStep > (prev.lastCheckpointStep ?? -1);
  const workChanged = pctChanged || stepAdvanced || checkpointAdvanced;

  let turnWorkAt = prev.turnWorkAt || 0;
  let postTurnAt = prev.postTurnAt || 0;
  if (!sameTranscript && tPath && prev.transcript?.path) {
    turnWorkAt = 0;
    postTurnAt = 0;
  }
  if (isWorking) {
    turnWorkAt = now;
    postTurnAt = 0;
  } else if (agentState === "idle") {
    if (wasWorking || workChanged) {
      turnWorkAt = now;
      postTurnAt = now + POST_TURN_DELAY_S;
    }
  }
  if (
    anyNativeChanged ||
    (turnWorkAt > 0 && (store.lastNativeChangeAt || 0) >= turnWorkAt) ||
    (turnWorkAt > 0 && (store.lastFetchAt || 0) >= turnWorkAt)
  ) {
    postTurnAt = 0;
  }

  const nextSession = {
    transcript: transcriptInfo,
    rawQuota: allNative,
    nativeQuotaAt: anyNativeChanged || !prev.nativeQuotaAt ? now : prev.nativeQuotaAt,
    lastAgentState: agentState || prev.lastAgentState || "",
    turnWorkAt,
    postTurnAt,
    lastPlannerStep: currPlannerStep >= 0 ? currPlannerStep : (sameTranscript ? prev.lastPlannerStep ?? -1 : -1),
    lastPlannerTokens: currPlannerTokens > 0 ? currPlannerTokens : (sameTranscript ? prev.lastPlannerTokens ?? 0 : 0),
    rawUsedPct,
    lastCheckpointStep: currCheckpointStep >= 0 ? currCheckpointStep : (sameTranscript ? prev.lastCheckpointStep ?? -1 : -1),
    rewindAnchor,
  };
  writeSessionState(nextSession);
  return {store, session: nextSession};
}

// Native callbacks are the sole writer of footer. A renewal writes a separate
// presentation keyed to that exact native record, even if a resize or turn
// completes while the service request is in flight.
function terminalFooter(input) {
  const now = Date.now() / 1000;
  const prevSession = readSessionState();
  const transcriptPath = resolveTranscriptPath(input);
  const transcriptInfo = inspectTranscript(transcriptPath, prevSession.transcript);
  const sharedQuotaPath = sharedQuotaPathFor(input);
  const {store, session} = updateSessionAndQuota(input, now, transcriptInfo, sharedQuotaPath, transcriptPath, prevSession);
  const state = snapshot(input, now, transcriptInfo, session, sharedQuotaPath, transcriptPath);
  const view = presentation(state, store, now, transcriptInfo, session);
  if (!wrapped && !compact) return view.line;
  if (compact) {
    const data = JSON.stringify(state);
    const key = stamp(data + "\n" + view.line);
    const record = [
      state.terminal_width,
      view.line,
      key,
      view.due,
      view.tmux,
      data,
      state.transcript_path,
      state.shared_quota_path,
    ].join("\n");
    const changed = writeChanged(cache, record);
    if (scheduled || !changed || !socket) return view.line + "⠀";
  }
  if (!socket) return view.line;
  const args = ["-S", socket, "set-option", "-g", "status-format[0]", view.tmux];
  if (!compact) args.push(";", "set-option", "-g", "status", "on");
  const result = spawnSync(process.env.AGY_STATUS_BAR_TMUX || "tmux", args, {stdio: "ignore", timeout: 1000});
  return compact ? view.line + "⠀" : result.status === 0 ? "⠀" : view.line;
}

function acquireLock(lockPath) {
  if (!lockPath) return () => {};
  fs.mkdirSync(path.dirname(lockPath), {recursive: true});
  const token = `${process.pid}-${process.hrtime.bigint()}-${Math.random().toString(36).slice(2, 10)}`;
  const reclaimPath = lockPath + ".reclaim";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      try { fs.writeFileSync(fd, `${token}\n${Date.now()}\n`); } finally { fs.closeSync(fd); }
      return () => {
        try {
          if (read(lockPath).split("\n")[0] === token) fs.rmSync(lockPath, {force: true});
        } catch {}
      };
    } catch (err) {
      if (err?.code !== "EEXIST") return null;
      let stale = false;
      try {
        const stat = fs.statSync(lockPath);
        stale = Date.now() - stat.mtimeMs > LOCK_STALE_S * 1000;
      } catch {
        continue;
      }
      if (!stale) return null;
      let reclaimFd = null;
      try {
        reclaimFd = fs.openSync(reclaimPath, "wx", 0o600);
      } catch (rErr) {
        if (rErr?.code === "EEXIST") {
          try {
            if (Date.now() - fs.statSync(reclaimPath).mtimeMs > LOCK_STALE_S * 1000) {
              fs.rmSync(reclaimPath, {force: true});
            }
          } catch {}
        }
        return null;
      }
      try {
        try { fs.writeFileSync(reclaimFd, `${token}\n${Date.now()}\n`); } finally { fs.closeSync(reclaimFd); }
        const stat2 = fs.statSync(lockPath);
        if (Date.now() - stat2.mtimeMs > LOCK_STALE_S * 1000) {
          fs.rmSync(lockPath, {force: true});
        } else {
          return null;
        }
      } catch {
        // Lock disappeared while reclaiming; retry acquire.
      } finally {
        try {
          if (read(reclaimPath).split("\n")[0] === token) fs.rmSync(reclaimPath, {force: true});
        } catch {}
      }
    }
  }
  return null;
}

function readNativeRecord() {
  const parts = read(cache).split("\n");
  if (parts.length < 6 || !parts[5]) return null;
  return {key: parts[2], state: JSON.parse(parts[5])};
}

function writeRenewedFromLocal(now = Date.now() / 1000) {
  const rec = readNativeRecord();
  if (!rec) return;
  const session = readSessionState();
  const transcriptInfo = inspectTranscript(rec.state.transcript_path, session.transcript);
  if (transcriptInfo && cache) {
    const currStep = transcriptInfo.lastPlanner?.stepIndex ?? -1;
    const currTokens = transcriptInfo.lastPlanner?.tokens ?? 0;
    const rawPct = rec.state.raw_context_window?.used_percentage;
    if (!transcriptInfo.lastCheckpoint && currStep >= 0 && Number.isFinite(rawPct)) {
      const prevAnchor =
        session.rewindAnchor &&
        session.rewindAnchor.transcriptPath === transcriptInfo.path &&
        Math.abs(rawPct - session.rewindAnchor.rawUsedPct) < 0.5
          ? session.rewindAnchor
          : null;
      if (
        prevAnchor &&
        currStep < prevAnchor.rewoundStep &&
        currTokens > 0 &&
        currTokens < prevAnchor.preTokens * 0.85
      ) {
        session.rewindAnchor = {
          transcriptPath: transcriptInfo.path,
          rewoundStep: currStep,
          preTokens: prevAnchor.preTokens,
          rawUsedPct: prevAnchor.rawUsedPct,
        };
      } else if (
        !prevAnchor &&
        Number.isFinite(session.lastPlannerStep) &&
        session.lastPlannerStep > currStep &&
        Number.isFinite(session.lastPlannerTokens) &&
        session.lastPlannerTokens > 0 &&
        currTokens > 0 &&
        currTokens < session.lastPlannerTokens * 0.85
      ) {
        session.rewindAnchor = {
          transcriptPath: transcriptInfo.path,
          rewoundStep: currStep,
          preTokens: session.lastPlannerTokens,
          rawUsedPct: rawPct,
        };
      }
    }
    session.transcript = transcriptInfo;
    writeSessionState(session);
  }
  const store = readQuotaStore(rec.state.shared_quota_path || (cache + ".quota"));
  const view = presentation(rec.state, store, now, transcriptInfo, session);
  writeChanged(cache + ".renewed", [rec.key, view.line, view.due, view.tmux].join("\n"));
}

function shouldFetchQuota(state, store, now) {
  let activeCount = 0;
  const expired = Object.entries(state.quota || {}).filter(([id, rawBucket]) => {
    if (!rawBucket || rawBucket.disabled) return false;
    const bucket = {...rawBucket, observedAt: state.native_quota_at || 0};
    const shared = store.buckets[id];
    if (shared?.disabled) {
      const sharedObs = shared.observedAt || 0;
      const origObs = bucket.observedAt || 0;
      if (shared.source === "usage" ? sharedObs >= origObs : sharedObs > origObs) return false;
    }
    activeCount++;
    const effective = isNewerBucket(shared, bucket, now, {authoritative: shared?.source === "usage"})
      ? shared
      : bucket;
    return effective && !effective.disabled && effective.reset > 0 && effective.reset <= now;
  });
  const history = recentFetchHistory(store, now);
  if (history.length >= MAX_FETCHES_PER_HOUR) return {need: false, expired};
  if (now < (store.nextAllowedFetchAt || 0)) return {need: false, expired};
  if (store.lastFetchAt > 0 && now - store.lastFetchAt < GLOBAL_MIN_INTERVAL_S) return {need: false, expired};
  if (expired.length > 0) return {need: true, kind: "expired", expired};

  const needsPostTurn =
    state.post_turn_at > 0 &&
    activeCount > 0 &&
    now >= state.post_turn_at &&
    (store.lastNativeChangeAt || 0) < (state.turn_work_at || 0) &&
    (store.lastFetchAt || 0) < (state.turn_work_at || 0) &&
    now - (store.lastNativeChangeAt || 0) >= NATIVE_FRESH_GRACE_S &&
    now - (store.lastFetchAt || 0) >= POST_TURN_COOLDOWN_S;
  if (needsPostTurn) return {need: true, kind: "post-turn", expired: []};
  return {need: false, expired: []};
}

function renew(command, flags) {
  const first = readNativeRecord();
  if (!first) return;
  const quotaFile = first.state.shared_quota_path || (cache + ".quota");
  const now = Date.now() / 1000;
  const initialStore = readQuotaStore(quotaFile);
  const initialCheck = shouldFetchQuota(first.state, initialStore, now);

  if (initialCheck.need && command) {
    const release = acquireLock(quotaFile + ".lock");
    if (release) {
      try {
        // Double-check after acquiring the cross-process lock.
        const store = readQuotaStore(quotaFile);
        const checkNow = Date.now() / 1000;
        const check = shouldFetchQuota(first.state, store, checkNow);
        if (check.need) {
          store.lastFetchAt = checkNow;
          store.fetchHistory = [...recentFetchHistory(store, checkNow), checkNow];
          // Persist fetch reservation before the blocking network call.
          writeQuotaStore(quotaFile, store);

          // The official CLI gets all groups in one metadata request. Keep it off
          // the UI thread; global lock, cooldown, backoff and hourly cap prevent abuse.
          const reply = spawnSync(command, [...flags, "usage", "--json"], {
            windowsHide: true, encoding: "utf8", timeout: 20000, killSignal: "SIGKILL",
            stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1024 * 1024,
          });
          let groups = null;
          if (reply.status === 0) {
            try { groups = JSON.parse((reply.stdout || "").replace(/^\uFEFF/, ""))?.command?.data?.groups; } catch {}
          }
          const doneNow = Date.now() / 1000;
          // Re-read store so concurrent native callbacks during the network call are preserved.
          const latest = readQuotaStore(quotaFile);
          latest.lastFetchAt = Math.max(latest.lastFetchAt || 0, checkNow);
          const mergedHistory = recentFetchHistory(latest, doneNow);
          if (!mergedHistory.includes(checkNow)) mergedHistory.push(checkNow);
          mergedHistory.sort((a, b) => a - b);
          latest.fetchHistory = mergedHistory;

          let resolvedAllExpired = true;
          if (Array.isArray(groups)) {
            const buckets = new Map(
              groups.flatMap((g) => (Array.isArray(g.buckets) ? g.buckets.map((b) => [b.id, b]) : [])),
            );
            for (const [id, rawBucket] of buckets.entries()) {
              if (rawBucket?.disabled) {
                const existing = latest.buckets[id];
                if (!existing || (existing.observedAt || 0) <= checkNow) {
                  latest.buckets[id] = {disabled: true, observedAt: checkNow, source: "usage"};
                }
                continue;
              }
              const bucket = normalizedBucket(rawBucket, doneNow);
              if (bucket && (!bucket.reset || bucket.reset > doneNow)) {
                const cand = {
                  remaining_fraction: bucket.remaining_fraction,
                  reset: bucket.reset,
                  observedAt: checkNow,
                  source: "usage",
                };
                const existing = latest.buckets[id];
                if (
                  !existing ||
                  isNewerBucket(cand, existing, doneNow, {authoritative: true}) ||
                  (!existing.disabled && existing.source !== "usage" && (existing.observedAt || 0) <= checkNow)
                ) {
                  latest.buckets[id] = cand;
                }
              }
            }
            for (const [id] of check.expired) {
              const updated = latest.buckets[id];
              if (!updated || (!updated.disabled && updated.reset > 0 && updated.reset <= doneNow)) {
                resolvedAllExpired = false;
              }
            }
            if (check.kind === "post-turn" || resolvedAllExpired) {
              latest.consecutiveFailures = 0;
              latest.nextAllowedFetchAt = doneNow + GLOBAL_MIN_INTERVAL_S;
            } else {
              latest.consecutiveFailures = (latest.consecutiveFailures || 0) + 1;
              const delay = Math.min(
                EXPIRED_RETRY_MAX_S,
                EXPIRED_RETRY_BASE_S * Math.pow(2, latest.consecutiveFailures - 1),
              );
              latest.nextAllowedFetchAt = doneNow + delay;
            }
          } else {
            latest.consecutiveFailures = (latest.consecutiveFailures || 0) + 1;
            const delay = Math.min(
              EXPIRED_RETRY_MAX_S,
              EXPIRED_RETRY_BASE_S * Math.pow(2, latest.consecutiveFailures - 1),
            );
            latest.nextAllowedFetchAt = doneNow + delay;
          }
          writeQuotaStore(quotaFile, latest);
        }
      } finally {
        release();
      }
    }
  }
  writeRenewedFromLocal(Date.now() / 1000);
}

function handleRenderPayload(rawText) {
  let input;
  try {
    input = JSON.parse(rawText.replace(/^\uFEFF/, "").trim() || "{}");
    return {ok: true, out: terminalFooter(input || {})};
  } catch {
    if (input) return {ok: true, out: safeLine(formatStatus(input))};
    return {ok: false, out: ""};
  }
}

function serve() {
  const exitClean = () => process.exit(0);
  process.stdin.on("error", exitClean);
  process.stdout.on("error", exitClean);
  process.stdout.write("READY\n");
  process.stdin.setEncoding("utf8");
  let buf = "";
  const handleLine = (rawLine) => {
    const line = rawLine.replace(/\r$/, "");
    if (!line) return;
    if (line === "L") {
      try {
        if (scheduled) writeRenewedFromLocal();
        process.stdout.write("OK\n");
      } catch {
        process.stdout.write("ERR\n");
      }
      return;
    }
    if (line.startsWith("R ")) {
      try {
        const rawPayload = Buffer.from(line.slice(2), "base64").toString("utf8");
        const res = handleRenderPayload(rawPayload);
        if (res.ok) {
          process.stdout.write("OK " + Buffer.from(res.out, "utf8").toString("base64") + "\n");
        } else {
          process.stdout.write("ERR\n");
        }
      } catch {
        process.stdout.write("ERR\n");
      }
      return;
    }
    process.stdout.write("ERR\n");
  };
  process.stdin.on("data", (chunk) => {
    buf += chunk;
    for (;;) {
      const nl = buf.indexOf("\n");
      if (nl < 0) break;
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      handleLine(line);
    }
  });
  process.stdin.on("end", () => {
    if (buf.trim()) handleLine(buf);
    exitClean();
  });
}

export function runStatusBar() {
  let input;
  try {
    if (process.argv[2] === "--serve") {
      serve();
    } else if (process.argv[2] === "--refresh-local") {
      if (scheduled) writeRenewedFromLocal();
    } else if (process.argv[2] === "--refresh-expired") {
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

export {
  displayWidth,
  formatStatus,
  quotaPrefix,
  inspectTranscript,
  isNewerBucket,
  presentation,
  resolveContextPercent,
  acquireLock,
};

function isMainModule() {
  if (import.meta.main) return true;
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  const entry = path.resolve(process.argv[1]);
  if (entry === self) return true;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(self);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runStatusBar();
}
