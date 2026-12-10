import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const version = process.argv[2];
if (!/^v\d+\.\d+\.\d+$/.test(version || "")) throw Error("Usage: bun scripts/package.mjs v1.2.3");
const win = process.platform === "win32";
if (!win && process.platform !== "darwin") throw Error("Build on macOS or Windows.");
const dist = path.resolve("dist"), pkg = fs.mkdtempSync(path.join(fs.mkdirSync("build", { recursive: true }) || "build", "pkg-"));
fs.mkdirSync(dist, { recursive: true });
const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });
const arch = process.arch, executable = win ? "agy-render.exe" : "agy-render";
const target = "bun-" + (win ? "windows" : "darwin") + "-" + (arch === "x64" ? "x64-baseline" : arch);
try {
  run(process.execPath, ["build", "--compile", "--target=" + target, "--outfile", path.join(pkg, executable), "entry.mjs"]);
  if (win) {
    fs.copyFileSync("windows/notify.ps1", path.join(pkg, "notify.ps1"));
    fs.copyFileSync("assets/antigravity.png", path.join(pkg, "antigravity.png"));
    const csc = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    run(csc, ["/nologo", "/codepage:65001", "/optimize+", "/reference:System.Management.dll", "/out:" + path.join(pkg, "StatusHost.exe"), path.resolve("windows", "StatusHost.cs")]);
  } else {
    const app = path.join(pkg, "Antigravity CLI.app"), contents = path.join(app, "Contents");
    fs.mkdirSync(path.join(contents, "MacOS"), {recursive:true});
    fs.mkdirSync(path.join(contents, "Resources"), {recursive:true});
    fs.copyFileSync("macos/Notify.plist", path.join(contents,"Info.plist"));
    const iconset = path.join(pkg, "Antigravity.iconset");
    fs.mkdirSync(iconset);
    for (const size of [16,32,128,256]) {
      run("sips", ["-z", String(size), String(size), "assets/antigravity.png", "--out", path.join(iconset, "icon_" + size + "x" + size + ".png")]);
    }
    run("iconutil", ["-c","icns",iconset,"-o",path.join(contents,"Resources","Antigravity.icns")]);
    fs.rmSync(iconset,{recursive:true});
    run("clang", ["-fobjc-arc","-fblocks","-mmacosx-version-min=13.0","-framework","Foundation","-framework","UserNotifications","macos/Notice.m","-o",path.join(contents,"MacOS","Notify")]);
    run("codesign", ["--force","--sign","-","--timestamp=none",app]);
    run("/bin/bash", ["scripts/build-macos.sh", path.join(pkg, "copy-notice")]);
    for (const name of ["agy-terminal", "footer.tmux.conf"]) fs.copyFileSync(path.join("macos", name), path.join(pkg, name));
  }
  fs.writeFileSync(path.join(pkg, "VERSION"), version + "\n");
  fs.copyFileSync("LICENSE", path.join(pkg, "LICENSE"));
  const notices = [fs.readFileSync("licenses/bun.md", "utf8")];
  if (!win) notices.push("libvterm\n" + fs.readFileSync("licenses/libvterm.txt", "utf8"));
  fs.writeFileSync(path.join(pkg, "THIRD-PARTY.txt"), notices.join("\n\n"));
  const archive = "agy-footer-" + (win ? "windows-x64.zip" : "macos-" + arch + ".tar.gz");
  const asset = path.join(dist, archive);
  run(win ? "tar.exe" : "tar", [...(win ? ["-a", "-cf"] : ["-czf"]), asset, "-C", pkg, ...fs.readdirSync(pkg)]);
  const digest = createHash("sha256").update(fs.readFileSync(asset)).digest("hex");
  fs.writeFileSync(asset + ".sha256", digest + "  " + archive + "\n");
  const script = win ? "install.ps1" : "install.sh";
  fs.writeFileSync(path.join(dist, script), fs.readFileSync(script, "utf8").replaceAll("@TAG@", version), { mode: 0o755 });
} finally { fs.rmSync(pkg, { recursive: true, force: true }); }
