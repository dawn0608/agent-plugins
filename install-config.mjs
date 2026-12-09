import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";

const shellQuote = s => "'" + s.replaceAll("'", "'\\''") + "'";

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
      for (const name of files) fs.copyFileSync(path.join(src, name), path.join(stage, name));
      try { fs.renameSync(stage, dest); }
      catch (err) { if (!fs.existsSync(dest)) throw err; }
    }
    for (const name of files) {
      const hash = dir => createHash("sha256").update(fs.readFileSync(path.join(dir, name))).digest("hex");
      if (hash(src) !== hash(dest)) throw Error("安装文件与此版本不一致：" + path.join(dest, name));
    }
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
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
  const files = win ? [renderer, "StatusHost.exe"] : [renderer, "agy-terminal", "copy-notice", "footer.tmux.conf"];
  const releases = path.join(root, "releases");
  fs.mkdirSync(releases, { recursive: true });
  const dest = path.join(releases, version + "-" + process.platform + "-" + process.arch);
  installFiles(src, dest, [...files, "VERSION", "LICENSE", "THIRD-PARTY.txt"]);
  const host = path.join(dest, win ? "StatusHost.exe" : renderer);
  const command = win ? '"' + host + '"' : shellQuote(host);
  const current = settings.statusLine;
  if (current?.command !== command || current?.enabled !== true || current?.type !== "command") {
    settings.statusLine = { ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}), type: "command", enabled: true, command };
    replace(settingsFile, original, JSON.stringify(settings, null, 2) + "\n");
  }
  if (!win) registerShell(root, path.join(dest, "agy-terminal"), home);
  console.log("agy-footer " + version + " 已就绪。新开终端，运行 agy。");
}
