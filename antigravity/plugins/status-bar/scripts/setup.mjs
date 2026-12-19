import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const win = process.platform === "win32";
const uninstall = process.argv.includes("--uninstall");
const home = os.homedir();
const base = path.join(home, ".gemini", "antigravity-cli");
const root = path.join(base, "status-bar");
const settingsFile = path.join(base, "settings.json");

const shellQuote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const winSafePath = /^[A-Za-z0-9._:\\/-]+$/;
const winDirectPath = /^[^&|<>^()@"%!;,=\t\r\n]+$/;
const winEscapeDir = (s) => s.replace(/([&|<>^()])/g, "^$1");

// Windows 下避免双引号：agy 使用 Go exec.Command("cmd", "/c", command) 会把 `"` 转义为 `\"`。
// 当路径不含 cmd 元字符且无附加参数时，直接传递可执行路径即可由 Go 外层引号触发 cmd /c 直接执行，不改变 CWD。
function winCommand(exe, args = "") {
  const suffix = args ? " " + args : "";
  if (winSafePath.test(exe)) return exe + suffix;
  if (!args && winDirectPath.test(exe)) return exe;
  return `cd /d ${winEscapeDir(path.dirname(exe))} && ${path.basename(exe)}${suffix}`;
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

function replaceFile(file, original, content, mode) {
  if (original === content) return;
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = target + "." + randomUUID();
  try {
    const fileMode =
      mode ?? (original === null ? 0o600 : fs.statSync(target).mode & 0o777);
    fs.writeFileSync(tmp, content, { flag: "wx", mode: fileMode });
    if (readText(target) !== original) {
      throw new Error("安装期间文件已变化，请重试：" + file);
    }
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function installTextFile(src, dest, mode = 0o644) {
  const content = fs.readFileSync(src, "utf8");
  replaceFile(dest, readText(dest), content, mode);
  if (!win && mode !== undefined) fs.chmodSync(dest, mode);
}

function shellTargets() {
  if (win) return { kind: "none", files: [] };
  const shell = path.basename(process.env.SHELL || "/bin/zsh");
  if (shell === "fish") {
    const confDir = path.join(
      process.env.XDG_CONFIG_HOME || path.join(home, ".config"),
      "fish",
      "conf.d",
    );
    return {
      kind: "fish",
      files: [path.join(confDir, "agy-status-bar.fish")],
      legacyFish: path.join(confDir, "agy-footer.fish"),
    };
  }
  if (shell === "bash") {
    const login =
      [".bash_profile", ".bash_login", ".profile"].find((name) =>
        fs.existsSync(path.join(home, name)),
      ) || ".bash_profile";
    return { kind: "posix", files: [path.join(home, login), path.join(home, ".bashrc")] };
  }
  if (shell === "zsh") {
    return { kind: "posix", files: [path.join(process.env.ZDOTDIR || home, ".zshrc")] };
  }
  return { kind: "other", files: [] };
}

function stripShellLines(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1] ?? "";
    const isComment = line === "# agy-status-bar" || line === "# agy-footer";
    const isSource = (l) =>
      l.startsWith("[ -r ") &&
      (l.includes("/status-bar/activate.sh") || l.includes("/footer-status/activate.sh"));
    if (isComment && isSource(next)) {
      if (out.length > 0 && out[out.length - 1] === "") out.pop();
      i++;
      continue;
    }
    if (isSource(line)) continue;
    out.push(line);
  }
  return out.join("\n");
}

function registerShell(launcher) {
  const target = shellTargets();
  if (target.kind === "fish") {
    if (target.legacyFish && fs.existsSync(target.legacyFish)) {
      const legacyText = readText(target.legacyFish) || "";
      if (legacyText.includes("footer-status/")) fs.rmSync(target.legacyFish, { force: true });
    }
    const escaped = launcher.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
    const file = target.files[0];
    replaceFile(file, readText(file), "function agy\n    '" + escaped + "' $argv\nend\n", 0o644);
    return;
  }
  if (target.kind !== "posix") {
    console.log("交互增强入口：" + launcher);
    return;
  }
  const activation = path.join(root, "activate.sh");
  replaceFile(
    activation,
    readText(activation),
    "agy() { " + shellQuote(launcher) + ' "$@"; }\n',
    0o644,
  );
  const line = "[ -r " + shellQuote(activation) + " ] && . " + shellQuote(activation);
  for (const file of target.files) {
    const original = readText(file);
    if (original && original.split(/\r?\n/).includes(line) && !original.includes("/footer-status/activate.sh")) {
      continue;
    }
    const cleaned = original ? stripShellLines(original) : "";
    const prefix = cleaned ? (cleaned.endsWith("\n") ? cleaned + "\n" : cleaned + "\n\n") : "";
    const updated = prefix + "# agy-status-bar\n" + line + "\n";
    replaceFile(file, original, updated, original === null ? 0o600 : undefined);
  }
}

function unregisterShell() {
  const target = shellTargets();
  if (target.kind === "fish") {
    for (const file of [target.files[0], target.legacyFish].filter(Boolean)) {
      if (fs.existsSync(file)) fs.rmSync(file, { force: true });
    }
    return;
  }
  if (target.kind !== "posix") return;
  for (const file of target.files) {
    const original = readText(file);
    if (!original) continue;
    const cleaned = stripShellLines(original);
    if (cleaned !== original) replaceFile(file, original, cleaned);
  }
}

function run(bin, args) {
  execFileSync(bin, args, { stdio: "inherit", windowsHide: true });
}

function doUninstall() {
  const original = readText(settingsFile);
  if (original !== null) {
    const settings = JSON.parse(original.replace(/^\uFEFF/, ""));
    const cmd = settings?.statusLine?.command;
    if (typeof cmd === "string") {
      const norm = win
        ? cmd.replace(/\^([&|<>^()])/g, "$1").replaceAll("\\", "/").toLowerCase()
        : cmd;
      const own = win ? root.replaceAll("\\", "/").toLowerCase() : root;
      const legacy = win
        ? path.join(base, "footer-status").replaceAll("\\", "/").toLowerCase()
        : path.join(base, "footer-status");
      if (norm.includes(own) || norm.includes(legacy)) {
        for (const key of ["command", "enabled", "type"]) delete settings.statusLine[key];
        if (!Object.keys(settings.statusLine).length) delete settings.statusLine;
        replaceFile(settingsFile, original, JSON.stringify(settings, null, 2) + "\n");
      }
    }
  }
  unregisterShell();
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (err) {
    if (win && ["EBUSY", "EPERM", "EACCES"].includes(err?.code)) {
      console.log("已移除配置；部分运行中文件待关闭现有 agy 会话后可手动删除：" + root);
      return;
    }
    throw err;
  }
  console.log("已卸载 Antigravity status-bar。");
}

function doInstall() {
  if (!win && process.platform !== "darwin") {
    throw new Error("status-bar 仅支持 macOS 与 Windows。");
  }
  const original = readText(settingsFile);
  const settings = original === null ? {} : JSON.parse(original.replace(/^\uFEFF/, ""));
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("settings.json 应为 JSON 对象。");
  }

  fs.mkdirSync(root, { recursive: true });
  installTextFile(
    path.join(pluginRoot, "src", "statusline.mjs"),
    path.join(root, "statusline.mjs"),
    0o644,
  );
  installTextFile(
    path.join(pluginRoot, "LICENSE"),
    path.join(root, "LICENSE"),
    0o644,
  );

  let command;
  if (win) {
    replaceFile(
      path.join(root, "node-path.txt"),
      readText(path.join(root, "node-path.txt")),
      process.execPath + "\n",
      0o644,
    );
    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    const csc = [
      path.join(sysRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
      path.join(sysRoot, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
    ].find((p) => fs.existsSync(p));
    if (!csc) throw new Error("未找到 .NET Framework 4.x csc.exe。");

    // 清理上次更新时因进程占用而移走的旧可执行文件。
    for (const name of fs.readdirSync(root)) {
      if (name.startsWith("StatusHost.exe.old.")) {
        try { fs.rmSync(path.join(root, name), { force: true }); } catch {}
      }
    }

    const stagedExe = path.join(root, "StatusHost." + randomUUID() + ".exe");
    const targetExe = path.join(root, "StatusHost.exe");
    try {
      run(csc, [
        "/nologo",
        "/codepage:65001",
        "/platform:anycpu",
        "/optimize+",
        "/reference:System.Management.dll",
        "/out:" + stagedExe,
        path.join(pluginRoot, "windows", "StatusHost.cs"),
      ]);
      // Windows 不允许覆盖正在运行的 .exe，但允许先将旧 .exe 改名再切入新版。
      if (fs.existsSync(targetExe)) {
        const retired = path.join(root, "StatusHost.exe.old." + randomUUID());
        try {
          fs.renameSync(targetExe, retired);
        } catch {
          fs.rmSync(targetExe, { force: true });
        }
        fs.renameSync(stagedExe, targetExe);
        try { fs.rmSync(retired, { force: true }); } catch {}
      } else {
        fs.renameSync(stagedExe, targetExe);
      }
    } finally {
      fs.rmSync(stagedExe, { force: true });
    }
    command = winCommand(targetExe);
  } else {
    const stagedCopyNotice = path.join(root, "copy-notice." + randomUUID());
    const targetCopyNotice = path.join(root, "copy-notice");
    try {
      run("/bin/bash", [
        path.join(pluginRoot, "scripts", "build-macos.sh"),
        stagedCopyNotice,
      ]);
      fs.chmodSync(stagedCopyNotice, 0o755);
      fs.renameSync(stagedCopyNotice, targetCopyNotice);
    } finally {
      fs.rmSync(stagedCopyNotice, { force: true });
    }
    const launcher = path.join(root, "agy-terminal");
    installTextFile(path.join(pluginRoot, "macos", "agy-terminal"), launcher, 0o755);
    installTextFile(
      path.join(pluginRoot, "macos", "tmux.conf"),
      path.join(root, "tmux.conf"),
      0o644,
    );
    installTextFile(
      path.join(pluginRoot, "licenses", "libvterm.txt"),
      path.join(root, "THIRD-PARTY.txt"),
      0o644,
    );

    const renderShim = path.join(root, "render");
    const statuslineTarget = path.join(root, "statusline.mjs");
    const renderBody =
      "#!/bin/sh\n" +
      "if [ -x " + shellQuote(process.execPath) + " ]; then\n" +
      "  exec " + shellQuote(process.execPath) + " " + shellQuote(statuslineTarget) + ' "$@"\n' +
      "else\n" +
      "  exec node " + shellQuote(statuslineTarget) + ' "$@"\n' +
      "fi\n";
    replaceFile(renderShim, readText(renderShim), renderBody, 0o755);
    fs.chmodSync(renderShim, 0o755);

    registerShell(launcher);
    command = shellQuote(renderShim);
  }

  const current = settings.statusLine;
  if (
    current?.command !== command ||
    current?.enabled !== true ||
    current?.type !== "command"
  ) {
    settings.statusLine = {
      ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}),
      type: "command",
      enabled: true,
      command,
    };
    replaceFile(settingsFile, original, JSON.stringify(settings, null, 2) + "\n");
  }

  console.log("Antigravity status-bar 已就绪：" + root + "（新开终端运行 agy 生效）");
}

if (uninstall) doUninstall();
else doInstall();
