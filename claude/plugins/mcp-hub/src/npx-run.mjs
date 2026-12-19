import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function withNodeBinInPath(
  env = process.env,
  execPath = process.execPath,
  delimiter = path.delimiter,
) {
  const pathMod = delimiter === ";" ? path.win32 : path.posix;
  const binDir = pathMod.dirname(execPath);
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") || "PATH";
  const current = env[pathKey] || "";
  const entries = current ? current.split(delimiter) : [];
  if (entries[0] === binDir) return { ...env };
  return {
    ...env,
    [pathKey]: [binDir, ...entries.filter((entry) => entry && entry !== binDir)].join(delimiter),
  };
}

function quoteWinCmd(arg) {
  return /[ \t"&|<>^()]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

export function resolveNpxLaunch(
  args,
  {
    platform = process.platform,
    execPath = process.execPath,
    exists = fs.existsSync,
    realpath = fs.realpathSync,
    comspec = process.env.ComSpec || "cmd.exe",
  } = {},
) {
  const win = platform === "win32";
  const pathMod = win ? path.win32 : path.posix;
  const binDir = pathMod.dirname(execPath);
  const candidates = [
    pathMod.join(binDir, "node_modules", "npm", "bin", "npx-cli.js"),
    pathMod.resolve(binDir, "..", "lib", "node_modules", "npm", "bin", "npx-cli.js"),
  ];

  if (!win) {
    const localNpx = pathMod.join(binDir, "npx");
    if (exists(localNpx)) {
      try {
        const target = realpath(localNpx);
        if (/\.[cm]?js$/i.test(target) && exists(target)) {
          candidates.unshift(target);
        }
      } catch {}
    }
  }

  for (const cli of candidates) {
    if (exists(cli)) {
      return { command: execPath, args: [cli, ...args], windowsVerbatimArguments: false };
    }
  }

  const localBin = pathMod.join(binDir, win ? "npx.cmd" : "npx");
  const fallback = exists(localBin) ? localBin : win ? "npx.cmd" : "npx";
  if (win) {
    return {
      command: comspec,
      args: ["/d", "/s", "/c", `"${[fallback, ...args].map(quoteWinCmd).join(" ")}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { command: fallback, args, windowsVerbatimArguments: false };
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isMain()) {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error("Usage: node npx-run.mjs <npx-args...>");
    process.exit(2);
  }

  const launch = resolveNpxLaunch(args);
  const child = spawn(launch.command, launch.args, {
    stdio: "inherit",
    env: withNodeBinInPath(),
    windowsHide: true,
    windowsVerbatimArguments: launch.windowsVerbatimArguments,
  });

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      if (!child.killed) child.kill(sig);
    });
  }

  child.on("error", (err) => {
    console.error("Failed to launch npx MCP server:", err.message);
    process.exit(1);
  });

  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 1);
    }
  });
}
