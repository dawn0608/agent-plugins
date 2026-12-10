import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { install, selectCheckout } from "./install-config.mjs";
import { runFooter } from "./statusline.mjs";
import { notification, deliver } from "./notifications.mjs";

const dir = path.dirname(process.execPath);
const root = path.join(os.homedir(), ".gemini", "antigravity-cli", "footer-status");
const action = process.argv[2];
function checkout() {
  try { return JSON.parse(fs.readFileSync(path.join(root, "checkout.json"), "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
async function source(folder, file) {
  return import(pathToFileURL(path.join(folder, file)).href);
}

if (action === "--install" || action === "--link" || action === "--unlink") {
  try {
    if (action === "--install") install(process.argv[3]);
    else selectCheckout(root, action === "--link" ? process.argv[3] || "." : null);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
} else if (action === "--notify" || action === "--preview-notice") {
  let event = {};
  let notice = null;
  try {
    event = JSON.parse(fs.readFileSync(0, "utf8").trim());
    if (process.env.AGY_SUPPRESS_NOTIFICATIONS !== "1" && process.env.KIMI_AUTO_SUPPRESS_NOTIFICATIONS !== "1") {
      const repo = checkout();
      const api = repo ? await source(repo, "notifications.mjs") : { notification, deliver };
      notice = await api.notification(event, dir, repo);
      if (notice && action === "--notify") api.deliver(notice, dir, repo);
    }
  } catch (error) {
    if (action === "--preview-notice") { console.error(error.name); process.exitCode = 1; }
  }
  // agy requires an explicit pass-through decision before its usual tool policy.
  const result = event?.hookEventName === "PreToolUse" ? {decision:"allow"} : {};
  console.log(JSON.stringify(action === "--notify" ? result : notice));
} else {
  const repo = checkout();
  const render = repo ? (await source(repo, "statusline.mjs")).runFooter : runFooter;
  render();
}
