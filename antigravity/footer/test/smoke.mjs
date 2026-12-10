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
function goEscapeArg(s) {
  if (!s.length) return '""';
  let hasSpace = false, needEscape = false;
  for (const ch of s) {
    if (ch === " " || ch === "\t") hasSpace = true;
    if (ch === '"' || ch === "\\") needEscape = true;
  }
  if (!hasSpace && !needEscape) return s;
  let out = hasSpace ? '"' : "", slashes = 0;
  for (const ch of s) {
    if (ch === "\\") { slashes++; out += ch; }
    else if (ch === '"') { out += "\\".repeat(slashes) + '\\"'; slashes = 0; }
    else { slashes = 0; out += ch; }
  }
  if (hasSpace) out += "\\".repeat(slashes) + '"';
  return out;
}
function run(exe, args, input, extra = {}, options = {}) {
  const r = spawnSync(exe, args, { encoding: "utf8", input, env: { ...env, ...extra }, timeout: 90000, ...options });
  assert.equal(r.status, 0, [r.error, r.stderr, r.stdout].filter(Boolean).join("\n"));
  return r.stdout;
}
// A watcher spawned by the last callback may still be exiting when the fixture
// returns. Retry synchronously; bun does not always honor fs.rmSync retries.
function removeTree(dir) {
  const until = Date.now() + 15000;
  for (;;) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; }
    catch (error) {
      if (Date.now() > until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}
function runShell(command, input, extra = {}) {
  return win
    ? run("cmd.exe", ["/c", goEscapeArg(command)], input, extra, { windowsVerbatimArguments: true })
    : run("/bin/sh", ["-c", command], input, extra);
}
const install = () => win
  ? run("powershell.exe", ["-NoProfile", "-File", path.join(dist, "install.ps1"), "-Offline", dist])
  : run("/bin/bash", [path.join(dist, "install.sh"), "--offline", dist]);
try {
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ example: ["preserve"], statusLine: { padding: 0, enabled: false } }));
  const hookFile = path.join(home, ".gemini", "config", "hooks.json");
  fs.mkdirSync(path.dirname(hookFile), {recursive:true});
  const old = {type:"command", command:(win ? '"C:\\Program Files\\Python\\python.exe" -X utf8 "' : 'python3 -B "') + path.join(home, ".gemini/config/hooks/notify-agy.py") + '"'};
  const prevRelease = {type:"command", command:(win ? '"' + path.join(home, ".gemini/antigravity-cli/footer-status/releases/v1.1.3-win32-x64/agy-render.exe") + '"' : "'" + path.join(home, ".gemini/antigravity-cli/footer-status/releases/v1.1.3-darwin-arm64/agy-render") + "'") + " --notify"};
  const other = {type:"command", command:"company-audit"};
  fs.writeFileSync(hookFile, JSON.stringify({custom:{Stop:[other,old,prevRelease],PreToolUse:[{matcher:"ask_question",hooks:[old,prevRelease,other]}]}}));
  install();
  const hookText = fs.readFileSync(hookFile,"utf8"), hooks = JSON.parse(hookText);
  assert.deepEqual(hooks.custom,{Stop:[other],PreToolUse:[{matcher:"ask_question",hooks:[other]}]});
  assert.deepEqual(Object.keys(hooks["agy-footer-notifications"]).sort(), ["PostToolUse","PreToolUse","Stop"]);
  assert.ok(!hookText.includes("notify-agy.py"));
  assert.ok(!hookText.includes("v1.1.3-"));
  const original = fs.readFileSync(settings, "utf8"), cfg = JSON.parse(original);
  assert.deepEqual(cfg.example, ["preserve"]);
  assert.equal(cfg.statusLine.padding, 0);
  assert.equal(cfg.statusLine.enabled, true);
  if (win) {
    assert.ok(!cfg.statusLine.command.includes('"'), "Windows statusLine command must not contain double quotes");
    assert.ok(!hooks["agy-footer-notifications"].Stop[0].command.includes('"'), "Windows hook command must not contain double quotes");
  }
  const exe = fs.readFileSync(path.join(base, "footer-status", "active-renderer"), "utf8").trim();
  const status = win ? path.join(path.dirname(exe), "StatusHost.exe") : exe;
  const ask = {hookEventName:"PreToolUse",toolCall:{name:"ask_question",args:{questions:[{},{}]}},lastUserInput:"合成测试 <&>"};
  const preview = event => JSON.parse(run(exe,["--preview-notice"],JSON.stringify(event)));
  assert.deepEqual(preview(ask),{title:"合成测试 <&>",body:"请回答 2 个问题以继续。"});
  assert.equal(JSON.parse(run(exe,["--preview-notice"],"\uFEFF"+JSON.stringify(ask)+"\r\n")).title,ask.lastUserInput);
  assert.deepEqual(JSON.parse(run(exe,["--notify"],JSON.stringify(ask),{AGY_SUPPRESS_NOTIFICATIONS:"1"})),{decision:"allow"});
  assert.deepEqual(JSON.parse(runShell(hooks["agy-footer-notifications"].PreToolUse[0].hooks[0].command,JSON.stringify(ask),{AGY_SUPPRESS_NOTIFICATIONS:"1"})),{decision:"allow"});
  assert.equal(preview({...ask,rootConversationId:"parent",conversationId:"child"}),null);
  const trace = path.join(home,"fixture.jsonl");
  fs.writeFileSync(trace,[{type:"USER_INPUT",content:"测试主题"},{type:"PLANNER_RESPONSE",status:"DONE",content:"**完成**。\napi_key=examplevalue"}].map(JSON.stringify).join("\n"));
  const stop = {hookEventName:"Stop",fullyIdle:true,terminationReason:"NO_TOOL_CALL",transcriptPath:trace};
  assert.deepEqual(preview(stop),{title:"测试主题",body:"完成。 api_key=[已隐藏]"});
  for (const change of [{fullyIdle:false},{lastUserInput:"另一次输入"},{continuationActive:true},{terminationReason:"USER_CANCELED"}])
    assert.equal(preview({...stop,...change}),null);
  assert.equal(preview({...stop,terminationReason:"ERROR",error:"HTTP 429 Too Many Requests"}).body,"HTTP 429 · 请求频率超限");
  assert.equal(preview({...stop,transcriptPath:path.join(home,"missing")}),null);
  const sample = { model: { display_name: "Gemini (High)" }, terminal_width: 100, context_window: { context_window_size: 100, used_percentage: 72 },
    quota: { "gemini-5h": { remaining_fraction: 0.81 }, "gemini-weekly": { remaining_fraction: 0.92 } } };
  const expected = /5h 81%.*7d 92%.*▬+ 72%/;
  assert.match(run(exe, [], JSON.stringify(sample)).replace(/\x1b\[[0-9;]*m/g, ""), expected, "standalone renderer");
  const render = obj => runShell(cfg.statusLine.command, JSON.stringify(obj)).replace(/\x1b\[[0-9;]*m/g, "");
  assert.match(render(sample), expected, "native status callback");
  assert.ok(render(sample).startsWith("  "), "status line left margin");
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
  assert.equal(fs.readFileSync(hookFile, "utf8"), hookText);
  const repo = path.join(home, "source link");
  fs.mkdirSync(repo);
  run("git",["init","-q",repo]);
  for (const file of ["statusline.mjs","notifications.mjs"]) fs.copyFileSync(path.resolve(file),path.join(repo,file));
  run(exe, ["--link",repo]);
  assert.deepEqual(preview(ask),{title:"合成测试 <&>",body:"请回答 2 个问题以继续。"});
  assert.match(render(sample), /72%/);
  fs.writeFileSync(path.join(repo,"notifications.mjs"),'export function notification(){return {title:"updated",body:"linked"}}');
  fs.writeFileSync(path.join(repo,"statusline.mjs"),'export function runFooter(){process.stdout.write("linked footer")}');
  assert.deepEqual(preview(ask),{title:"updated",body:"linked"});
  assert.equal(render(sample),"linked footer");
  run(exe,["--unlink"]);
  assert.equal(preview(ask).title,ask.lastUserInput);
  assert.match(render(sample), /72%/);
  if (win) {
    const dir = path.dirname(exe);
    const xml = run("powershell.exe",["-NoProfile","-ExecutionPolicy","RemoteSigned","-File",path.join(dir,"notify.ps1"),"-Preview","-Icon",path.join(dir,"antigravity.png")],JSON.stringify({title:"合成测试 <&>",body:"测试 🎉"}));
    assert.match(xml,/合成测试 &lt;&amp;&gt;/);
    assert.match(xml,/测试 🎉/);
    const fixture = path.join(home, "agy.exe");
    const csc = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    run(csc, ["/nologo", "/codepage:65001", "/out:" + fixture, path.resolve("test", "WindowsSession.cs")]);
    run(fixture, [status]);
    const copy = path.join(home, "CopyNotice.exe");
    run(csc, ["/nologo", "/codepage:65001", "/out:" + copy, path.resolve("test", "CopyNotice.cs")]);
    run(copy, [status]);
    // A hung or failing renderer must return the cached line instead of
    // overrunning agy's 5-second statusline deadline.
    const fallback = fs.mkdtempSync(path.join(os.tmpdir(), "agy-fallback-"));
    try {
      const pkg = path.join(fallback, "pkg"), fake = path.join(fallback, "fake");
      fs.mkdirSync(pkg); fs.mkdirSync(fake);
      fs.copyFileSync(status, path.join(pkg, "StatusHost.exe"));
      fs.copyFileSync(exe, path.join(pkg, "agy-render.exe"));
      const fakeSource = path.resolve("test", "FakeRenderer.cs");
      run(csc, ["/nologo", "/codepage:65001", "/define:HANG", "/out:" + path.join(fake, "hang-render.exe"), fakeSource]);
      run(csc, ["/nologo", "/codepage:65001", "/out:" + path.join(fake, "fail-render.exe"), fakeSource]);
      run(csc, ["/nologo", "/codepage:65001", "/out:" + path.join(fallback, "agy.exe"), path.resolve("test", "StatusHostFallback.cs")]);
      run(path.join(fallback, "agy.exe"), [path.join(pkg, "StatusHost.exe"), path.join(fake, "hang-render.exe"), path.join(fake, "fail-render.exe")]);
    } finally { removeTree(fallback); }
    const plainHome = fs.mkdtempSync(path.join(os.tmpdir(), "agy-plain-"));
    try {
      const plainEnv = { HOME: plainHome, USERPROFILE: plainHome };
      run("powershell.exe", ["-NoProfile", "-File", path.join(dist, "install.ps1"), "-Offline", dist], "", plainEnv);
      const plainBase = path.join(plainHome, ".gemini", "antigravity-cli");
      const plainCfg = JSON.parse(fs.readFileSync(path.join(plainBase, "settings.json"), "utf8"));
      const plainHooks = JSON.parse(fs.readFileSync(path.join(plainHome, ".gemini", "config", "hooks.json"), "utf8"));
      assert.ok(!plainCfg.statusLine.command.includes('"'));
      if (/^[A-Za-z0-9._:\\/-]+$/.test(plainHome)) {
        assert.ok(!plainCfg.statusLine.command.startsWith("cd /d "));
        assert.ok(!plainHooks["agy-footer-notifications"].Stop[0].command.startsWith("cd /d "));
      }
      const plainSample = { ...sample, quota: { "gemini-5h": { remaining_fraction: 0.81 }, "gemini-weekly": { remaining_fraction: 0.92 } } };
      assert.match(runShell(plainCfg.statusLine.command, JSON.stringify(plainSample), plainEnv).replace(/\x1b\[[0-9;]*m/g, ""), expected);
      assert.deepEqual(JSON.parse(runShell(plainHooks["agy-footer-notifications"].PreToolUse[0].hooks[0].command, JSON.stringify(ask), { ...plainEnv, AGY_SUPPRESS_NOTIFICATIONS: "1" })), { decision: "allow" });
    } finally { fs.rmSync(plainHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
  } else {
    run("codesign",["--verify","--strict",path.join(path.dirname(exe),"Antigravity CLI.app")]);
    assert.equal(fs.readFileSync(path.join(home, ".zshrc"), "utf8").match(/# agy-footer/g)?.length, 1);
    assert.ok(fs.statSync(path.join(path.dirname(status), "agy-terminal")).mode & 0o111);
    fs.writeFileSync(path.join(home, "agy"), '#!/bin/sh\nprintf "%s" "$1"\n', { mode: 0o755 });
    assert.equal(run("/bin/zsh", ["-ic", "agy --version"], "", { PATH: home + ":" + env.PATH }), "--version");
  }
  console.log("PASS: release installer, preserve settings, native callback, fresh session, quota rollover, notification decisions and rendering, legacy migration, live source linking, repeat install");
} finally { removeTree(home); }
