import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const uninstall = argv.includes("--uninstall");
const defaultSound = argv.includes("--default-sound");
const noRegister = argv.includes("--no-register");
const option = (flag) => {
  const idx = argv.indexOf(flag);
  if (idx < 0) return "";
  const val = argv[idx + 1];
  if (!val || val.startsWith("--")) throw new Error("缺少参数：" + flag);
  return val;
};

const dataDir = path.resolve(
  option("--data-dir") ||
    process.env.PLUGIN_DATA ||
    path.join(os.homedir(), ".gemini", "antigravity-cli", "plugin_data", "desktop-notify"),
);
const DEFAULT_LOCAL_SOUND = "/Applications/ChatGPT.app/Contents/Resources/codex-notification.wav";
const SOUND_EXTS = new Set([".wav", ".caf", ".aiff"]);

function resolveSoundFile() {
  if (defaultSound) return null;
  const explicit = option("--sound") || process.env.DESKTOP_NOTIFY_SOUND || "";
  if (explicit) {
    const resolved = path.resolve(explicit);
    const ext = path.extname(resolved).toLowerCase();
    if (!SOUND_EXTS.has(ext)) {
      throw new Error("不支持的提示音格式（仅支持 .wav / .caf / .aiff）：" + resolved);
    }
    if (!fs.existsSync(resolved)) throw new Error("找不到提示音文件：" + resolved);
    return { file: resolved, ext };
  }
  if (fs.existsSync(DEFAULT_LOCAL_SOUND)) {
    return { file: DEFAULT_LOCAL_SOUND, ext: ".wav" };
  }
  return null;
}

function winPowerShell() {
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  const full = path.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return fs.existsSync(full) ? full : "powershell.exe";
}

function winPsEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "psmodulepath") delete env[key];
  }
  return env;
}

const run = (bin, args, extraEnv) =>
  execFileSync(bin, args, {
    stdio: "inherit",
    windowsHide: true,
    ...(extraEnv ? { env: extraEnv } : {}),
  });

if (uninstall) {
  fs.rmSync(path.join(dataDir, "Antigravity CLI.app"), { recursive: true, force: true });
  fs.rmSync(path.join(dataDir, "antigravity.png"), { force: true });
  if (process.platform === "win32" && !noRegister) {
    run(
      winPowerShell(),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Remove-Item -LiteralPath 'HKCU:\\Software\\Classes\\AppUserModelId\\AntigravityCLI.DesktopNotify' -ErrorAction SilentlyContinue; exit 0",
      ],
      winPsEnv(),
    );
  }
  try {
    if (fs.existsSync(dataDir) && fs.readdirSync(dataDir).length === 0) {
      fs.rmdirSync(dataDir);
    }
  } catch {}
  console.log("已卸载 Antigravity 桌面通知助手。");
  process.exit(0);
}

if (process.platform === "darwin") {
  const sound = resolveSoundFile();
  fs.mkdirSync(dataDir, { recursive: true });
  const stage = fs.mkdtempSync(path.join(dataDir, ".setup-"));
  const stagedApp = path.join(stage, "Antigravity CLI.app");
  const contents = path.join(stagedApp, "Contents");
  const targetApp = path.join(dataDir, "Antigravity CLI.app");
  try {
    fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
    fs.mkdirSync(path.join(contents, "Resources"), { recursive: true });
    fs.copyFileSync(path.join(pluginRoot, "macos", "Info.plist"), path.join(contents, "Info.plist"));
    if (sound) {
      fs.copyFileSync(sound.file, path.join(contents, "Resources", "Notify" + sound.ext));
    }
    const iconset = path.join(stage, "Antigravity.iconset");
    fs.mkdirSync(iconset);
    const png = path.join(pluginRoot, "assets", "antigravity.png");
    for (const size of [16, 32, 128, 256]) {
      run("sips", [
        "-z",
        String(size),
        String(size),
        png,
        "--out",
        path.join(iconset, `icon_${size}x${size}.png`),
      ]);
    }
    run("iconutil", [
      "-c",
      "icns",
      iconset,
      "-o",
      path.join(contents, "Resources", "Antigravity.icns"),
    ]);
    run("clang", [
      "-fobjc-arc",
      "-fblocks",
      "-mmacosx-version-min=13.0",
      "-framework",
      "Foundation",
      "-framework",
      "CoreServices",
      "-framework",
      "UserNotifications",
      path.join(pluginRoot, "macos", "Notice.m"),
      "-o",
      path.join(contents, "MacOS", "Notify"),
    ]);
    run("codesign", ["--force", "--sign", "-", "--timestamp=none", stagedApp]);
    fs.rmSync(targetApp, { recursive: true, force: true });
    fs.renameSync(stagedApp, targetApp);
    if (!noRegister) {
      run(
        "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
        ["-f", targetApp],
      );
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  console.log(
    "Antigravity macOS 通知助手已就绪：" +
      targetApp +
      (sound ? "（提示音：" + sound.file + "）" : "（系统默认提示音）"),
  );
} else if (process.platform === "win32") {
  fs.mkdirSync(dataDir, { recursive: true });
  const icon = path.join(dataDir, "antigravity.png");
  fs.copyFileSync(path.join(pluginRoot, "assets", "antigravity.png"), icon);
  if (!noRegister) {
    run(
      winPowerShell(),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.join(pluginRoot, "windows", "notify.ps1"),
        "-Register",
        "-Icon",
        icon,
      ],
      winPsEnv(),
    );
  }
  console.log("Antigravity Windows 通知已注册：" + icon);
} else {
  throw new Error("desktop-notify 仅支持 macOS 与 Windows。");
}
