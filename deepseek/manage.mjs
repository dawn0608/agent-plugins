import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  home,
  win,
  source,
  option,
  has,
  exists,
  json,
  locate,
  run,
  protect,
  supported,
  environmentReport,
  dry,
  remove,
  doctor,
  offline,
  validate,
} from "./installer.mjs";
const profile = option("--profile", "desktop");
if (!/^[\w-]+$/.test(profile)) throw Error("profile 名称无效");
const dir = path.join(
  process.env.DSH_HOME || path.join(home, ".dsh"),
  "profiles",
  profile,
);
const names = ["cost-overview", "mcp-manager", "skill-manager"];
const packages = names.map((n) =>
  json(path.join(source, "plugins", n, "package.json")),
);
function findCLI() {
  const cli = locate("dsh");
  if (cli) return { bin: cli, args: [] };
  if (!win) {
    const p =
      "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh";
    return exists(p) ? { bin: p, args: [] } : null;
  }
  const roots = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs"),
    process.env.ProgramFiles,
    process.env.LOCALAPPDATA,
  ].filter(Boolean);
  const dirs = roots.flatMap((base) =>
    ["DeepSeek Harness", "deepseek-harness", "DeepSeekHarness"].map((n) =>
      path.join(base, n),
    ),
  );
  for (const key of ["HKCU", "HKLM"]) {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Get-ItemProperty '" +
          key +
          ":\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object DisplayName -like '*DeepSeek*Harness*' | Select-Object -ExpandProperty InstallLocation -ErrorAction SilentlyContinue",
      ],
      { encoding: "utf8", windowsHide: true },
    );
    if (result.stdout)
      dirs.push(...result.stdout.trim().split(/\r?\n/).filter(Boolean));
  }
  for (const folder of dirs) {
    for (const filename of [
      "resources/runtime/cli/bin/dsh.exe",
      "resources/runtime/cli/bin/dsh.cmd",
    ]) {
      const p = path.join(folder, filename);
      if (exists(p)) return { bin: p, args: [] };
    }
    const exe = path.join(folder, "DeepSeek Harness.exe"),
      asar = path.join(folder, "resources/app.asar");
    if (exists(exe) && exists(asar))
      return {
        bin: exe,
        args: [
          "--expose-internals",
          path.join(
            asar,
            "dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js",
          ),
        ],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      };
  }
  return null;
}
function desktopRunning() {
  if (win)
    return /DeepSeek Harness\.exe/i.test(
      run("tasklist.exe", [
        "/FI",
        "IMAGENAME eq DeepSeek Harness.exe",
        "/FO",
        "CSV",
        "/NH",
      ]),
    );
  return (
    spawnSync("pgrep", [
      "-f",
      "^/Applications/DeepSeek Harness[.]app/Contents/MacOS/DeepSeek Harness( |$)",
    ]).status === 0
  );
}
function main() {
  const cli = findCLI();
  if (!supported(cli)) return;
  const call = (...args) =>
    run(cli.bin, [...cli.args, ...args], cli.env ? { env: cli.env } : {});
  const installed = (p) =>
    json(path.join(dir, "node_modules", p.name, "package.json"), {}).version;
  const busy = profile === "desktop" && desktopRunning();
  if (doctor || dry) {
    console.log(
      JSON.stringify({
        ...environmentReport(),
        tool: "dsh",
        version: call("--version").trim(),
        desktopRunning: busy,
        packages: packages.map((p) => ({
          name: p.name,
          version: installed(p) || null,
        })),
      }),
    );
    return;
  }
  if (busy) throw Error("请完全退出 DeepSeek Harness Desktop 后重试。");
  const changes = packages.filter((p) =>
    remove ? installed(p) : has("--force") || installed(p) !== p.version,
  );
  if (!changes.length) {
    console.log("插件状态已符合要求。");
    return;
  }
  const args = changes.map((p) => {
    if (remove) return p.name;
    if (!offline) return p.name + "@" + p.version;
    const file = path.resolve(
      offline,
      p.name.slice(1).replace("/", "-") + "-" + p.version + ".tgz",
    );
    validate(file);
    return file;
  });
  protect([dir], () => {
    call("plugin", "--profile", profile, remove ? "remove" : "add", ...args);
    for (const p of changes)
      if (remove ? installed(p) : installed(p) !== p.version)
        throw Error("profile 版本核对失败 " + p.name);
    if (!remove)
      run(process.execPath, [
        path.join(source, "scripts/check-profile.mjs"),
        dir,
      ]);
    console.log("DeepSeek profile 核验通过。");
  });
}
main();
