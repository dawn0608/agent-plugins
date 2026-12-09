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
  const hookFile = path.join(home, ".gemini", "config", "hooks.json");
  fs.mkdirSync(path.dirname(hookFile), {recursive:true});
  const old = {type:"command", command:(win ? '"C:\\Program Files\\Python\\python.exe" -X utf8 "' : 'python3 -B "') + path.join(home, ".gemini/config/hooks/notify-agy.py") + '"'};
  const other = {type:"command", command:"company-audit"};
  fs.writeFileSync(hookFile, JSON.stringify({custom:{Stop:[other,old],PreToolUse:[{matcher:"ask_question",hooks:[old,other]}]}}));
  install();
  const hookText = fs.readFileSync(hookFile,"utf8"), hooks = JSON.parse(hookText);
  assert.deepEqual(hooks.custom,{Stop:[other],PreToolUse:[{matcher:"ask_question",hooks:[other]}]});
  assert.deepEqual(Object.keys(hooks["agy-footer-notifications"]).sort(), ["PostToolUse","PreToolUse","Stop"]);
  assert.ok(!hookText.includes("notify-agy.py"));
  const original = fs.readFileSync(settings, "utf8"), cfg = JSON.parse(original);
  assert.deepEqual(cfg.example, ["preserve"]);
  assert.equal(cfg.statusLine.padding, 0);
  assert.equal(cfg.statusLine.enabled, true);
  const status = cfg.statusLine.command.slice(1, -1);
  const exe = win ? path.join(path.dirname(status), "agy-render.exe") : status;
  const ask = {hookEventName:"PreToolUse",toolCall:{name:"ask_question",args:{questions:[{},{}]}},lastUserInput:"合成测试 <&>"};
  const preview = event => JSON.parse(run(exe,["--preview-notice"],JSON.stringify(event)));
  assert.deepEqual(preview(ask),{title:"合成测试 <&>",body:"请回答 2 个问题以继续。"});
  assert.equal(JSON.parse(run(exe,["--preview-notice"],"\uFEFF"+JSON.stringify(ask)+"\r\n")).title,ask.lastUserInput);
  assert.deepEqual(JSON.parse(run(exe,["--notify"],JSON.stringify(ask),{AGY_SUPPRESS_NOTIFICATIONS:"1"})),{decision:"allow"});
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
  } else {
    run("codesign",["--verify","--strict",path.join(path.dirname(exe),"Antigravity CLI.app")]);
    assert.equal(fs.readFileSync(path.join(home, ".zshrc"), "utf8").match(/# agy-footer/g)?.length, 1);
    assert.ok(fs.statSync(path.join(path.dirname(status), "agy-terminal")).mode & 0o111);
    fs.writeFileSync(path.join(home, "agy"), '#!/bin/sh\nprintf "%s" "$1"\n', { mode: 0o755 });
    assert.equal(run("/bin/zsh", ["-ic", "agy --version"], "", { PATH: home + ":" + env.PATH }), "--version");
  }
  console.log("PASS: release installer, preserve settings, native callback, fresh session, quota rollover, notification decisions and rendering, legacy migration, live source linking, repeat install");
} finally { fs.rmSync(home, { recursive: true, force: true }); }
