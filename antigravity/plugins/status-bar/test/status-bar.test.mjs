import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const win = process.platform === "win32";

function goEscapeArg(s) {
  if (!s.length) return '""';
  let hasSpace = false;
  let needEscape = false;
  for (const ch of s) {
    if (ch === " " || ch === "\t") hasSpace = true;
    if (ch === '"' || ch === "\\") needEscape = true;
  }
  if (!hasSpace && !needEscape) return s;
  let out = hasSpace ? '"' : "";
  let slashes = 0;
  for (const ch of s) {
    if (ch === "\\") {
      slashes++;
      out += ch;
    } else if (ch === '"') {
      out += "\\".repeat(slashes) + '\\"';
      slashes = 0;
    } else {
      slashes = 0;
      out += ch;
    }
  }
  if (hasSpace) out += "\\".repeat(slashes) + '"';
  return out;
}

function removeTree(dir) {
  const until = Date.now() + 15000;
  for (;;) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (Date.now() > until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

describe("Antigravity status-bar", () => {
  test("安装、状态渲染、额度刷新、幂等重装与卸载", () => {
    if (!win && process.platform !== "darwin") return;

    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy status-bar test-"));
    const base = path.join(home, ".gemini", "antigravity-cli");
    const settings = path.join(base, "settings.json");
    const env = { ...process.env, HOME: home, USERPROFILE: home, SHELL: "/bin/zsh", ZDOTDIR: home };
    if (win) {
      for (const key of Object.keys(env)) {
        if (key.toLowerCase() === "psmodulepath") delete env[key];
      }
    }

    const run = (exe, args, input, extra = {}, options = {}) => {
      const r = spawnSync(exe, args, {
        encoding: "utf8",
        input,
        env: { ...env, ...extra },
        timeout: 120000,
        ...options,
      });
      assert.equal(r.status, 0, [r.error, r.stderr, r.stdout].filter(Boolean).join("\n"));
      return r.stdout;
    };

    const runShell = (command, input, extra = {}) =>
      win
        ? run("cmd.exe", ["/c", goEscapeArg(command)], input, extra, {
            windowsVerbatimArguments: true,
          })
        : run("/bin/sh", ["-c", command], input, extra);

    const setup = (...args) =>
      run(process.execPath, [path.join(pluginRoot, "scripts", "setup.mjs"), ...args]);

    try {
      fs.mkdirSync(base, { recursive: true });
      fs.writeFileSync(
        settings,
        JSON.stringify({ example: ["preserve"], statusLine: { padding: 0, enabled: false } }),
      );
      if (!win) {
        fs.writeFileSync(
          path.join(home, ".zshrc"),
          "# agy-footer\n[ -r '/old/footer-status/activate.sh' ] && . '/old/footer-status/activate.sh'\n",
        );
      }

      setup();
      const original = fs.readFileSync(settings, "utf8");
      const cfg = JSON.parse(original);
      assert.deepEqual(cfg.example, ["preserve"]);
      assert.equal(cfg.statusLine.padding, 0);
      assert.equal(cfg.statusLine.enabled, true);
      if (win) {
        assert.ok(
          !cfg.statusLine.command.includes('"'),
          "Windows statusLine command must not contain double quotes",
        );
      }

      const installDir = path.join(base, "status-bar");
      const script = path.join(installDir, "statusline.mjs");
      const sample = {
        model: { display_name: "Gemini (High)" },
        terminal_width: 100,
        context_window: { context_window_size: 100, used_percentage: 72 },
        quota: {
          "gemini-5h": { remaining_fraction: 0.81 },
          "gemini-weekly": { remaining_fraction: 0.92 },
        },
      };
      const expected = /5h 81%.*7d 92%.*▬+ 72%/;
      assert.match(
        run(process.execPath, [script], "\uFEFF" + JSON.stringify(sample)).replace(/\x1b\[[0-9;]*m/g, ""),
        expected,
        "standalone renderer (UTF-8 BOM)",
      );
      assert.match(
        run(
          process.execPath,
          [script],
          JSON.stringify({
            model: { display_name: "Sonnet 4.6 (High)" },
            terminal_width: 100,
            context_window: { context_window_size: 100, used_percentage: 25 },
            quota: {
              "3p-5h": { remaining_fraction: 0.77 },
              "gemini-5h": { remaining_fraction: 0.11 },
            },
          }),
        ).replace(/\x1b\[[0-9;]*m/g, ""),
        /5h 77%.*Sonnet 4\.6.*high.*25%/,
        "3p model prefix matching without claude keyword",
      );
      assert.match(
        run(
          process.execPath,
          [script],
          JSON.stringify({
            terminal_width: 100,
            quota: { "gemini-5h": { remaining_fraction: 0.65 } },
          }),
        ).replace(/\x1b\[[0-9;]*m/g, ""),
        /5h 65%/,
        "single quota prefix fallback when model is omitted",
      );

      const render = (obj) =>
        runShell(cfg.statusLine.command, JSON.stringify(obj)).replace(/\x1b\[[0-9;]*m/g, "");
      assert.match(render(sample), expected, "native status callback");
      assert.ok(render(sample).startsWith("  "), "status line left margin");
      assert.doesNotMatch(
        render({
          ...sample,
          context_window: { context_window_size: 1048576, current_usage: null, used_percentage: 0 },
        }),
        /▬/,
      );

      const cache = path.join(home, "footer");
      const overlayEnv = win
        ? { AGY_STATUS_BAR_WINDOWS_FILE: cache }
        : { AGY_STATUS_BAR_PTY: "1", AGY_STATUS_BAR_REFRESH: "1", AGY_STATUS_BAR_FILE: cache };
      sample.quota["gemini-5h"].reset_time = "2020-01-01T00:00:00Z";
      run(process.execPath, [script], JSON.stringify(sample), overlayEnv);
      assert.ok(fs.readFileSync(cache, "utf8").includes("…"));

      const stub = path.join(home, "usage.mjs");
      fs.writeFileSync(
        stub,
        'if (process.argv.slice(2).join(" ") !== "usage --json") process.exit(3);console.log(JSON.stringify({command:{data:{groups:[{buckets:[{id:"gemini-5h",remaining_fraction:.99}]}]}}}));',
      );
      run(process.execPath, [script, "--refresh-expired", process.execPath, stub], "", overlayEnv);
      assert.match(
        fs.readFileSync(cache + ".renewed", "utf8").replace(/\x1b\[[0-9;]*m/g, ""),
        /5h 99%.*7d 92%.*72%/,
      );

      // 重复安装幂等
      setup();
      assert.equal(fs.readFileSync(settings, "utf8"), original);

      if (win) {
        const statusHost = path.join(installDir, "StatusHost.exe");
        const csc = path.join(
          process.env.SystemRoot || "C:\\Windows",
          "Microsoft.NET",
          "Framework64",
          "v4.0.30319",
          "csc.exe",
        );
        const fixture = path.join(home, "agy.exe");
        const fixturePlatform = process.arch === "x64" ? ["/platform:x64"] : ["/platform:anycpu"];
        run(csc, [
          "/nologo",
          "/codepage:65001",
          ...fixturePlatform,
          "/out:" + fixture,
          path.join(pluginRoot, "test", "WindowsSession.cs"),
        ]);
        run(fixture, [statusHost]);

        const copy = path.join(home, "CopyNotice.exe");
        run(csc, [
          "/nologo",
          "/codepage:65001",
          "/platform:anycpu",
          "/out:" + copy,
          path.join(pluginRoot, "test", "CopyNotice.cs"),
        ]);
        run(copy, [statusHost]);

        const fallback = fs.mkdtempSync(path.join(os.tmpdir(), "agy-fallback-"));
        try {
          const pkg = path.join(fallback, "pkg");
          fs.mkdirSync(pkg);
          fs.copyFileSync(statusHost, path.join(pkg, "StatusHost.exe"));
          fs.copyFileSync(script, path.join(pkg, "statusline.mjs"));
          fs.copyFileSync(path.join(installDir, "node-path.txt"), path.join(pkg, "node-path.txt"));
          run(csc, [
            "/nologo",
            "/codepage:65001",
            "/platform:anycpu",
            "/out:" + path.join(fallback, "agy.exe"),
            path.join(pluginRoot, "test", "StatusHostFallback.cs"),
          ]);
          run(path.join(fallback, "agy.exe"), [path.join(pkg, "StatusHost.exe")]);
        } finally {
          removeTree(fallback);
        }
      } else {
        const zshrc = fs.readFileSync(path.join(home, ".zshrc"), "utf8");
        assert.equal(zshrc.match(/# agy-status-bar/g)?.length, 1);
        assert.ok(!zshrc.includes("footer-status/activate.sh"));
        assert.ok(fs.statSync(path.join(installDir, "agy-terminal")).mode & 0o111);
        assert.ok(fs.statSync(path.join(installDir, "copy-notice")).mode & 0o111);
        assert.ok(fs.statSync(path.join(installDir, "render")).mode & 0o111);
        fs.writeFileSync(path.join(home, "agy"), '#!/bin/sh\nprintf "%s" "$1"\n', { mode: 0o755 });
        assert.equal(
          run("/bin/zsh", ["-ic", "agy --version"], "", { PATH: home + ":" + env.PATH }),
          "--version",
        );
      }

      // 卸载清理
      setup("--uninstall");
      const afterCfg = JSON.parse(fs.readFileSync(settings, "utf8"));
      assert.equal(afterCfg.statusLine.command, undefined);
      assert.equal(afterCfg.statusLine.padding, 0);
      assert.ok(!fs.existsSync(installDir));
      if (!win) {
        assert.ok(!fs.readFileSync(path.join(home, ".zshrc"), "utf8").includes("agy-status-bar"));
      }
    } finally {
      removeTree(home);
    }
  });

  test("手动 /compact、自动压缩、/rewind 上下文校正与本地热刷新", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-sb-ctx-"));
    const script = path.join(pluginRoot, "src", "statusline.mjs");
    const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
    const runScript = (args, input, extra = {}) => {
      const r = spawnSync(process.execPath, [script, ...args], {
        encoding: "utf8",
        input,
        env: { ...process.env, HOME: tmp, USERPROFILE: tmp, AGY_STATUS_BAR_CACHE_DIR: path.join(tmp, "cache"), ...extra },
        timeout: 30000,
      });
      assert.equal(r.status, 0, [r.error, r.stderr, r.stdout].filter(Boolean).join("\n"));
      return strip(r.stdout);
    };

    try {
      const transcript = path.join(tmp, "transcript.jsonl");
      const baseLines = [
        JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content: "x".repeat(3200) }),
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 16000, cache_read_tokens: 0, output_tokens: 500 }),
        JSON.stringify({ step_index: 200, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 3663, cache_read_tokens: 463007, output_tokens: 827 }),
      ];
      fs.writeFileSync(transcript, baseLines.join("\n") + "\n");

      const cache = path.join(tmp, "footer");
      const overlayEnv = win
        ? { AGY_STATUS_BAR_WINDOWS_FILE: cache }
        : { AGY_STATUS_BAR_PTY: "1", AGY_STATUS_BAR_REFRESH: "1", AGY_STATUS_BAR_FILE: cache };

      const payloadBefore = {
        terminal_width: 110,
        model: { display_name: "Gemini 4 Neon (XHigh)" },
        transcript_path: transcript,
        context_window: {
          context_window_size: 1048576,
          used_percentage: 88,
          current_usage: { input_tokens: 3663, cache_read_input_tokens: 463007, output_tokens: 827 },
        },
        quota: { "gemini-5h": { remaining_fraction: 0.95 } },
      };

      // 压缩前正常显示 88%
      assert.match(runScript([], JSON.stringify(payloadBefore), overlayEnv), /88%/);

      // 写入已取消的 CHECKPOINT 不应误降
      fs.writeFileSync(
        transcript,
        [...baseLines, JSON.stringify({ step_index: 201, type: "CHECKPOINT", status: "CANCELED", input_tokens: 468539, output_tokens: 6085 })].join("\n") + "\n",
      );
      assert.match(runScript([], JSON.stringify(payloadBefore), overlayEnv), /88%/);

      // 模拟 /compact 落盘 DONE CHECKPOINT 但 agy 仍传入压缩前 88%：应通过 --refresh-local 与回调均立即回落到 ~4%
      fs.writeFileSync(
        transcript,
        [...baseLines, JSON.stringify({ step_index: 201, type: "CHECKPOINT", status: "DONE", input_tokens: 468539, cache_read_tokens: 0, output_tokens: 6085, content: "summary" })].join("\n") + "\n",
      );
      runScript(["--refresh-local"], "", overlayEnv);
      assert.match(strip(fs.readFileSync(cache + ".renewed", "utf8")), / 4%\n/, "--refresh-local 立即反映压缩后百分比");
      assert.match(runScript([], JSON.stringify(payloadBefore), overlayEnv), / 4%/, "原生回调立即反映压缩后百分比");

      // 模拟 agy CLI 传入 `.gemini/antigravity/brain/...` 而真实文件位于 `.gemini/antigravity-cli/brain/...`
      const cliCid = "11111111-2222-3333-4444-555555555555";
      const realCliTranscript = path.join(tmp, ".gemini", "antigravity-cli", "brain", cliCid, ".system_generated", "logs", "transcript.jsonl");
      const mismatchedPayloadTranscript = path.join(tmp, ".gemini", "antigravity", "brain", cliCid, ".system_generated", "logs", "transcript.jsonl");
      fs.mkdirSync(path.dirname(realCliTranscript), { recursive: true });
      fs.copyFileSync(transcript, realCliTranscript);
      assert.match(
        runScript([], JSON.stringify({ ...payloadBefore, transcript_path: mismatchedPayloadTranscript, conversation_id: cliCid }), overlayEnv),
        / 4%/,
        "兼容 agy CLI transcript_path 缺少 -cli 后缀的路径映射",
      );
      assert.equal(
        fs.readFileSync(cache, "utf8").split("\n")[6],
        realCliTranscript,
        "footer 第 6 行应写入真实存在的 antigravity-cli transcript 路径",
      );

      // 若未来 agy 已原生更新到 5%（非旧读数），不应被误覆盖
      assert.match(
        runScript(
          [],
          JSON.stringify({
            ...payloadBefore,
            context_window: { context_window_size: 1048576, used_percentage: 5, current_usage: { input_tokens: 22000 } },
          }),
          overlayEnv,
        ),
        / 5%/,
        "原生已更新值不被覆盖",
      );

      // 新一轮 PLANNER_RESPONSE 落地后无缝交回原生读数
      fs.appendFileSync(
        transcript,
        JSON.stringify({ step_index: 202, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 23087, cache_read_tokens: 0, output_tokens: 2625 }) + "\n",
      );
      assert.match(
        runScript(
          [],
          JSON.stringify({
            ...payloadBefore,
            context_window: { context_window_size: 1048576, used_percentage: 6, current_usage: { input_tokens: 23087 } },
          }),
          overlayEnv,
        ),
        / 6%/,
      );

      // /rewind：同会话步数严格倒退且原生仍传旧 60% 时立即回落，跨模式切换不回弹
      const rewindFile = path.join(tmp, "rewind.jsonl");
      fs.writeFileSync(
        rewindFile,
        [
          JSON.stringify({ step_index: 50, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 50000, cache_read_tokens: 0 }),
          JSON.stringify({ step_index: 200, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 300000, cache_read_tokens: 0 }),
        ].join("\n") + "\n",
      );
      const rewindPayload = {
        terminal_width: 110,
        model: { display_name: "Gemini 4 Neon (XHigh)" },
        transcript_path: rewindFile,
        context_window: { context_window_size: 1048576, used_percentage: 60, current_usage: { input_tokens: 300000 } },
      };
      assert.match(runScript([], JSON.stringify(rewindPayload), overlayEnv), /60%/);
      fs.writeFileSync(
        rewindFile,
        JSON.stringify({ step_index: 50, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 50000, cache_read_tokens: 0 }) + "\n",
      );
      assert.match(runScript([], JSON.stringify(rewindPayload), overlayEnv), /10%/, "/rewind 后立即回落");
      assert.match(
        runScript([], JSON.stringify({ ...rewindPayload, cycle_mode: "plan" }), overlayEnv),
        /10%/,
        "模式切换期间保持 /rewind 校正值不抖动",
      );
      assert.match(
        runScript(
          [],
          JSON.stringify({
            ...rewindPayload,
            context_window: { context_window_size: 1048576, used_percentage: 12, current_usage: { input_tokens: 60000 } },
          }),
          overlayEnv,
        ),
        /12%/,
        "原生更新后恢复原生值",
      );
    } finally {
      removeTree(tmp);
    }
  });

  test("Orchestrator 模型分组与同账号多会话零请求额度同步", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-sb-sync-"));
    const script = path.join(pluginRoot, "src", "statusline.mjs");
    const cacheDir = path.join(tmp, "shared-cache");
    const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
    const runScript = (args, input, extra = {}) => {
      const r = spawnSync(process.execPath, [script, ...args], {
        encoding: "utf8",
        input,
        env: { ...process.env, HOME: tmp, USERPROFILE: tmp, AGY_STATUS_BAR_CACHE_DIR: cacheDir, ...extra },
        timeout: 30000,
      });
      assert.equal(r.status, 0, [r.error, r.stderr, r.stdout].filter(Boolean).join("\n"));
      return strip(r.stdout);
    };
    const envFor = (file) =>
      win
        ? { AGY_STATUS_BAR_WINDOWS_FILE: file }
        : { AGY_STATUS_BAR_PTY: "1", AGY_STATUS_BAR_REFRESH: "1", AGY_STATUS_BAR_FILE: file };

    try {
      const futureReset = new Date(Date.now() + 3600_000).toISOString();
      // Orchestrator (Neon) 与 3p 模型组均正确识别
      assert.match(
        runScript(
          [],
          JSON.stringify({
            terminal_width: 120,
            model: { display_name: "Orchestrator (Neon)" },
            quota: {
              "gemini-5h": { remaining_fraction: 0.84, reset_time: futureReset },
              "gemini-weekly": { remaining_fraction: 0.91, reset_time: futureReset },
              "3p-5h": { remaining_fraction: 1 },
            },
          }),
        ),
        /5h 84%.*7d 91%/,
        "Orchestrator (Neon) 应匹配 gemini 额度组",
      );
      assert.match(
        runScript(
          [],
          JSON.stringify({
            terminal_width: 120,
            model: { display_name: "Orchestrator (Claude Sonnet 5.5)" },
            quota: {
              "gemini-5h": { remaining_fraction: 0.84, reset_time: futureReset },
              "3p-5h": { remaining_fraction: 0.62, reset_time: futureReset },
            },
          }),
        ),
        /5h 62%/,
        "含 Claude 的 Orchestrator 应匹配 3p 额度组",
      );

      // 会话 A 写入更低（更新）的 96%，陈旧会话 B（98%）与满额空闲会话 C（100%, reset=0）均即时同步且不反向覆盖
      const fileA = path.join(tmp, "a", "footer");
      const fileB = path.join(tmp, "b", "footer");
      const fileC = path.join(tmp, "c", "footer");
      const fileD = path.join(tmp, "d", "footer");

      runScript(
        [],
        JSON.stringify({
          terminal_width: 120,
          email: "Dev@Example.com",
          plan_tier: "Pro",
          model: { display_name: "Gemini 4 Neon (XHigh)" },
          quota: { "gemini-5h": { remaining_fraction: 0.96, reset_time: futureReset } },
        }),
        envFor(fileA),
      );
      // 共享缓存文件名及内容均不含明文邮箱
      const cacheFiles = fs.readdirSync(cacheDir);
      assert.equal(cacheFiles.length, 1);
      assert.ok(!cacheFiles[0].toLowerCase().includes("example.com"));
      assert.ok(!fs.readFileSync(path.join(cacheDir, cacheFiles[0]), "utf8").toLowerCase().includes("example.com"));

      const outB = runScript(
        [],
        JSON.stringify({
          terminal_width: 120,
          email: "dev@example.com",
          plan_tier: "Pro",
          model: { display_name: "Gemini 4 Neon (XHigh)" },
          quota: { "gemini-5h": { remaining_fraction: 0.98, reset_time: futureReset } },
        }),
        envFor(fileB),
      );
      assert.match(outB, /5h 96%/, "陈旧会话 B 立即显示会话 A 的最新额度");

      const outC = runScript(
        [],
        JSON.stringify({
          terminal_width: 120,
          email: "dev@example.com",
          plan_tier: "Pro",
          model: { display_name: "Gemini 4 Neon (XHigh)" },
          quota: { "gemini-5h": { remaining_fraction: 1 } },
        }),
        envFor(fileC),
      );
      assert.match(outC, /5h 96%/, "满额(reset=0)空闲会话 C 立即同步活跃窗口额度");

      // 会话 A 进一步消耗到 91%，会话 B 通过 --refresh-local 零网络请求更新
      runScript(
        [],
        JSON.stringify({
          terminal_width: 120,
          email: "dev@example.com",
          plan_tier: "Pro",
          model: { display_name: "Gemini 4 Neon (XHigh)" },
          quota: { "gemini-5h": { remaining_fraction: 0.91, reset_time: futureReset } },
        }),
        envFor(fileA),
      );
      runScript(["--refresh-local"], "", envFor(fileB));
      assert.match(strip(fs.readFileSync(fileB + ".renewed", "utf8")), /5h 91%/);

      // 不同账号完全隔离
      const outD = runScript(
        [],
        JSON.stringify({
          terminal_width: 120,
          email: "other@example.com",
          plan_tier: "Pro",
          model: { display_name: "Gemini 4 Neon (XHigh)" },
          quota: { "gemini-5h": { remaining_fraction: 0.5, reset_time: futureReset } },
        }),
        envFor(fileD),
      );
      assert.match(outD, /5h 50%/);
    } finally {
      removeTree(tmp);
    }
  });

  test("防频控限流：跨会话去重、互斥锁、回合后补刷冷却、失败退避与单小时上限", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-sb-rate-"));
    const script = path.join(pluginRoot, "src", "statusline.mjs");
    const cacheDir = path.join(tmp, "shared-cache");
    const counterFile = path.join(tmp, "calls.log");
    const stubOk = path.join(tmp, "usage-ok.mjs");
    const stubFail = path.join(tmp, "usage-fail.mjs");
    fs.writeFileSync(
      stubOk,
      `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(counterFile)}, "ok\\n"); console.log(JSON.stringify({command:{data:{groups:[{buckets:[{id:"gemini-5h",remaining_fraction:0.88,reset_time:new Date(Date.now()+7200_000).toISOString()}]}]}}}));`,
    );
    fs.writeFileSync(
      stubFail,
      `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(counterFile)}, "fail\\n"); process.exit(2);`,
    );

    const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
    const envFor = (file) =>
      win
        ? { AGY_STATUS_BAR_WINDOWS_FILE: file }
        : { AGY_STATUS_BAR_PTY: "1", AGY_STATUS_BAR_REFRESH: "1", AGY_STATUS_BAR_FILE: file };
    const runScript = (args, input, extra = {}) => {
      const r = spawnSync(process.execPath, [script, ...args], {
        encoding: "utf8",
        input,
        env: { ...process.env, HOME: tmp, USERPROFILE: tmp, AGY_STATUS_BAR_CACHE_DIR: cacheDir, ...extra },
        timeout: 30000,
      });
      assert.equal(r.status, 0, [r.error, r.stderr, r.stdout].filter(Boolean).join("\n"));
      return strip(r.stdout);
    };
    const callCount = () =>
      fs.existsSync(counterFile) ? fs.readFileSync(counterFile, "utf8").trim().split(/\r?\n/).filter(Boolean).length : 0;

    try {
      // 1. 同账号双终端同时到期：仅实际请求一次，另一终端复用共享缓存
      const fileA = path.join(tmp, "a", "footer");
      const fileB = path.join(tmp, "b", "footer");
      const expiredPayload = {
        terminal_width: 110,
        email: "rate@example.com",
        model: { display_name: "Gemini 4 Neon (XHigh)" },
        quota: { "gemini-5h": { remaining_fraction: 0.4, reset_time: "2020-01-01T00:00:00Z" } },
      };
      runScript([], JSON.stringify(expiredPayload), envFor(fileA));
      runScript([], JSON.stringify(expiredPayload), envFor(fileB));
      runScript(["--refresh-expired", process.execPath, stubOk], "", envFor(fileA));
      runScript(["--refresh-expired", process.execPath, stubOk], "", envFor(fileB));
      assert.equal(callCount(), 1, "多会话到期去重，仅发起 1 次 usage 请求");
      assert.match(strip(fs.readFileSync(fileB + ".renewed", "utf8")), /5h 88%/);

      // 2. 活跃锁文件阻止重复并发请求
      const fileL = path.join(tmp, "lock", "footer");
      runScript(
        [],
        JSON.stringify({ ...expiredPayload, email: "locked@example.com" }),
        envFor(fileL),
      );
      const lockedQuotaPath = fs.readFileSync(fileL, "utf8").split("\n")[7];
      fs.writeFileSync(lockedQuotaPath + ".lock", "99999\n" + Date.now() + "\n");
      runScript(["--refresh-expired", process.execPath, stubOk], "", envFor(fileL));
      assert.equal(callCount(), 1, "存在未过期锁文件时不得发起并发请求");
      fs.rmSync(lockedQuotaPath + ".lock", { force: true });

      // 3. 失败指数退避：首次失败后立刻再次触发被冷却拦截
      const fileF = path.join(tmp, "fail", "footer");
      runScript(
        [],
        JSON.stringify({ ...expiredPayload, email: "fail@example.com" }),
        envFor(fileF),
      );
      runScript(["--refresh-expired", process.execPath, stubFail], "", envFor(fileF));
      assert.equal(callCount(), 2);
      runScript(["--refresh-expired", process.execPath, stubFail], "", envFor(fileF));
      assert.equal(callCount(), 2, "失败退避期内拦截重复请求");

      // 4. 每小时 20 次硬熔断上限
      const fileCap = path.join(tmp, "cap", "footer");
      runScript(
        [],
        JSON.stringify({ ...expiredPayload, email: "cap@example.com" }),
        envFor(fileCap),
      );
      const capQuotaPath = fs.readFileSync(fileCap, "utf8").split("\n")[7];
      const capStore = JSON.parse(fs.readFileSync(capQuotaPath, "utf8"));
      const nowSec = Math.floor(Date.now() / 1000);
      capStore.lastFetchAt = nowSec - 120;
      capStore.nextAllowedFetchAt = 0;
      capStore.fetchHistory = Array.from({ length: 20 }, (_, i) => nowSec - 120 - i * 60);
      fs.writeFileSync(capQuotaPath, JSON.stringify(capStore));
      runScript(["--refresh-expired", process.execPath, stubOk], "", envFor(fileCap));
      assert.equal(callCount(), 2, "达到每小时 20 次上限后必须熔断");

      // 5. 回合结束补刷：原生 60s 内新鲜时跳过；超过 60s 且无原生刷新时延迟补刷一次，随后不再重复
      const fileP = path.join(tmp, "post", "footer");
      const futureReset = new Date(Date.now() + 7200_000).toISOString();
      const postBase = {
        terminal_width: 110,
        email: "post@example.com",
        model: { display_name: "Gemini 4 Neon (XHigh)" },
        context_window: { context_window_size: 1048576, used_percentage: 20 },
        quota: { "gemini-5h": { remaining_fraction: 0.95, reset_time: futureReset } },
      };
      runScript([], JSON.stringify({ ...postBase, agent_state: "working" }), envFor(fileP));
      runScript(
        [],
        JSON.stringify({ ...postBase, agent_state: "idle", context_window: { context_window_size: 1048576, used_percentage: 25 } }),
        envFor(fileP),
      );
      // 刚启动/原生刷新在 60s 宽限期内：即便到达时间也不重复请求
      runScript(["--refresh-expired", process.execPath, stubOk], "", envFor(fileP));
      assert.equal(callCount(), 2, "60s 原生新鲜窗内跳过回合后补刷");

      // 模拟距离上次原生额度变更已超过 60s 且已过 5s 宽限延迟
      const postQuotaPath = fs.readFileSync(fileP, "utf8").split("\n")[7];
      const postStore = JSON.parse(fs.readFileSync(postQuotaPath, "utf8"));
      postStore.lastNativeChangeAt = nowSec - 120;
      postStore.lastFetchAt = 0;
      fs.writeFileSync(postQuotaPath, JSON.stringify(postStore));
      const footerLines = fs.readFileSync(fileP, "utf8").split("\n");
      const footerState = JSON.parse(footerLines[5]);
      footerState.post_turn_at = nowSec - 1;
      footerState.turn_work_at = nowSec - 6;
      footerLines[5] = JSON.stringify(footerState);
      fs.writeFileSync(fileP, footerLines.join("\n"));

      runScript(["--refresh-expired", process.execPath, stubOk], "", envFor(fileP));
      assert.equal(callCount(), 3, "超过原生 60s 免查窗且到达补刷点时执行一次补刷");
      assert.match(strip(fs.readFileSync(fileP + ".renewed", "utf8")), /5h 88%/);

      // 补刷后同一回合不再重复请求
      runScript(["--refresh-expired", process.execPath, stubOk], "", envFor(fileP));
      assert.equal(callCount(), 3, "补刷完成后不再重复请求");
    } finally {
      removeTree(tmp);
    }
  });
});
