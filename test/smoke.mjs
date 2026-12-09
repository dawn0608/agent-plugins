import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const win = process.platform === "win32", dist = path.resolve(process.argv[2] || "dist");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy footer test-"));
const base = path.join(home, ".gemini", "antigravity-cli"), settings = path.join(base, "settings.json");
const env = { ...process.env, HOME: home, USERPROFILE: home, SHELL: "/bin/zsh", ZDOTDIR: home };
// A child Windows PowerShell session must discover its own modules, even when
// the runner's parent shell is PowerShell 7.
if (win) for (const key of Object.keys(env)) if (key.toLowerCase() === "psmodulepath") delete env[key];
function run(exe, args, input, extra = {}) {
  const r = spawnSync(exe, args, { encoding: "utf8", input, env: { ...env, ...extra }, timeout: 90000 });
  assert.equal(r.status, 0, [r.error, r.stderr, r.stdout].filter(Boolean).join("\n"));
  return r.stdout;
}
const install = () => win
  ? run("powershell.exe", ["-NoProfile", "-File", path.join(dist, "install.ps1"), "-Offline", dist])
  : run("/bin/bash", [path.join(dist, "install.sh"), "--offline", dist]);
try {
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ example: ["preserve"], statusLine: { padding: 0, enabled: false } }));
  install();
  const original = fs.readFileSync(settings, "utf8"), cfg = JSON.parse(original);
  assert.deepEqual(cfg.example, ["preserve"]);
  assert.equal(cfg.statusLine.padding, 0);
  assert.equal(cfg.statusLine.enabled, true);
  const status = cfg.statusLine.command.slice(1, -1);
  const exe = win ? path.join(path.dirname(status), "agy-render.exe") : status;
  const sample = { model: { display_name: "Gemini (High)" }, terminal_width: 100, context_window: { context_window_size: 100, used_percentage: 72 },
    quota: { "gemini-5h": { remaining_fraction: 0.81 }, "gemini-weekly": { remaining_fraction: 0.92 } } };
  const expected = /5h 81%.*7d 92%.*▬+ 72%/;
  assert.match(run(exe, [], JSON.stringify(sample)).replace(/\x1b\[[0-9;]*m/g, ""), expected, "standalone renderer");
  const render = obj => run(status, [], JSON.stringify(obj)).replace(/\x1b\[[0-9;]*m/g, "");
  assert.match(render(sample), expected, "native status callback");
  assert.doesNotMatch(render({ ...sample, context_window: { context_window_size: 1048576, current_usage: null, used_percentage: 0 } }), /▬/);
  const cache = path.join(home, "footer");
  const overlayEnv = win ? { AGY_WINDOWS_FOOTER_FILE: cache } : { AGY_FOOTER_PTY: "1", AGY_FOOTER_REFRESH: "1", AGY_FOOTER_FILE: cache };
  sample.quota["gemini-5h"].reset_time = "2020-01-01T00:00:00Z";
  run(exe, [], JSON.stringify(sample), overlayEnv);
  assert.ok(fs.readFileSync(cache, "utf8").includes("…"));
  const stub = path.join(home, "usage.mjs");
  fs.writeFileSync(stub, 'if (process.argv.slice(2).join(" ") !== "usage --json") process.exit(3);console.log(JSON.stringify({command:{data:{groups:[{buckets:[{id:"gemini-5h",remaining_fraction:.99}]}]}}}));');
  run(exe, ["--refresh-expired", process.execPath, stub], "", overlayEnv);
  assert.match(fs.readFileSync(cache + ".renewed", "utf8").replace(/\x1b\[[0-9;]*m/g, ""), /5h 99%.*7d 92%.*72%/);
  install();
  assert.equal(fs.readFileSync(settings, "utf8"), original);
  if (win) {
    const fixture = path.join(home, "agy.exe");
    const csc = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    run(csc, ["/nologo", "/codepage:65001", "/out:" + fixture, path.resolve("test", "WindowsSession.cs")]);
    run(fixture, [status]);
  } else {
    assert.equal(fs.readFileSync(path.join(home, ".zshrc"), "utf8").match(/# agy-footer/g)?.length, 1);
    assert.ok(fs.statSync(path.join(path.dirname(status), "agy-terminal")).mode & 0o111);
    fs.writeFileSync(path.join(home, "agy"), '#!/bin/sh\nprintf "%s" "$1"\n', { mode: 0o755 });
    assert.equal(run("/bin/zsh", ["-ic", "agy --version"], "", { PATH: home + ":" + env.PATH }), "--version");
  }
  console.log("PASS: release installer, preserve settings, native callback, fresh session, quota rollover, repeat install");
} finally { fs.rmSync(home, { recursive: true, force: true }); }
