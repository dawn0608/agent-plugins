import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultDataDir, deliver, notification } from "./notice.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const preview = process.argv.includes("--preview");
let event = {};
let notice = null;

try {
  const raw = fs.readFileSync(0, "utf8").replace(/^\uFEFF/, "").trim();
  event = raw ? JSON.parse(raw) : {};
  if (preview || process.env.AGY_SUPPRESS_NOTIFICATIONS !== "1") {
    notice = await notification(event);
    if (notice && !preview) {
      const dataDir = defaultDataDir();
      const sent = deliver(notice, dataDir);
      if (!sent.ok) {
        if (sent.reason === "uninitialized") {
          console.error(
            `Antigravity 通知助手未初始化，请运行：node "${path.join(pluginRoot, "scripts", "setup.mjs")}" --data-dir "${dataDir}"`,
          );
        } else if (sent.reason === "failed") {
          console.error(
            `Antigravity 通知未送达，请检查系统通知权限${sent.error ? `（${sent.error}）` : ""}。`,
          );
        }
      }
    }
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
