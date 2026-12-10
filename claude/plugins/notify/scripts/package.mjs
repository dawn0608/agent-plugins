import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const version = process.argv[2];
if (!/^v\d+\.\d+\.\d+$/.test(version))
  throw Error("Usage: bun scripts/package.mjs v0.1.0");
const win = process.platform === "win32";
if (!win && process.platform !== "darwin") throw Error("需要 macOS 或 Windows");
const run = (bin, args) => execFileSync(bin, args, { stdio: "inherit" });
const dist = path.resolve("dist");
fs.mkdirSync(dist, { recursive: true });
const pkg = fs.mkdtempSync(path.join(dist, ".pkg-"));
const copy = (from, to) => fs.copyFileSync(from, path.join(pkg, to));
try {
  const name = win ? "claude-notify.exe" : "claude-notify";
  run(process.execPath, [
    "build",
    "--compile",
    "--target=bun-" +
      (win ? "windows" : "darwin") +
      "-" +
      (process.arch === "x64" ? "x64-baseline" : process.arch),
    "src/entry.mjs",
    "--outfile",
    path.join(pkg, name),
  ]);
  if (win) {
    copy("windows/notify.ps1", "notify.ps1");
    copy("assets/Claude.png", "Claude.png");
  } else {
    const contents = "Claude Code.app/Contents/";
    for (const sub of ["MacOS", "Resources"])
      fs.mkdirSync(path.join(pkg, contents, sub), { recursive: true });
    copy("macos/Info.plist", contents + "Info.plist");
    copy("assets/Claude.icns", contents + "Resources/Claude.icns");
    run("clang", [
      "-fobjc-arc",
      "-fblocks",
      "-mmacosx-version-min=13.0",
      "-framework",
      "Foundation",
      "-framework",
      "UserNotifications",
      "macos/Notice.m",
      "-o",
      path.join(pkg, contents, "MacOS/Notify"),
    ]);
    run("codesign", [
      "--force",
      "--sign",
      "-",
      "--timestamp=none",
      path.join(pkg, "Claude Code.app"),
    ]);
  }
  fs.writeFileSync(path.join(pkg, "VERSION"), version + "\n");
  copy("LICENSE", "LICENSE");
  copy("licenses/bun.md", "THIRD-PARTY.txt");
  const asset =
    "claude-notify-" +
    (win ? "windows-x64.zip" : "macos-" + process.arch + ".tar.gz");
  run(win ? "tar.exe" : "tar", [
    ...(win ? ["-a", "-cf"] : ["-czf"]),
    path.join(dist, asset),
    "-C",
    pkg,
    ...fs.readdirSync(pkg),
  ]);
  fs.writeFileSync(
    path.join(dist, asset + ".sha256"),
    createHash("sha256")
      .update(fs.readFileSync(path.join(dist, asset)))
      .digest("hex") +
      "  " +
      asset +
      "\n",
  );
} finally {
  fs.rmSync(pkg, { recursive: true, force: true });
}
