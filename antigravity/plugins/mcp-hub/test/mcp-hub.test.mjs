import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveNpxLaunch, withNodeBinInPath } from "../src/npx-run.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(pluginRoot, "src", "npx-run.mjs");

describe("Antigravity mcp-hub", () => {
  test("mcp_config.json 包含预期通用 MCP、满足名称长度约束且无本机硬编码路径", () => {
    const plugin = JSON.parse(fs.readFileSync(path.join(pluginRoot, "plugin.json"), "utf8"));
    const config = JSON.parse(fs.readFileSync(path.join(pluginRoot, "mcp_config.json"), "utf8"));
    const servers = config.mcpServers;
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

  test("npx-run 正确解析 macOS 与 Windows 下的 npx-cli 与回退命令", () => {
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
    });
    assert.equal(winLaunch.command, "C:\\Program Files\\nodejs\\node.exe");
    assert.deepEqual(winLaunch.args, [
      "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js",
      "-y",
      "demo@1.0.0",
    ]);

    const winFallback = resolveNpxLaunch(["-y", "demo@1.0.0"], {
      platform: "win32",
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      exists: (p) => p === "C:\\Program Files\\nodejs\\npx.cmd",
      comspec: "C:\\Windows\\System32\\cmd.exe",
    });
    assert.equal(winFallback.command, "C:\\Windows\\System32\\cmd.exe");
    assert.equal(winFallback.windowsVerbatimArguments, true);
    assert.match(winFallback.args[3], /"C:\\Program Files\\nodejs\\npx\.cmd" -y demo@1\.0\.0/);

    const env = withNodeBinInPath({ Path: "C:\\Windows\\System32" }, "C:\\Node\\node.exe", ";");
    assert.equal(env.Path, "C:\\Node;C:\\Windows\\System32");
  });

  test("npx-run CLI 可在当前环境调用 npx 并拒绝空参数", () => {
    const empty = spawnSync(process.execPath, [runner], { encoding: "utf8", timeout: 10000 });
    assert.equal(empty.status, 2);

    const ver = spawnSync(process.execPath, [runner, "--version"], {
      encoding: "utf8",
      timeout: 15000,
    });
    assert.equal(ver.status, 0, [ver.error, ver.stdout, ver.stderr].filter(Boolean).join("\n"));
    assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+/);
  });
});
