import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  acquireLock,
  displayWidth,
  formatStatus,
  inspectTranscript,
  isNewerBucket,
  presentation,
  quotaPrefix,
} from "../src/statusline.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const win = process.platform === "win32";

const STRIPPED_ENV_KEYS = [
  "AGY_STATUS_BAR_FILE",
  "AGY_STATUS_BAR_PTY",
  "AGY_STATUS_BAR_REFRESH",
  "AGY_STATUS_BAR_SOCKET",
  "AGY_STATUS_BAR_TMUX",
  "AGY_STATUS_BAR_RENDERER",
  "AGY_STATUS_BAR_WINDOWS_FILE",
  "AGY_STATUS_BAR_CACHE_DIR",
  "AGY_STATUS_BAR_NODE",
  "TMUX",
  "TMUX_PANE",
];

function cleanEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of STRIPPED_ENV_KEYS) delete env[key];
  for (const key of Object.keys(env)) {
    if (key.startsWith("AGY_STATUS_BAR_")) delete env[key];
    if (win && key.toLowerCase() === "psmodulepath") delete env[key];
  }
  return { ...env, ...overrides };
}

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

function runInPty(cmd, args, env, timeoutMs = 5000) {
  const py = `
import fcntl, os, pty, select, signal, struct, subprocess, sys, termios, time
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
proc = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
os.close(slave)
chunks = []
deadline = time.monotonic() + ${Math.max(1, Math.floor(timeoutMs / 1000))}
while True:
    rem = deadline - time.monotonic()
    if rem <= 0:
        proc.kill()
        break
    r, _, _ = select.select([master], [], [], min(0.05, rem))
    if r:
        try:
            data = os.read(master, 4096)
            if not data:
                break
            chunks.append(data)
        except OSError:
            break
    elif proc.poll() is not None:
        break
while True:
    r, _, _ = select.select([master], [], [], 0.02)
    if not r:
        break
    try:
        data = os.read(master, 4096)
        if not data:
            break
        chunks.append(data)
    except OSError:
        break
os.close(master)
code = proc.wait(timeout=2)
sys.stdout.buffer.write(b"".join(chunks))
sys.exit(code if code >= 0 else 128 - code)
`;
  return spawnSync("python3", ["-c", py, cmd, ...args], {
    encoding: "utf8",
    env,
    timeout: timeoutMs + 2000,
  });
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
    const testTmp = path.join(home, "tmp");
    fs.mkdirSync(testTmp, { recursive: true });
    const base = path.join(home, ".gemini", "antigravity-cli");
    const settings = path.join(base, "settings.json");
    const env = cleanEnv({
      HOME: home,
      USERPROFILE: home,
      TEMP: testTmp,
      TMP: testTmp,
      SHELL: "/bin/zsh",
      ZDOTDIR: home,
      AGY_STATUS_BAR_CACHE_DIR: path.join(home, "cache"),
      AGY_LIBVTERM_CACHE: path.join(home, "libvterm-cache"),
    });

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
        const sysRoot = process.env.SystemRoot || "C:\\Windows";
        const csc = [
          path.join(sysRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
          path.join(sysRoot, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
        ].find((p) => fs.existsSync(p));
        assert.ok(csc, "未找到 .NET Framework 4.x csc.exe");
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
        const renderText = fs.readFileSync(path.join(installDir, "render"), "utf8");
        assert.ok(renderText.includes("else") && renderText.includes("exec node "), "render 应支持 exec node 回退");
        fs.writeFileSync(path.join(home, "agy"), '#!/bin/sh\nprintf "%s" "$1"\n', { mode: 0o755 });
        assert.equal(
          run("/bin/zsh", ["-ic", "agy --version"], "", { PATH: home + ":" + env.PATH }),
          "--version",
        );

        // 验证 copy-notice 在孙进程持有 slave PTY 且子进程已退出时能及时排空退出，不永久挂起
        const holderScript = path.join(home, "holder.sh");
        const holderPidFile = path.join(home, "holder.pid");
        fs.writeFileSync(
          holderScript,
          `#!/bin/sh\nsleep 6 </dev/null &\necho "$!" > ${JSON.stringify(holderPidFile)}\nprintf "done-before-grandchild\\n"\nexit 0\n`,
          { mode: 0o755 },
        );
        const copyNoticeBin = path.join(installDir, "copy-notice");
        const t0 = Date.now();
        try {
          const ptyRes = runInPty(copyNoticeBin, [holderScript], cleanEnv({ TERM: "xterm-256color" }), 4000);
          const elapsed = Date.now() - t0;
          assert.equal(ptyRes.status, 0, [ptyRes.error, ptyRes.stderr, ptyRes.stdout].filter(Boolean).join("\n"));
          assert.match(ptyRes.stdout, /done-before-grandchild/);
          assert.ok(elapsed < 3000, `copy-notice should exit promptly without waiting for grandchild (${elapsed}ms)`);
        } finally {
          if (fs.existsSync(holderPidFile)) {
            const gpid = Number(fs.readFileSync(holderPidFile, "utf8").trim());
            if (Number.isInteger(gpid) && gpid > 1) {
              try { process.kill(gpid, "SIGKILL"); } catch {}
            }
          }
        }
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
        env: cleanEnv({ HOME: tmp, USERPROFILE: tmp, AGY_STATUS_BAR_CACHE_DIR: path.join(tmp, "cache"), ...extra }),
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
        env: cleanEnv({ HOME: tmp, USERPROFILE: tmp, AGY_STATUS_BAR_CACHE_DIR: cacheDir, ...extra }),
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
        env: cleanEnv({ HOME: tmp, USERPROFILE: tmp, AGY_STATUS_BAR_CACHE_DIR: cacheDir, ...extra }),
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

  test("Unicode 宽度、窄终端、模型前缀、大工具输出 CHECKPOINT、连续双 /rewind、抖动、禁用桶与并发安全", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-sb-edge-"));
    const script = path.join(pluginRoot, "src", "statusline.mjs");
    const cacheDir = path.join(tmp, "shared-cache");
    const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
    const envFor = (file) =>
      win
        ? { AGY_STATUS_BAR_WINDOWS_FILE: file }
        : { AGY_STATUS_BAR_PTY: "1", AGY_STATUS_BAR_REFRESH: "1", AGY_STATUS_BAR_FILE: file };
    const runScript = (args, input, extra = {}, scriptPath = script) => {
      const r = spawnSync(process.execPath, [scriptPath, ...args], {
        encoding: "utf8",
        input,
        env: cleanEnv({ HOME: tmp, USERPROFILE: tmp, AGY_STATUS_BAR_CACHE_DIR: cacheDir, ...extra }),
        timeout: 30000,
      });
      assert.equal(r.status, 0, [r.error, r.stderr, r.stdout].filter(Boolean).join("\n"));
      return strip(r.stdout);
    };

    try {
      // 1. Unicode displayWidth：组合音标、零宽字符、VS16、ZWJ Emoji、全角字符与 UI 符号
      assert.equal(displayWidth("hello"), 5);
      assert.equal(displayWidth("\x1b[38;2;70;167;88m80%\x1b[0m"), 3);
      assert.equal(displayWidth("e\u0301"), 1, "combining acute mark should be zero width");
      assert.equal(displayWidth("a\u0300\u0301\u0302"), 1, "stacked combining marks");
      assert.equal(displayWidth("\u0301\u200B\u200C\u200D\uFE0F\u{E0100}"), 0, "standalone zero-width code points");
      assert.equal(displayWidth("a\u200Bb"), 2, "ZWSP inside text");
      assert.equal(displayWidth("\u2764"), 1, "text-presentation heart without VS16");
      assert.equal(displayWidth("\u2764\uFE0F"), 2, "heart with VS16 has width 2");
      assert.equal(displayWidth("\u26A0\uFE0F"), 2, "warning sign with VS16 has width 2");
      assert.equal(displayWidth("1\uFE0F\u20E3"), 2, "keycap emoji has width 2");
      assert.equal(displayWidth("🚀"), 2);
      assert.equal(displayWidth("👨‍👩‍👧"), 2, "ZWJ family emoji has width 2");
      assert.equal(displayWidth("🇺🇸"), 2, "regional indicator flag has width 2");
      assert.equal(displayWidth("中文"), 4);
      assert.equal(displayWidth("ＡＢ"), 4);
      assert.equal(displayWidth("▬‧…⠀"), 4);

      // 超窄终端 cols < 16 不溢出
      for (const cols of [15, 10, 6, 3, 1]) {
        const withCtx = formatStatus({
          terminal_width: cols,
          cycle_mode: "accept-edits",
          model: { display_name: "Gemini 4 Neon" },
          context_window: { context_window_size: 100, used_percentage: 72 },
        });
        assert.ok(displayWidth(withCtx) <= cols, `cols=${cols} withCtx overflow: ${displayWidth(withCtx)}`);
        const noCtx = formatStatus({
          terminal_width: cols,
          cycle_mode: "accept-edits",
          model: { display_name: "Gemini 4 Neon" },
        });
        assert.ok(displayWidth(noCtx) <= cols, `cols=${cols} noCtx overflow: ${displayWidth(noCtx)}`);
      }

      // 2. 下划线分隔模型名的 quotaPrefix 识别
      assert.equal(quotaPrefix({ model: { id: "o3_mini" } }), "3p");
      assert.equal(quotaPrefix({ model: { id: "o1_preview" } }), "3p");
      assert.equal(quotaPrefix({ model: { id: "model_neon" } }), "gemini");
      assert.equal(quotaPrefix({ model: { id: "foo_carbon_v2" } }), "gemini");
      assert.equal(quotaPrefix({ model: { id: "foo3bar" } }), "");

      // 3. CHECKPOINT 后跟随 >64KB 工具输出时 inspectTranscript 必须继续扩展到 256KB 尾部
      const bigTranscript = path.join(tmp, "big-transcript.jsonl");
      const bigLines = [
        JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content: "x".repeat(3200) }),
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 16000, cache_read_tokens: 0, output_tokens: 500 }),
        JSON.stringify({ step_index: 50, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 460000, cache_read_tokens: 0, output_tokens: 800 }),
        JSON.stringify({ step_index: 51, type: "CHECKPOINT", status: "DONE", input_tokens: 468000, cache_read_tokens: 0, output_tokens: 6000, content: "summary" }),
      ];
      for (let i = 0; i < 10; i++) {
        bigLines.push(JSON.stringify({ step_index: 52 + i, type: "TOOL_RESPONSE", status: "DONE", content: "t".repeat(9000) }));
      }
      fs.writeFileSync(bigTranscript, bigLines.join("\n") + "\n");
      const inspected = inspectTranscript(bigTranscript, null);
      assert.ok(inspected?.lastCheckpoint, ">64KB tool output after CHECKPOINT must still find lastCheckpoint");
      assert.equal(inspected.lastCheckpoint.stepIndex, 51);
      assert.equal(inspected.trailingChars, 90000);

      // 4. 连续两次 /rewind 必须保留首次 preTokens，不从中间回退值二次折算
      const doubleRewindFile = path.join(tmp, "double-rewind.jsonl");
      const doubleFooter = path.join(tmp, "double-rewind-footer");
      const step20 = JSON.stringify({ step_index: 20, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 30000, cache_read_tokens: 0 });
      const step100 = JSON.stringify({ step_index: 100, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 150000, cache_read_tokens: 0 });
      const step200 = JSON.stringify({ step_index: 200, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 300000, cache_read_tokens: 0 });
      const doublePayload = {
        terminal_width: 110,
        model: { display_name: "Gemini 4 Neon" },
        transcript_path: doubleRewindFile,
        context_window: { context_window_size: 1048576, used_percentage: 60, current_usage: { input_tokens: 300000 } },
      };
      fs.writeFileSync(doubleRewindFile, [step20, step100, step200].join("\n") + "\n");
      assert.match(runScript([], JSON.stringify(doublePayload), envFor(doubleFooter)), /60%/);
      // 第一次 /rewind：200 -> 100 (150k / 300k * 60% = 30%)
      fs.writeFileSync(doubleRewindFile, [step20, step100].join("\n") + "\n");
      assert.match(runScript([], JSON.stringify(doublePayload), envFor(doubleFooter)), /30%/, "first rewind -> 30%");
      // 第二次连续 /rewind：100 -> 20 (30k / 300k * 60% = 6%，而非错误按 30k/150k*60%=12%)
      fs.writeFileSync(doubleRewindFile, step20 + "\n");
      assert.match(runScript([], JSON.stringify(doublePayload), envFor(doubleFooter)), / 6%/, "second consecutive rewind must preserve original preTokens (6%, not 12%)");

      // 也验证通过 --refresh-local 连续双 /rewind
      const localRewindFile = path.join(tmp, "local-double-rewind.jsonl");
      const localFooter = path.join(tmp, "local-double-rewind-footer");
      const localPayload = { ...doublePayload, transcript_path: localRewindFile };
      fs.writeFileSync(localRewindFile, [step20, step100, step200].join("\n") + "\n");
      assert.match(runScript([], JSON.stringify(localPayload), envFor(localFooter)), /60%/);
      fs.writeFileSync(localRewindFile, [step20, step100].join("\n") + "\n");
      runScript(["--refresh-local"], "", envFor(localFooter));
      assert.match(strip(fs.readFileSync(localFooter + ".renewed", "utf8")), /30%/);
      fs.writeFileSync(localRewindFile, step20 + "\n");
      runScript(["--refresh-local"], "", envFor(localFooter));
      assert.match(strip(fs.readFileSync(localFooter + ".renewed", "utf8")), / 6%/);

      // 5. reset_in_seconds <= 60s 抖动视为同一窗口，不误判为新周期
      const nowS = 1_800_000_000;
      const baseBucket = { remaining_fraction: 0.85, reset: nowS + 3600, observedAt: nowS };
      const jitterStale = { remaining_fraction: 0.92, reset: nowS + 3635, observedAt: nowS - 10 };
      const jitterLower = { remaining_fraction: 0.80, reset: nowS + 3635, observedAt: nowS + 1 };
      const newCycle = { remaining_fraction: 0.99, reset: nowS + 7200, observedAt: nowS + 1 };
      assert.equal(isNewerBucket(jitterStale, baseBucket, nowS), false, "<=60s reset jitter with higher stale fraction must not win");
      assert.equal(isNewerBucket(jitterLower, baseBucket, nowS), true, "<=60s reset jitter with lower fraction wins");
      assert.equal(isNewerBucket(newCycle, baseBucket, nowS), true, ">60s later reset is a genuinely new cycle");

      // 6. 显式 disabled 桶不得被共享缓存复活
      const disState = {
        terminal_width: 110,
        model: { display_name: "Gemini 4 Neon" },
        has_quota: true,
        native_quota_at: nowS,
        quota: {
          "gemini-5h": { remaining_fraction: 0.82, reset: nowS + 3600 },
          "gemini-weekly": { disabled: true },
        },
      };
      const disStore = {
        version: 2,
        buckets: {
          "gemini-5h": { remaining_fraction: 0.82, reset: nowS + 3600, observedAt: nowS, source: "native" },
          "gemini-weekly": { remaining_fraction: 0.91, reset: nowS + 86400, observedAt: nowS - 5, source: "native" },
        },
        lastNativeChangeAt: nowS,
        lastFetchAt: 0,
        nextAllowedFetchAt: 0,
        consecutiveFailures: 0,
        fetchHistory: [],
      };
      const disView = presentation(disState, disStore, nowS);
      assert.match(strip(disView.line), /5h 82%/);
      assert.doesNotMatch(strip(disView.line), /7d/, "explicitly disabled bucket must not revive from shared cache");

      // 端到端验证 disabled 桶跨会话与 --refresh-local 均不复活
      const disFileA = path.join(tmp, "dis-a", "footer");
      const disFileB = path.join(tmp, "dis-b", "footer");
      const futureIso = new Date(Date.now() + 7200_000).toISOString();
      runScript(
        [],
        JSON.stringify({
          terminal_width: 110,
          email: "disabled-test@example.com",
          model: { display_name: "Gemini 4 Neon" },
          quota: {
            "gemini-5h": { remaining_fraction: 0.8, reset_time: futureIso },
            "gemini-weekly": { remaining_fraction: 0.9, reset_time: futureIso },
          },
        }),
        envFor(disFileA),
      );
      const disOutB = runScript(
        [],
        JSON.stringify({
          terminal_width: 110,
          email: "disabled-test@example.com",
          model: { display_name: "Gemini 4 Neon" },
          quota: {
            "gemini-5h": { remaining_fraction: 0.8, reset_time: futureIso },
            "gemini-weekly": { disabled: true },
          },
        }),
        envFor(disFileB),
      );
      assert.match(disOutB, /5h 80%/);
      assert.doesNotMatch(disOutB, /7d/);
      runScript(["--refresh-local"], "", envFor(disFileB));
      const renewedLine = (fs.readFileSync(disFileB + ".renewed", "utf8").split("\n")[1] || "");
      assert.doesNotMatch(strip(renewedLine), /7d/);

      // 7. acquireLock 唯一 token 校验与陈旧锁回收
      const lockFile = path.join(tmp, "test.lock");
      const rel1 = acquireLock(lockFile);
      assert.ok(rel1, "initial lock acquire succeeds");
      assert.equal(acquireLock(lockFile), null, "active lock blocks second acquire");
      // 模拟陈旧锁并被新持有者回收，旧持有者 release 不得删除新持有者的锁
      const oldTime = new Date(Date.now() - 60_000);
      fs.utimesSync(lockFile, oldTime, oldTime);
      const rel2 = acquireLock(lockFile);
      assert.ok(rel2, "stale lock reclaimed");
      rel1();
      assert.ok(fs.existsSync(lockFile), "old owner release must not delete reclaimed lock");
      rel2();
      assert.ok(!fs.existsSync(lockFile), "current owner release removes lock");

      // 8. renew() 期间并发原生更新不被覆盖
      const concFile = path.join(tmp, "conc", "footer");
      runScript(
        [],
        JSON.stringify({
          terminal_width: 110,
          email: "conc@example.com",
          model: { display_name: "Gemini 4 Neon" },
          quota: { "gemini-5h": { remaining_fraction: 0.4, reset_time: "2020-01-01T00:00:00Z" } },
        }),
        envFor(concFile),
      );
      const concQuotaPath = fs.readFileSync(concFile, "utf8").split("\n")[7];
      const concStub = path.join(tmp, "usage-conc.mjs");
      fs.writeFileSync(
        concStub,
        `import fs from "node:fs";
const q = JSON.parse(fs.readFileSync(${JSON.stringify(concQuotaPath)}, "utf8"));
if (!q.lastFetchAt) process.exit(9);
q.buckets["3p-5h"] = { remaining_fraction: 0.55, reset: Math.floor(Date.now()/1000) + 3600, observedAt: Date.now()/1000 + 1, source: "native" };
fs.writeFileSync(${JSON.stringify(concQuotaPath)}, JSON.stringify(q));
console.log(JSON.stringify({command:{data:{groups:[{buckets:[{id:"gemini-5h",remaining_fraction:0.93,reset_time:new Date(Date.now()+7200_000).toISOString()}]}]}}}));`,
      );
      runScript(["--refresh-expired", process.execPath, concStub], "", envFor(concFile));
      const mergedStore = JSON.parse(fs.readFileSync(concQuotaPath, "utf8"));
      assert.equal(mergedStore.buckets["gemini-5h"]?.remaining_fraction, 0.93);
      assert.equal(mergedStore.buckets["3p-5h"]?.remaining_fraction, 0.55, "concurrent native update must survive renew()");

      // 9. 通过软链接调用 statusline.mjs 正常工作
      if (!win) {
        const linkPath = path.join(tmp, "statusline-link.mjs");
        fs.symlinkSync(script, linkPath);
        const symOut = runScript(
          [],
          JSON.stringify({ terminal_width: 100, model: { display_name: "Gemini" }, quota: { "gemini-5h": { remaining_fraction: 0.75 } } }),
          {},
          linkPath,
        );
        assert.match(symOut, /5h 75%/, "invoking statusline.mjs via symlink should execute CLI");
      }

      // 10. macOS agy-terminal 非交互命令与单横杠参数分流
      if (!win) {
        const agyTerminal = path.join(pluginRoot, "macos", "agy-terminal");
        const scriptSrc = fs.readFileSync(agyTerminal, "utf8");
        const fnMatch = scriptSrc.match(/is_interactive\(\) \{[\s\S]*?\n\}/);
        assert.ok(fnMatch, "is_interactive function found");
        const checkInteractive = (args) => {
          const r = spawnSync("/bin/bash", ["-c", fnMatch[0] + '\nis_interactive "$@"', "_", ...args], {
            env: cleanEnv(),
            timeout: 5000,
          });
          return r.status;
        };
        for (const nonInteractive of [
          ["login"],
          ["logout"],
          ["server"],
          ["server", "status"],
          ["--hub"],
          ["-hub"],
          ["--hub=true"],
          ["-hub=true"],
          ["--hub-port", "4400"],
          ["-hub-port", "4400"],
          ["--hub-port=4400"],
          ["-hub-port=4400"],
          ["-output-format", "json"],
          ["-settings"],
          ["-settings", "/tmp/a.json", "login"],
          ["-settings=/tmp/a.json", "logout"],
        ]) {
          assert.equal(checkInteractive(nonInteractive), 1, `expected non-interactive: ${nonInteractive.join(" ")}`);
        }
        for (const interactive of [
          [],
          ["--model", "gemini"],
          ["-model", "gemini"],
          ["-settings", "/tmp/custom.json"],
          ["-settings=/tmp/custom.json"],
          ["-settings", "usage"],
        ]) {
          assert.equal(checkInteractive(interactive), 0, `expected interactive: ${interactive.join(" ")}`);
        }

        // 真实 PTY 下验证非交互命令直接透传到 agy（不触发 copy-notice / tmux）
        const fakeBin = path.join(tmp, "bin");
        fs.mkdirSync(fakeBin, { recursive: true });
        fs.writeFileSync(path.join(fakeBin, "agy"), '#!/bin/sh\nprintf "PASSTHROUGH:%s\\n" "$*"\n', { mode: 0o755 });
        for (const args of [["login"], ["logout"], ["server", "status"], ["--hub"], ["-settings"]]) {
          const res = runInPty(
            agyTerminal,
            args,
            cleanEnv({ PATH: fakeBin + ":" + process.env.PATH, TERM: "xterm-256color" }),
            5000,
          );
          assert.equal(res.status, 0, [res.error, res.stderr, res.stdout].filter(Boolean).join("\n"));
          assert.ok(
            res.stdout.includes("PASSTHROUGH:" + args.join(" ")),
            `expected direct passthrough for ${args.join(" ")}, got: ${res.stdout}`,
          );
        }
      }
    } finally {
      removeTree(tmp);
    }
  });

  test("--serve 常驻 worker 模式：复用渲染、本地刷新、异常容错与 EOF 退出", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-sb-serve-"));
    const script = path.join(pluginRoot, "src", "statusline.mjs");
    const footer = path.join(tmp, "footer");
    const transcript = path.join(tmp, "transcript.jsonl");
    const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
    const overlayEnv = win
      ? { AGY_STATUS_BAR_WINDOWS_FILE: footer }
      : { AGY_STATUS_BAR_PTY: "1", AGY_STATUS_BAR_REFRESH: "1", AGY_STATUS_BAR_FILE: footer };

    try {
      const payload1 = JSON.stringify({
        terminal_width: 110,
        cycle_mode: "accept-edits",
        model: { display_name: "Gemini 4 Neon (XHigh)" },
        transcript_path: transcript,
        context_window: { context_window_size: 1048576, used_percentage: 42, current_usage: { input_tokens: 200000 } },
        quota: { "gemini-5h": { remaining_fraction: 0.85, reset_time: "2099-01-01T00:00:00Z" } },
      });
      const payload2 = JSON.stringify({
        terminal_width: 110,
        cycle_mode: "plan",
        model: { display_name: "Gemini 4 Neon (XHigh)" },
        transcript_path: transcript,
        context_window: { context_window_size: 1048576, used_percentage: 68, current_usage: { input_tokens: 340000 } },
        quota: { "gemini-5h": { remaining_fraction: 0.79, reset_time: "2099-01-01T00:00:00Z" } },
      });
      fs.writeFileSync(
        transcript,
        [
          JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content: "hi" }),
          JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", input_tokens: 200000, cache_read_tokens: 0 }),
        ].join("\n") + "\n",
      );

      const inputLines = [
        "R " + Buffer.from(payload1, "utf8").toString("base64"),
        "R " + Buffer.from("{bad-json", "utf8").toString("base64"),
        "L",
        "R " + Buffer.from(payload2, "utf8").toString("base64"),
      ].join("\n") + "\n";

      const r = spawnSync(process.execPath, [script, "--serve"], {
        encoding: "utf8",
        input: inputLines,
        env: cleanEnv({ HOME: tmp, USERPROFILE: tmp, AGY_STATUS_BAR_CACHE_DIR: path.join(tmp, "cache"), ...overlayEnv }),
        timeout: 30000,
      });
      assert.equal(r.status, 0, [r.error, r.stderr, r.stdout].filter(Boolean).join("\n"));
      const lines = r.stdout.trim().split(/\r?\n/);
      assert.equal(lines.length, 5, "READY + 4 responses");
      assert.equal(lines[0], "READY");
      assert.ok(lines[1].startsWith("OK "));
      const out1 = strip(Buffer.from(lines[1].slice(3), "base64").toString("utf8"));
      assert.match(out1, /accept-edits.*5h 85%.*42%/);
      assert.equal(lines[2], "ERR", "invalid payload returns ERR without killing worker");
      assert.equal(lines[3], "OK", "L refresh-local succeeds");
      assert.ok(fs.existsSync(footer + ".renewed"), "L writes footer.renewed");
      assert.ok(lines[4].startsWith("OK "), "worker continues serving after ERR");
      const out2 = strip(Buffer.from(lines[4].slice(3), "base64").toString("utf8"));
      assert.match(out2, /plan.*5h 79%.*68%/);
    } finally {
      removeTree(tmp);
    }
  });
});
