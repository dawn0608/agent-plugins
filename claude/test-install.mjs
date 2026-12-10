import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const folder = path.dirname(fileURLToPath(import.meta.url));
const offline = path.resolve(process.argv[2]),
  win = process.platform === "win32";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "claude-install-"));
const temp = path.join(home, "temp");
fs.mkdirSync(temp);
const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  TMP: temp,
  TEMP: temp,
  TMPDIR: temp,
  ZDOTDIR: home,
  CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
};
if (win)
  for (const name of Object.keys(env))
    if (name.toLowerCase() === "psmodulepath") delete env[name];
const go = (bin, args, extra = {}) => {
  const r = spawnSync(bin, args, {
    env,
    encoding: "utf8",
    timeout: 180000,
    ...extra,
  });
  assert.equal(r.status, 0, String(r.error || "") + r.stdout + r.stderr);
  return r.stdout;
};
const install = (...args) =>
  win
    ? go("powershell.exe", [
        "-NoProfile",
        "-File",
        path.join(folder, "install.ps1"),
        "-Offline",
        offline,
        ...args.map(
          (s) =>
            ({ "--dry-run": "-DryRun", "--uninstall": "-Uninstall" })[s] || s,
        ),
      ])
    : go("bash", [
        path.join(folder, "install.sh"),
        "--offline",
        offline,
        ...args,
      ]);
try {
  install("--dry-run");
  install();
  install();
  const state = JSON.parse(install("doctor").trim());
  assert.equal(state.plugins.filter((p) => p.enabled).length, 3);
  assert.equal(state.legacyHooks, 0);
  const input = JSON.stringify({
    hook_event_name: "Stop",
    cwd: "example",
    last_assistant_message: "hello",
  });
  const bash = win
    ? path.join(
        path.dirname(go("where.exe", ["git.exe"]).trim().split(/\r?\n/)[0]),
        "../bin/bash.exe",
      )
    : "bash";
  const launcher = path.join(folder, "plugins/notify/hooks/notify.sh");
  assert.equal(
    JSON.parse(go(bash, [launcher, "--preview"], { input })).body,
    "hello",
  );
  install("--uninstall");
  const after = JSON.parse(install("doctor").trim());
  assert.equal(after.plugins.length, 0);
  console.log("PASS claude install, update, doctor, uninstall");
} finally {
  fs.rmSync(home, {
    recursive: true,
    force: true,
    maxRetries: 8,
    retryDelay: 250,
  });
}
