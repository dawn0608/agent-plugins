import fs from "node:fs";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { mergeHooks } from "./hook-config.mjs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";

const shellQuote = s => "'" + s.replaceAll("'", "'\\''") + "'";
const winSafePath = /^[A-Za-z0-9._:\\/-]+$/;
const winEscapeDir = s => s.replace(/([&|<>^()])/g, "^$1");
// Avoid embedded double quotes on Windows: agy runs shell commands via Go's
// exec.Command("cmd", "/c", command), which escapes `"` as `\"` for cmd.exe.
function winCommand(exe, args = "") {
  const suffix = args ? " " + args : "";
  if (winSafePath.test(exe)) return exe + suffix;
  return `cd /d ${winEscapeDir(path.dirname(exe))} && ${path.basename(exe)}${suffix}`;
}

function read(file) {
  try { return fs.readFileSync(file, "utf8"); }
  catch (err) { if (err.code === "ENOENT") return null; throw err; }
}

// Follow user-managed dotfile symlinks. Replace complete files and retain their mode.
function replace(file, original, content) {
  if (original === content) return;
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = target + "." + randomUUID();
  try {
    fs.writeFileSync(tmp, content, { flag: "wx", mode: original === null ? 0o600 : fs.statSync(target).mode & 0o777 });
    if (read(target) !== original) throw Error("安装期间文件已变化，请重试：" + file);
    fs.renameSync(tmp, target);
  } finally { fs.rmSync(tmp, { force: true }); }
}

function registerShell(root, launcher, home) {
  const shell = path.basename(process.env.SHELL || "/bin/zsh");
  let files, line;
  if (shell === "fish") {
    const file = path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "fish/conf.d/agy-footer.fish");
    const escaped = launcher.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
    replace(file, read(file), "function agy\n    '" + escaped + "' $argv\nend\n");
    return;
  }
  if (shell === "bash") {
    const login = [".bash_profile", ".bash_login", ".profile"].find(name => fs.existsSync(path.join(home, name))) || ".bash_profile";
    files = [path.join(home, login), path.join(home, ".bashrc")];
  } else if (shell === "zsh") {
    files = [path.join(process.env.ZDOTDIR || home, ".zshrc")];
  } else {
    console.log("交互增强入口：" + launcher);
    return;
  }
  const activation = path.join(root, "activate.sh");
  replace(activation, read(activation), "agy() { " + shellQuote(launcher) + ' "$@"; }\n');
  line = "[ -r " + shellQuote(activation) + " ] && . " + shellQuote(activation);
  for (const file of files) {
    const previous = read(file) || "";
    if (previous.split(/\r?\n/).includes(line)) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, (previous && !previous.endsWith("\n") ? "\n" : "") + "\n# agy-footer\n" + line + "\n", { mode: 0o600 });
  }
}

function installFiles(src, dest, files) {
  // A running session can keep using its old executables during an update.
  const stage = fs.mkdtempSync(path.join(path.dirname(dest), ".install-"));
  try {
    if (!fs.existsSync(dest)) {
      for (const name of files) {
        fs.mkdirSync(path.dirname(path.join(stage, name)), {recursive:true});
        fs.copyFileSync(path.join(src, name), path.join(stage, name));
      }
      try { fs.renameSync(stage, dest); }
      catch (err) { if (!fs.existsSync(dest)) throw err; }
    }
    for (const name of files) {
      const hash = dir => createHash("sha256").update(fs.readFileSync(path.join(dir, name))).digest("hex");
      if (hash(src) !== hash(dest)) throw Error("安装文件与此版本不一致：" + path.join(dest, name));
    }
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

export function selectCheckout(root, folder) {
  const file = path.join(root, "checkout.json");
  if (folder === null) {
    fs.rmSync(file, {force:true});
    console.log("已切换到安装的稳定版。");
    return;
  }
  const dir = fs.realpathSync(folder);
  const prefix = execFileSync("git", ["-C", dir, "rev-parse", "--show-prefix"], {encoding:"utf8"}).trim();
  if ((prefix !== "" && prefix !== "antigravity/footer/") || !["notifications.mjs","statusline.mjs"].every(f => fs.statSync(path.join(dir, f)).isFile())) {
    throw Error("请指定状态栏源码目录 antigravity/footer。");
  }
  replace(file, read(file), JSON.stringify(dir) + "\n");
  console.log("已关联本机源码：" + dir);
}

export function install(src) {
  const win = process.platform === "win32";
  if (!win && process.platform !== "darwin") throw Error("支持 macOS 和 Windows。");
  const home = os.homedir();
  const base = path.join(home, ".gemini", "antigravity-cli");
  const root = path.join(base, "footer-status");
  const settingsFile = path.join(base, "settings.json");
  const original = read(settingsFile);
  const settings = original === null ? {} : JSON.parse(original.replace(/^\uFEFF/, ""));
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw Error("settings.json 应为 JSON 对象。");
  const version = fs.readFileSync(path.join(src, "VERSION"), "utf8").trim();
  if (!/^v\d+\.\d+\.\d+$/.test(version)) throw Error("安装包版本号无效。");
  const renderer = win ? "agy-render.exe" : "agy-render";
  const files = win ? [renderer, "StatusHost.exe", "notify.ps1", "antigravity.png"] :
    [renderer, "agy-terminal", "copy-notice", "footer.tmux.conf",
      ...["Info.plist", "MacOS/Notify", "Resources/Antigravity.icns", "_CodeSignature/CodeResources"].map(f => "Antigravity CLI.app/Contents/" + f)];
  const hooksFile = path.join(home, ".gemini", "config", "hooks.json");
  const previousHooks = read(hooksFile);
  const hooks = previousHooks === null ? {} : JSON.parse(previousHooks.replace(/^\uFEFF/, ""));
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) throw Error("hooks.json 应为 JSON 对象。");
  const releases = path.join(root, "releases");
  fs.mkdirSync(releases, { recursive: true });
  const dest = path.join(releases, version + "-" + process.platform + "-" + process.arch);
  installFiles(src, dest, [...files, "VERSION", "LICENSE", "THIRD-PARTY.txt"]);
  const host = path.join(dest, win ? "StatusHost.exe" : renderer);
  const command = win ? winCommand(host) : shellQuote(host);
  const core = path.join(dest, renderer);
  const hook = win ? winCommand(core, "--notify") : shellQuote(core) + " --notify";
  const before = JSON.stringify(hooks);
  mergeHooks(hooks, hook, home, win);
  if (win) {
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-File", path.join(dest,"notify.ps1"), "-Register", "-Icon", path.join(dest,"antigravity.png")], {stdio:"pipe",windowsHide:true});
  } else {
    execFileSync("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", ["-f", path.join(dest, "Antigravity CLI.app")], {stdio:"pipe"});
  }
  if (JSON.stringify(hooks) !== before) replace(hooksFile, previousHooks, JSON.stringify(hooks, null, 2) + "\n");
  const current = settings.statusLine;
  if (current?.command !== command || current?.enabled !== true || current?.type !== "command") {
    settings.statusLine = { ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}), type: "command", enabled: true, command };
    replace(settingsFile, original, JSON.stringify(settings, null, 2) + "\n");
  }
  if (!win) registerShell(root, path.join(dest, "agy-terminal"), home);
  const active = path.join(root, "active-renderer");
  replace(active, read(active), core + "\n");
  console.log("agy-footer " + version + " 已就绪。新开终端，运行 agy。");
}
