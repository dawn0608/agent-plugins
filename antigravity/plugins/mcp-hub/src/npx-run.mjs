import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function withNodeBinInPath(
  env = process.env,
  execPath = process.execPath,
  delimiter = path.delimiter,
) {
  const win = delimiter === ";";
  const pathMod = win ? path.win32 : path.posix;
  const binDir = pathMod.dirname(execPath);
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") || "PATH";
  const current = env[pathKey] || "";
  const entries = current ? current.split(delimiter) : [];
  const norm = (entry) => (win ? entry.replace(/[\\/]+$/, "").toLowerCase() : entry);
  const target = norm(binDir);
  const rest = entries.filter((entry) => entry && norm(entry) !== target);
  if (entries[0] === binDir && rest.length === entries.length - 1) return { ...env };
  return {
    ...env,
    [pathKey]: [binDir, ...rest].join(delimiter),
  };
}

export function quoteWinCmd(arg) {
  const str = String(arg);
  if (str === "") return '""';
  if (!/[ \t"&|<>^()=;,!%]/.test(str)) return str;
  const escaped = str
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/, "$1$1")
    .replace(/%/g, "%%");
  return `"${escaped}"`;
}

export function resolveNpxLaunch(
  args,
  {
    platform = process.platform,
    execPath = process.execPath,
    env = process.env,
    exists = fs.existsSync,
    realpath = fs.realpathSync,
    comspec = env.ComSpec || "cmd.exe",
  } = {},
) {
  const win = platform === "win32";
  const pathMod = win ? path.win32 : path.posix;
  const binDir = pathMod.dirname(execPath);
  const dirs = [binDir];
  try {
    const realExec = realpath(execPath);
    const realDir = pathMod.dirname(realExec);
    if (realDir && !dirs.includes(realDir)) dirs.push(realDir);
  } catch {}

  const candidates = [];
  const addCandidate = (p) => {
    if (p && !candidates.includes(p)) candidates.push(p);
  };

  if (!win) {
    const localNpx = pathMod.join(binDir, "npx");
    if (exists(localNpx)) {
      try {
        const target = realpath(localNpx);
        if (/\.[cm]?js$/i.test(target) && exists(target)) {
          addCandidate(target);
        }
      } catch {}
    }
  }

  for (const dir of dirs) {
    addCandidate(pathMod.join(dir, "node_modules", "npm", "bin", "npx-cli.js"));
    addCandidate(pathMod.resolve(dir, "..", "lib", "node_modules", "npm", "bin", "npx-cli.js"));
    addCandidate(pathMod.resolve(dir, "..", "node_modules", "npm", "bin", "npx-cli.js"));
    if (win) {
      addCandidate(
        pathMod.resolve(dir, "..", "installation", "node_modules", "npm", "bin", "npx-cli.js"),
      );
      addCandidate(pathMod.resolve(dir, "..", "npm", "bin", "npx-cli.js"));
    }
  }

  if (win) {
    for (const envDir of [env.NVM_SYMLINK, env.FNM_MULTISHELL_PATH, env.VOLTA_HOME]) {
      if (!envDir) continue;
      addCandidate(pathMod.join(envDir, "node_modules", "npm", "bin", "npx-cli.js"));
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
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill(sig);
        } catch {}
      }
    });
  }

  child.on("error", (err) => {
    console.error("Failed to launch npx MCP server:", err.message);
    process.exit(1);
  });

  child.on("exit", (code, signal) => {
    if (signal) {
      process.removeAllListeners("SIGINT");
      process.removeAllListeners("SIGTERM");
      const exitCode = 128 + (os.constants.signals[signal] || 15);
      if (process.platform === "win32") {
        process.exit(exitCode);
      }
      try {
        process.kill(process.pid, signal);
      } catch {
        process.exit(exitCode);
      }
    } else {
      process.exit(code ?? 1);
    }
  });
}
