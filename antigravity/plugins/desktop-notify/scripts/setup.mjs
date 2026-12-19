import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_NAME = "Antigravity CLI.app";
const ICON_PNG = "antigravity.png";
const DEFAULT_LOCAL_SOUND = "/Applications/ChatGPT.app/Contents/Resources/codex-notification.wav";
const SOUND_EXTS = new Set([".wav", ".caf", ".aiff"]);
const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const USAGE =
  "用法：node scripts/setup.mjs [--data-dir <目录>] [--sound <音频路径>] [--default-sound] [--no-register] [--uninstall]";

function parseArgs(argv) {
  const opts = {
    uninstall: false,
    defaultSound: false,
    noRegister: false,
    dataDir: "",
    sound: "",
  };
  const fail = (msg) => {
    console.error(msg);
    console.error(USAGE);
    process.exit(2);
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    }
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const inlineVal = eq >= 0 ? arg.slice(eq + 1) : null;
    if (flag === "--uninstall" || flag === "--default-sound" || flag === "--no-register") {
      if (inlineVal !== null) fail("参数不接受值：" + flag);
      if (flag === "--uninstall") opts.uninstall = true;
      else if (flag === "--default-sound") opts.defaultSound = true;
      else opts.noRegister = true;
    } else if (flag === "--data-dir" || flag === "--sound") {
      let val;
      if (inlineVal !== null) {
        val = inlineVal;
      } else {
        val = argv[++i];
        if (!val || val.startsWith("--")) fail("缺少参数：" + flag);
      }
      if (!val) fail("缺少参数：" + flag);
      if (flag === "--data-dir") opts.dataDir = val;
      else opts.sound = val;
    } else {
      fail("未知参数：" + arg);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const dataDir = path.resolve(
  opts.dataDir ||
    process.env.PLUGIN_DATA ||
    path.join(os.homedir(), ".gemini", "antigravity-cli", "plugin_data", "desktop-notify"),
);

function resolveSoundFile() {
  if (opts.defaultSound) return null;
  const explicit = opts.sound || process.env.DESKTOP_NOTIFY_SOUND || "";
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

if (opts.uninstall) {
  const targetApp = path.join(dataDir, APP_NAME);
  if (process.platform === "darwin" && !opts.noRegister && fs.existsSync(targetApp)) {
    try {
      run(LSREGISTER, ["-u", targetApp]);
    } catch {}
  }
  fs.rmSync(targetApp, { recursive: true, force: true });
  fs.rmSync(path.join(dataDir, ICON_PNG), { force: true });
  if (process.platform === "win32" && !opts.noRegister) {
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
  const stagedApp = path.join(stage, APP_NAME);
  const contents = path.join(stagedApp, "Contents");
  const targetApp = path.join(dataDir, APP_NAME);
  try {
    fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
    fs.mkdirSync(path.join(contents, "Resources"), { recursive: true });
    fs.copyFileSync(path.join(pluginRoot, "macos", "Info.plist"), path.join(contents, "Info.plist"));
    if (sound) {
      fs.copyFileSync(sound.file, path.join(contents, "Resources", "Notify" + sound.ext));
    }
    const iconset = path.join(stage, "Antigravity.iconset");
    fs.mkdirSync(iconset);
    const png = path.join(pluginRoot, "assets", ICON_PNG);
    const iconSpecs = [
      ["icon_16x16.png", 16],
      ["icon_16x16@2x.png", 32],
      ["icon_32x32.png", 32],
      ["icon_32x32@2x.png", 64],
      ["icon_128x128.png", 128],
      ["icon_128x128@2x.png", 256],
      ["icon_256x256.png", 256],
      ["icon_256x256@2x.png", 512],
      ["icon_512x512.png", 512],
      ["icon_512x512@2x.png", 1024],
    ];
    const generated = new Map();
    for (const [name, size] of iconSpecs) {
      const outPath = path.join(iconset, name);
      if (generated.has(size)) {
        fs.copyFileSync(generated.get(size), outPath);
      } else {
        run("sips", ["-z", String(size), String(size), png, "--out", outPath]);
        generated.set(size, outPath);
      }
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
    const backupApp = path.join(stage, APP_NAME + ".bak");
    let backedUp = false;
    if (fs.existsSync(targetApp)) {
      fs.renameSync(targetApp, backupApp);
      backedUp = true;
    }
    try {
      fs.renameSync(stagedApp, targetApp);
    } catch (err) {
      if (backedUp) {
        try {
          fs.renameSync(backupApp, targetApp);
        } catch {}
      }
      throw err;
    }
    if (!opts.noRegister) {
      run(LSREGISTER, ["-f", targetApp]);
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
  if (opts.sound || opts.defaultSound) {
    console.warn(
      "提示：Windows 原生 Toast 通知暂不支持自定义提示音，已忽略 --sound / --default-sound 参数。",
    );
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const icon = path.join(dataDir, ICON_PNG);
  fs.copyFileSync(path.join(pluginRoot, "assets", ICON_PNG), icon);
  if (!opts.noRegister) {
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
