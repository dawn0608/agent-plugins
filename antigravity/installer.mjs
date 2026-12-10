import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

export const block = path.basename(
  path.dirname(fileURLToPath(import.meta.url)),
);
export const source = path.dirname(fileURLToPath(import.meta.url));
export const home = os.homedir(),
  win = process.platform === "win32";
export const argv = process.argv.slice(2);
export const has = (flag) => argv.includes(flag);
export function option(flag, fallback) {
  const i = argv.indexOf(flag);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  if (!v || v.startsWith("--")) throw Error("缺少参数 " + flag);
  return v;
}
export const offline = option("--offline", "");
export const dry = has("--dry-run"),
  remove = has("--uninstall"),
  doctor = has("doctor") || has("--report");
export const exists = fs.existsSync;
export const read = (f) => fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "");
export function json(file, fallback) {
  if (!exists(file)) return fallback;
  try { return JSON.parse(read(file)); }
  catch { throw Error("无法读取 JSON 文件 " + path.basename(file)); }
}
export function environmentReport() {
  if (!has("--report")) return {};
  const info = { platform: process.platform, osVersion: os.release() };
  if (win) {
    const ps = spawnSync("powershell.exe", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], {encoding:"utf8", windowsHide:true});
    info.powerShell = ps.stdout?.trim() || null;
  }
  info.network = {};
  for (const host of ["github.com", "registry.npmjs.org"]) {
    const check = spawnSync(win ? "curl.exe" : "curl", ["-fsSI", "--max-time", "5", "https://" + host + "/"], {stdio:"ignore", windowsHide:true});
    info.network[host] = check.status === 0;
  }
  return info;
}
export function atomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID();
  try {
    fs.writeFileSync(temp, content, {
      mode: exists(file) ? fs.statSync(file).mode & 0o777 : 0o600,
      flag: "wx",
    });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
export function run(bin, args, options = {}) {
  if (win && /\.(cmd|bat)$/i.test(bin)) {
    options = {
      ...options,
      env: {
        ...(options.env || process.env),
        DAWN_INSTALL_COMMAND: bin,
        DAWN_INSTALL_ARGS: JSON.stringify(args),
      },
    };
    bin = "powershell.exe";
    args = [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$a=@(ConvertFrom-Json $env:DAWN_INSTALL_ARGS); & $env:DAWN_INSTALL_COMMAND @a; exit $LASTEXITCODE",
    ];
  }
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
  if (r.status !== 0)
    throw Error(
      path.basename(bin) +
        " " +
        (args[0] || "") +
        " 失败：" +
        String(r.stderr || r.stdout || r.error?.message || r.status)
          .trim()
          .slice(-800),
    );
  return r.stdout || "";
}
export function locate(cmd) {
  if (path.isAbsolute(cmd)) return exists(cmd) ? cmd : null;
  return (
    process.env.PATH.split(path.delimiter)
      .flatMap((d) =>
        (win ? [".exe", ".cmd", ".bat", ""] : [""]).map((ext) =>
          path.join(d, cmd + ext),
        ),
      )
      .find((f) => {
        try {
          return (
            fs.statSync(f).isFile() && (win || !!(fs.statSync(f).mode & 0o111))
          );
        } catch {
          return false;
        }
      }) || null
  );
}
export function checksum(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
export function validate(file) {
  const digest = read(file + ".sha256")
    .trim()
    .split(/\s+/)[0];
  if (
    !/^[a-f0-9]{64}$/i.test(digest) ||
    digest.toLowerCase() !== checksum(file)
  )
    throw Error("SHA-256 不符 " + path.basename(file));
}
export function asset(name, tag, temp) {
  const out = path.join(temp, name);
  if (offline) {
    const dir = path.resolve(offline);
    for (const filename of [name, name + ".sha256"])
      fs.copyFileSync(path.join(dir, filename), path.join(temp, filename));
  } else {
    for (const filename of [name, name + ".sha256"])
      run(win ? "curl.exe" : "curl", [
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--retry",
        "3",
        "https://github.com/dawn0608/agent-plugins/releases/download/" +
          tag +
          "/" +
          filename,
        "-o",
        path.join(temp, filename),
      ]);
  }
  validate(out);
  return out;
}
export function unpack(name, tag, version, temp) {
  const file = asset(name, tag, temp),
    dest = path.join(temp, "payload");
  fs.mkdirSync(dest);
  run(win ? "tar.exe" : "tar", ["-xf", file, "-C", dest]);
  if (read(path.join(dest, "VERSION")).trim() !== "v" + version)
    throw Error("发布包版本不符");
  return dest;
}
export function protect(paths, fn) {
  const parent = path.join(os.tmpdir(), "agent-plugins-switch");
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const backup = fs.mkdtempSync(path.join(parent, block + "-"));
  const entries = [...new Set(paths)].map((file, i) => {
    const original = exists(file);
    if (original)
      fs.cpSync(file, path.join(backup, String(i)), {
        recursive: true,
        verbatimSymlinks: true,
        preserveTimestamps: true,
      });
    return { file, original };
  });
  const manifest = path.join(backup, "files.json");
  fs.writeFileSync(manifest, JSON.stringify(entries), { mode: 0o600 });
  const restore = path.join(backup, "rollback.cjs");
  const script = [
    "const fs=require('node:fs'),path=require('node:path')",
    "const entries=JSON.parse(fs.readFileSync(path.join(__dirname,'files.json'),'utf8'))",
    "for(const [i,{file,original}] of entries.entries()){",
    "  fs.rmSync(file,{recursive:true,force:true})",
    "  if(original){fs.mkdirSync(path.dirname(file),{recursive:true});fs.cpSync(path.join(__dirname,String(i)),file,{recursive:true,verbatimSymlinks:true,preserveTimestamps:true})}",
    "}",
  ].join("\n");
  fs.writeFileSync(restore, script, { mode: 0o600 });
  console.log('回滚命令  node "' + restore + '"');
  try {
    return fn();
  } catch (error) {
    run(process.execPath, [restore]);
    throw error;
  }
}
export function supported(tool) {
  if (!tool) {
    if (has("--report")) console.log(JSON.stringify({tool:block, installed:false, ...environmentReport()}));
    else console.log(block + "：未检测到宿主工具，跳过。");
    return false;
  }
  return true;
}
