import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { quoteWinCmd, resolveNpxLaunch, withNodeBinInPath } from "../src/npx-run.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(pluginRoot, "src", "npx-run.mjs");

describe("Antigravity mcp-hub", () => {
  test("mcp_config.json 包含预期通用 MCP、满足名称长度约束且无本机硬编码路径", () => {
    const plugin = JSON.parse(fs.readFileSync(path.join(pluginRoot, "plugin.json"), "utf8"));
    const config = JSON.parse(fs.readFileSync(path.join(pluginRoot, "mcp_config.json"), "utf8"));
    const servers = config.mcpServers;
    assert.ok(plugin.logo && fs.existsSync(path.join(pluginRoot, plugin.logo)));
    assert.deepEqual(Object.keys(servers).sort(), ["langchain", "langchain-ref", "wechat-api"]);
    assert.equal(servers.langchain.url, "https://docs.langchain.com/mcp");
    assert.equal(servers["langchain-ref"].url, "https://reference.langchain.com/mcp");
    assert.equal(servers["wechat-api"].command, "node");
    assert.equal(servers["wechat-api"].args[0], "${PLUGIN_ROOT}/src/npx-run.mjs");
    assert.ok(!JSON.stringify(config).includes("/opt/homebrew"));
    // Antigravity 工具名前缀 mcp_<plugin>_<server>_ 与工具名合计不得超过 64 字符
    assert.ok(`mcp_${plugin.name}_langchain_query_docs_filesystem_docs_by_lang_chain`.length <= 64);
    assert.ok(`mcp_${plugin.name}_wechat-api_read_project_oas_ref_resources`.length <= 64);
  });

  test("npx-run 正确解析 macOS 与 Windows 下的 npx-cli、常见版本管理器布局与回退命令", () => {
    const macLaunch = resolveNpxLaunch(["-y", "demo@1.0.0"], {
      platform: "darwin",
      execPath: "/opt/homebrew/opt/node@24/bin/node",
      exists: (p) => p === "/opt/homebrew/opt/node@24/lib/node_modules/npm/bin/npx-cli.js",
    });
    assert.equal(macLaunch.command, "/opt/homebrew/opt/node@24/bin/node");
    assert.deepEqual(macLaunch.args, [
      "/opt/homebrew/opt/node@24/lib/node_modules/npm/bin/npx-cli.js",
      "-y",
      "demo@1.0.0",
    ]);

    const winLaunch = resolveNpxLaunch(["-y", "demo@1.0.0"], {
      platform: "win32",
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      exists: (p) => p === "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js",
      env: {},
    });
    assert.equal(winLaunch.command, "C:\\Program Files\\nodejs\\node.exe");
    assert.deepEqual(winLaunch.args, [
      "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js",
      "-y",
      "demo@1.0.0",
    ]);

    // nvm-windows / fnm 符号链接或目录偏移场景
    const winRealpathLaunch = resolveNpxLaunch(["-y", "demo@1.0.0"], {
      platform: "win32",
      execPath: "C:\\nvm4w\\nodejs\\node.exe",
      realpath: () => "C:\\Users\\dev\\AppData\\Roaming\\nvm\\v22.14.0\\node.exe",
      exists: (p) =>
        p === "C:\\Users\\dev\\AppData\\Roaming\\nvm\\v22.14.0\\node_modules\\npm\\bin\\npx-cli.js",
      env: {},
    });
    assert.equal(winRealpathLaunch.command, "C:\\nvm4w\\nodejs\\node.exe");
    assert.equal(
      winRealpathLaunch.args[0],
      "C:\\Users\\dev\\AppData\\Roaming\\nvm\\v22.14.0\\node_modules\\npm\\bin\\npx-cli.js",
    );

    const winFnmLaunch = resolveNpxLaunch(["-y", "demo@1.0.0"], {
      platform: "win32",
      execPath: "C:\\fnm\\shims\\node.exe",
      realpath: () => {
        throw new Error("ENOENT");
      },
      exists: (p) =>
        p === "C:\\fnm\\multishell\\1234\\node_modules\\npm\\bin\\npx-cli.js",
      env: { FNM_MULTISHELL_PATH: "C:\\fnm\\multishell\\1234" },
    });
    assert.equal(
      winFnmLaunch.args[0],
      "C:\\fnm\\multishell\\1234\\node_modules\\npm\\bin\\npx-cli.js",
    );

    const winParentNodeModules = resolveNpxLaunch(["-y", "demo@1.0.0"], {
      platform: "win32",
      execPath: "C:\\Volta\\tools\\node\\bin\\node.exe",
      realpath: () => {
        throw new Error("ENOENT");
      },
      exists: (p) => p === "C:\\Volta\\tools\\node\\node_modules\\npm\\bin\\npx-cli.js",
      env: {},
    });
    assert.equal(
      winParentNodeModules.args[0],
      "C:\\Volta\\tools\\node\\node_modules\\npm\\bin\\npx-cli.js",
    );

    const winFallback = resolveNpxLaunch(["-y", "demo@1.0.0", "--site-id=4425884"], {
      platform: "win32",
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      realpath: () => {
        throw new Error("ENOENT");
      },
      exists: (p) => p === "C:\\Program Files\\nodejs\\npx.cmd",
      comspec: "C:\\Windows\\System32\\cmd.exe",
      env: {},
    });
    assert.equal(winFallback.command, "C:\\Windows\\System32\\cmd.exe");
    assert.equal(winFallback.windowsVerbatimArguments, true);
    assert.equal(
      winFallback.args[3],
      '"\"C:\\Program Files\\nodejs\\npx.cmd\" -y demo@1.0.0 \"--site-id=4425884\""',
    );
  });

  test("quoteWinCmd 正确处理等号、空串、环境变量百分号、空格、引号与尾随反斜杠", () => {
    assert.equal(quoteWinCmd("-y"), "-y");
    assert.equal(quoteWinCmd("demo@1.0.0"), "demo@1.0.0");
    assert.equal(quoteWinCmd(""), '""');
    assert.equal(quoteWinCmd("--site-id=4425884"), '"--site-id=4425884"');
    assert.equal(quoteWinCmd("%TEMP%"), '"%%TEMP%%"');
    assert.equal(quoteWinCmd("hello world"), '"hello world"');
    assert.equal(quoteWinCmd('say "hi"'), '"say \\"hi\\""');
    assert.equal(quoteWinCmd('a\\"b'), '"a\\\\\\"b"');
    assert.equal(quoteWinCmd("C:\\Program Files\\"), '"C:\\Program Files\\\\"');
    assert.equal(quoteWinCmd("a;b,c!d"), '"a;b,c!d"');
  });

  test("withNodeBinInPath 在 Windows 下大小写不敏感去重", () => {
    const basic = withNodeBinInPath({ Path: "C:\\Windows\\System32" }, "C:\\Node\\node.exe", ";");
    assert.equal(basic.Path, "C:\\Node;C:\\Windows\\System32");

    const dedupMiddle = withNodeBinInPath(
      { Path: "C:\\Windows\\System32;c:\\node;C:\\NODE\\" },
      "C:\\Node\\node.exe",
      ";",
    );
    assert.equal(dedupMiddle.Path, "C:\\Node;C:\\Windows\\System32");

    const dedupHead = withNodeBinInPath(
      { Path: "c:\\node;C:\\Windows\\System32;C:\\NODE" },
      "C:\\Node\\node.exe",
      ";",
    );
    assert.equal(dedupHead.Path, "C:\\Node;C:\\Windows\\System32");
  });

  test("npx-run CLI 可在当前环境调用 npx、拒绝空参数并在 SIGTERM 时迅速退出", async () => {
    const empty = spawnSync(process.execPath, [runner], { encoding: "utf8", timeout: 10000 });
    assert.equal(empty.status, 2);

    const ver = spawnSync(process.execPath, [runner, "--version"], {
      encoding: "utf8",
      timeout: 15000,
    });
    assert.equal(ver.status, 0, [ver.error, ver.stdout, ver.stderr].filter(Boolean).join("\n"));
    assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+/);

    const innerCmd =
      process.platform === "win32"
        ? 'node -e "console.log(\'READY\'); setTimeout(() => {}, 10000);"'
        : 'exec node -e "console.log(\'READY\'); setTimeout(() => {}, 10000);"';
    const child = spawn(process.execPath, [runner, "--no", "-c", innerCmd], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let sentAt = 0;
    let stderr = "";
    const exited = new Promise((resolve, reject) => {
      const guard = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
        reject(new Error("npx-run 未在预期时间内响应 SIGTERM 退出：" + stderr));
      }, 10000);
      child.stdout.on("data", (chunk) => {
        if (!sentAt && chunk.toString().includes("READY")) {
          sentAt = Date.now();
          child.kill("SIGTERM");
        }
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      child.on("error", (err) => {
        clearTimeout(guard);
        reject(err);
      });
      child.on("exit", (code, signal) => {
        clearTimeout(guard);
        resolve({ code, signal, elapsedMs: sentAt ? Date.now() - sentAt : -1 });
      });
    });

    const outcome = await exited;
    assert.ok(sentAt > 0, "子进程未能启动就绪：" + stderr);
    assert.ok(outcome.elapsedMs < 2000, `SIGTERM 后退出耗时过长：${outcome.elapsedMs}ms`);
    if (process.platform === "win32") {
      assert.notEqual(outcome.code, 0);
    } else {
      assert.equal(outcome.signal, "SIGTERM");
    }
  });
});
