import fs from "node:fs";
import { notification, deliver } from "./notice.mjs";

const preview = process.argv.includes("--preview");
let event = {};
let notice = null;

try {
  const raw = fs.readFileSync(0, "utf8").replace(/^\uFEFF/, "").trim();
  event = raw ? JSON.parse(raw) : {};
  if (
    preview ||
    (process.env.AGY_SUPPRESS_NOTIFICATIONS !== "1" &&
      process.env.KIMI_AUTO_SUPPRESS_NOTIFICATIONS !== "1")
  ) {
    notice = await notification(event);
    if (notice && !preview) deliver(notice);
  }
} catch (error) {
  if (preview) {
    console.error(error.name);
    process.exitCode = 1;
  }
}

// Antigravity PreToolUse 需要显式返回 allow 才继续执行工具策略。
const result = event?.hookEventName === "PreToolUse" ? { decision: "allow" } : {};
console.log(JSON.stringify(preview ? notice : result));
