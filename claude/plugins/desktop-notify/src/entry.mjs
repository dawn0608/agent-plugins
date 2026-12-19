import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { notice } from "./notice.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
const dataDir =
  process.env.CLAUDE_PLUGIN_DATA ||
  path.join(claudeDir, "plugins", "data", "desktop-notify-dawn-plugins");
const preview = process.argv.includes("--preview");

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

function setupHint() {
  return `Claude Code 通知助手未初始化，请运行：node "${path.join(pluginRoot, "scripts", "setup.mjs")}" --data-dir "${dataDir}"`;
}

try {
  const raw = fs.readFileSync(0, "utf8").replace(/^\uFEFF/, "").trim();
  const result = await notice(raw ? JSON.parse(raw) : null);
  if (preview) {
    console.log(JSON.stringify(result));
  } else if (result) {
    if (process.platform === "win32") {
      const icon = path.join(dataDir, "Claude.png");
      if (!fs.existsSync(icon)) {
        console.error(setupHint());
        process.exit(0);
      }
      const child = spawn(
        winPowerShell(),
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          path.join(pluginRoot, "windows", "notify.ps1"),
          "-Icon",
          icon,
        ],
        {
          detached: true,
          env: winPsEnv(),
          windowsHide: true,
          stdio: ["pipe", "ignore", "ignore"],
        },
      );
      child.on("error", () => {});
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(result));
      child.unref();
    } else if (process.platform === "darwin") {
      const exe = path.join(dataDir, "Claude Code.app", "Contents", "MacOS", "Notify");
      if (!fs.existsSync(exe)) {
        console.error(setupHint());
        process.exit(0);
      }
      // 脱离钩子进程异步投递，避免首次授权弹窗在超时中被强杀导致系统自动拒绝。
      const child = spawn(exe, [], {
        detached: true,
        stdio: ["pipe", "ignore", "ignore"],
      });
      child.on("error", () => {});
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(result));
      child.unref();
    }
  }
} catch (err) {
  console.error("无法处理 Claude Code 通知：" + err.name);
  if (preview) process.exitCode = 1;
}
