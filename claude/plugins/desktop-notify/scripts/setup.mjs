import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const uninstall = argv.includes("--uninstall");
const dataArgIdx = argv.indexOf("--data-dir");
const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
const dataDir = path.resolve(
  dataArgIdx >= 0 && argv[dataArgIdx + 1]
    ? argv[dataArgIdx + 1]
    : process.env.CLAUDE_PLUGIN_DATA ||
        path.join(claudeDir, "plugins", "data", "desktop-notify-dawn-plugins"),
);

const run = (bin, args) => execFileSync(bin, args, { stdio: "inherit", windowsHide: true });

if (uninstall) {
  fs.rmSync(path.join(dataDir, "Claude Code.app"), { recursive: true, force: true });
  fs.rmSync(path.join(dataDir, "Claude.png"), { force: true });
  if (process.platform === "win32") {
    run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Remove-Item -LiteralPath 'HKCU:\\Software\\Classes\\AppUserModelId\\ClaudeCode.DesktopNotify' -ErrorAction SilentlyContinue; exit 0",
    ]);
  }
  try {
    if (fs.existsSync(dataDir) && fs.readdirSync(dataDir).length === 0) {
      fs.rmdirSync(dataDir);
    }
  } catch {}
  console.log("已卸载 Claude Code 桌面通知助手。");
  process.exit(0);
}

if (process.platform === "darwin") {
  fs.mkdirSync(dataDir, { recursive: true });
  const stage = fs.mkdtempSync(path.join(dataDir, ".setup-"));
  const stagedApp = path.join(stage, "Claude Code.app");
  const contents = path.join(stagedApp, "Contents");
  const targetApp = path.join(dataDir, "Claude Code.app");
  try {
    fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
    fs.mkdirSync(path.join(contents, "Resources"), { recursive: true });
    fs.copyFileSync(path.join(pluginRoot, "macos", "Info.plist"), path.join(contents, "Info.plist"));
    fs.copyFileSync(
      path.join(pluginRoot, "assets", "Claude.icns"),
      path.join(contents, "Resources", "Claude.icns"),
    );
    run("clang", [
      "-fobjc-arc",
      "-fblocks",
      "-mmacosx-version-min=13.0",
      "-framework",
      "Foundation",
      "-framework",
      "UserNotifications",
      path.join(pluginRoot, "macos", "Notice.m"),
      "-o",
      path.join(contents, "MacOS", "Notify"),
    ]);
    run("codesign", ["--force", "--sign", "-", "--timestamp=none", stagedApp]);
    fs.rmSync(targetApp, { recursive: true, force: true });
    fs.renameSync(stagedApp, targetApp);
    run(
      "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
      ["-f", targetApp],
    );
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  console.log("Claude Code macOS 通知助手已就绪：" + targetApp);
} else if (process.platform === "win32") {
  fs.mkdirSync(dataDir, { recursive: true });
  const icon = path.join(dataDir, "Claude.png");
  fs.copyFileSync(path.join(pluginRoot, "assets", "Claude.png"), icon);
  run("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "RemoteSigned",
    "-File",
    path.join(pluginRoot, "windows", "notify.ps1"),
    "-Register",
    "-Icon",
    icon,
  ]);
  console.log("Claude Code Windows 通知已注册：" + icon);
} else {
  throw new Error("desktop-notify 仅支持 macOS 与 Windows。");
}
