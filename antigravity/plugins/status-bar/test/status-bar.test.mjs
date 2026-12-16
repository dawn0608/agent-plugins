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
    delete env.AGY_AUTH_ACCOUNT;
    delete env.AGY_AUTH_EMAIL;
    delete env.AGY_AUTH_HOME;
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

      // agy-auth 完整邮箱显示：左侧模式之后、额度之前；优先显示完整邮箱而非别名，且缓存刷新保留
      const authDir = path.join(base, "agy-auth");
      fs.mkdirSync(authDir, { recursive: true });
      fs.writeFileSync(
        path.join(authDir, "registry.json"),
        JSON.stringify({
          schema_version: 1,
          active_account_key: "main@example.com",
          accounts: [
            { account_key: "main@example.com", email: "main@example.com", alias: "main" },
            { account_key: "work@example.com", email: "work@example.com", alias: "work" },
          ],
        }),
      );
      const renderPlain = (obj, extra = {}) =>
        run(process.execPath, [script], JSON.stringify(obj), extra).replace(/\x1b\[[0-9;]*m/g, "");
      assert.match(
        renderPlain(sample),
        /default ‧ main@example\.com ‧ 5h 81% ‧ 7d 92%/,
        "reads global active account full email from agy-auth registry before quota",
      );
      assert.match(
        renderPlain(sample, {
          AGY_AUTH_ACCOUNT: "work",
          AGY_AUTH_EMAIL: "work@example.com",
        }),
        /default ‧ work@example\.com ‧ 5h 81% ‧ 7d 92%/,
        "isolated session env displays full email instead of alias",
      );
      assert.match(
        renderPlain(sample, {
          AGY_AUTH_ACCOUNT: "work",
        }),
        /default ‧ work@example\.com ‧ 5h 81% ‧ 7d 92%/,
        "resolves alias in AGY_AUTH_ACCOUNT back to full email via registry",
      );
      assert.match(
        renderPlain(
          { ...sample, terminal_width: 48 },
          { AGY_AUTH_EMAIL: "work@example.com" },
        ),
        /default ‧ work@example\.com\s+▬+ 72%/,
        "narrow terminal drops quota before dropping full email",
      );

      const cache = path.join(home, "footer");
      const overlayEnv = win
        ? { AGY_STATUS_BAR_WINDOWS_FILE: cache }
        : { AGY_STATUS_BAR_PTY: "1", AGY_STATUS_BAR_REFRESH: "1", AGY_STATUS_BAR_FILE: cache };
      sample.quota["gemini-5h"].reset_time = "2020-01-01T00:00:00Z";
      run(process.execPath, [script], JSON.stringify(sample), {
        ...overlayEnv,
        AGY_AUTH_ACCOUNT: "work",
        AGY_AUTH_EMAIL: "work@example.com",
      });
      assert.ok(fs.readFileSync(cache, "utf8").includes("…"));

      const stub = path.join(home, "usage.mjs");
      fs.writeFileSync(
        stub,
        'if (process.argv.slice(2).join(" ") !== "usage --json") process.exit(3);console.log(JSON.stringify({command:{data:{groups:[{buckets:[{id:"gemini-5h",remaining_fraction:.99}]}]}}}));',
      );
      run(process.execPath, [script, "--refresh-expired", process.execPath, stub], "", overlayEnv);
      assert.match(
        fs.readFileSync(cache + ".renewed", "utf8").replace(/\x1b\[[0-9;]*m/g, ""),
        /default ‧ work@example\.com ‧ 5h 99%.*7d 92%.*72%/,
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
});
