import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultDataDir, deliver, notice } from "./notice.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const preview = process.argv.includes("--preview");

try {
  const raw = fs.readFileSync(0, "utf8").replace(/^\uFEFF/, "").trim();
  const result = await notice(raw ? JSON.parse(raw) : null);
  if (preview) {
    console.log(JSON.stringify(result));
  } else if (result) {
    const dataDir = defaultDataDir();
    const sent = deliver(result, dataDir);
    if (!sent.ok) {
      if (sent.reason === "uninitialized") {
        console.error(
          `Claude Code 通知助手未初始化，请运行：node "${path.join(pluginRoot, "scripts", "setup.mjs")}" --data-dir "${dataDir}"`,
        );
      } else if (sent.reason === "failed") {
        console.error(
          `Claude Code 通知未送达，请检查系统通知权限${sent.error ? `（${sent.error}）` : ""}。`,
        );
      }
    }
  }
} catch (err) {
  console.error("无法处理 Claude Code 通知：" + err.name);
  if (preview) process.exitCode = 1;
}
