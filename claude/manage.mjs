import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  home,
  win,
  source,
  option,
  has,
  exists,
  read,
  json,
  atomic,
  locate,
  run,
  unpack,
  protect,
  supported,
  environmentReport,
  dry,
  remove,
  doctor,
  offline,
  checksum,
} from "./installer.mjs";

const cli = locate("claude");
const config = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
const settings = path.join(config, "settings.json"),
  plugins = path.join(config, "plugins");
const root = path.join(config, "dawn-plugins/notify");
const version = json(
  path.join(source, "plugins/notify/.claude-plugin/plugin.json"),
).version;
const dest = path.join(root, version);
const names = ["footer-status", "notify", "document-skills"].map(
  (n) => n + "@dawn-plugins",
);
const action = (...args) => run(cli, ["plugin", ...args]);
const marketplace = () => JSON.parse(action("marketplace", "list", "--json"));
const installed = () =>
  JSON.parse(action("list", "--json")).filter(
    (p) => !p.scope || p.scope === "user",
  );
const old = [
  "footer-status@dawn-mods",
  "document-skills@anthropic-agent-skills",
];
function legacy({ command, args }) {
  if (typeof command !== "string") return false;
  if (Array.isArray(args) && args.length) {
    if (!win || !/^python(?:3)?[.]exe$/i.test(path.win32.basename(command))) return false;
    const script = args.at(-1);
    const flags = args.slice(0, -1);
    return typeof script === "string" &&
      path.win32.normalize(script).toLowerCase() === path.join(config, "hooks", "notify-claude.py").toLowerCase() &&
      (!flags.length || (flags.length === 2 && flags[0] === "-X" && flags[1] === "utf8"));
  }
  const files = [
    "stop-notification.sh",
    "stop-notification.ps1",
    "stop-notification.py",
  ];
  const bases = [
    config,
    "~/.claude",
    "$HOME/.claude",
    "%USERPROFILE%/.claude",
    "$env:USERPROFILE/.claude",
  ];
  const clean = (s) => (win ? s.replaceAll("\\", "/").toLowerCase() : s);
  const m = command
    .trim()
    .match(
      /^(?:(?:\/bin\/(?:ba)?sh|(?:ba)?sh|powershell(?:\.exe)?\s+-File|python3?)\s+)?(?:"([^"]+)"|'([^']+)'|([^\s]+))$/i,
    );
  return (
    !!m &&
    bases.some((b) =>
      files.some(
        (f) => clean(m[1] || m[2] || m[3]) === clean(b + "/hooks/" + f),
      ),
    )
  );
}
function filter(settings) {
  let count = 0;
  for (const event of ["Stop", "StopFailure", "Notification", "PreToolUse"]) {
    const rules = settings.hooks?.[event];
    if (!Array.isArray(rules)) continue;
    const kept = [];
    for (const rule of rules) {
      if (!Array.isArray(rule?.hooks)) {
        kept.push(rule);
        continue;
      }
      const hooks = rule.hooks.filter(
        (h) => !(h.type === "command" && legacy(h)),
      );
      count += rule.hooks.length - hooks.length;
      if (hooks.length || !rule.hooks.length) kept.push({ ...rule, hooks });
    }
    if (kept.length) settings.hooks[event] = kept;
    else delete settings.hooks[event];
  }
  return count;
}
function main() {
  if (!supported(cli)) return;
  const loaded = installed();
  const markets = marketplace();
  const active = path.join(root, "active"),
    state = json(settings, {});
  if (doctor || dry) {
    console.log(
      JSON.stringify({
        ...environmentReport(),
        tool: "claude",
        version: run(cli, ["--version"]).trim(),
        platform: process.platform,
        gitBash: win
          ? Boolean(
              locate("bash") ||
                exists(
                  path.resolve(
                    path.dirname(locate("git") || "."),
                    "../bin/bash.exe",
                  ),
                ),
            )
          : undefined,
        plugins: loaded
          .filter((p) => [...names, ...old].includes(p.id))
          .map(({ id, enabled }) => ({ id, enabled })),
        legacyHooks: filter(state),
        notifyVersion: exists(active) ? read(active).trim() : null,
      }),
    );
    return;
  }
  if (!win && process.platform !== "darwin" && !remove)
    throw Error("通知安装包支持 macOS 与 Windows x64");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-notify-"));
  const localMarket = path.join(config, "dawn-plugins/marketplace");
  try {
    const payload = remove
      ? null
      : unpack(
          "claude-notify-" +
            (win ? "windows-x64.zip" : "macos-" + process.arch + ".tar.gz"),
          "claude-notify-v" + version,
          version,
          temp,
        );
    const backup = [
      settings,
      path.join(plugins, "installed_plugins.json"),
      path.join(plugins, "known_marketplaces.json"),
      root,
      localMarket,
      path.join(plugins, "marketplaces/dawn-plugins"),
      path.join(plugins, "cache/dawn-plugins"),
    ];
    for (const row of loaded.filter(
      (p) =>
        p.id === old[0] &&
        p.installPath?.startsWith(path.join(plugins, "cache") + path.sep),
    ))
      backup.push(row.installPath);
    protect(backup, () => {
      if (remove) {
        for (const id of names)
          if (loaded.some((p) => p.id === id))
            action("uninstall", "--keep-data", id);
        if (markets.some((m) => m.name === "dawn-plugins"))
          action("marketplace", "remove", "--scope", "user", "dawn-plugins");
        if (win)
          run("powershell.exe", [
            "-NoProfile",
            "-Command",
            "Remove-Item -LiteralPath 'HKCU:\\Software\\Classes\\AppUserModelId\\ClaudeCode.DawnNotify' -ErrorAction SilentlyContinue; exit 0",
          ]);
        fs.rmSync(root, { recursive: true, force: true });
        fs.rmSync(localMarket, { recursive: true, force: true });
        return;
      }
      const current = markets.find((m) => m.name === "dawn-plugins");
      const ref = option("--ref", "main");
      const local = !!offline;
      let target = "dawn0608/agent-plugins" + (ref === "main" ? "" : "#" + ref);
      if (local) {
        fs.mkdirSync(localMarket, { recursive: true });
        for (const sub of [".claude-plugin", "claude/plugins"]) {
          const folder = path.join(localMarket, sub);
          fs.rmSync(folder, { recursive: true, force: true });
          fs.cpSync(path.resolve(source, "..", sub), folder, {
            recursive: true,
            filter: (f) =>
              !["build", "dist", "node_modules", "types"].includes(
                path.basename(f),
              ),
          });
        }
        target = localMarket;
      }
      const same =
        current &&
        (local
          ? current.installLocation === localMarket
          : current.repo === "dawn0608/agent-plugins" &&
            (current.ref || "main") === ref);
      if (current && !same)
        action("marketplace", "remove", "--scope", "user", "dawn-plugins");
      if (!same)
        action(
          "marketplace",
          "add",
          target,
          ...(local ? [] : ["--sparse", ".claude-plugin", "claude"]),
        );
      else if (!local) action("marketplace", "update", "dawn-plugins");
      if (!exists(dest)) {
        fs.mkdirSync(root, { recursive: true });
        const stage = fs.mkdtempSync(path.join(root, ".stage-"));
        try {
          fs.cpSync(payload, stage, { recursive: true });
          fs.renameSync(stage, dest);
        } finally {
          fs.rmSync(stage, { recursive: true, force: true });
        }
      }
      for (const file of fs.readdirSync(payload, { recursive: true }))
        if (
          fs.statSync(path.join(payload, file)).isFile() &&
          checksum(path.join(payload, file)) !== checksum(path.join(dest, file))
        )
          throw Error("已安装的同版本文件与发布包不一致");
      if (win)
        run("powershell.exe", [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "RemoteSigned",
          "-File",
          path.join(dest, "notify.ps1"),
          "-Register",
          "-Icon",
          path.join(dest, "Claude.png"),
        ]);
      else
        run(
          "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
          ["-f", path.join(dest, "Claude Code.app")],
        );
      atomic(active, version + "\n");
      fs.rmSync(path.join(root, ".missing"), { force: true, recursive: true });
      const present = installed();
      for (const id of names) {
        const row = present.find((p) => p.id === id);
        action(row ? "update" : "install", id);
        if (row && !row.enabled) action("enable", id);
      }
      if (loaded.some((p) => p.id === old[1] && p.enabled))
        action("disable", old[1]);
      if (loaded.some((p) => p.id === old[0]))
        action("uninstall", "--keep-data", old[0]);
      const cfg = json(settings, {});
      const count = filter(cfg);
      if (count) atomic(settings, JSON.stringify(cfg, null, 2) + "\n");
      console.log(
        "已安装三个 Claude 插件，已移除旧通知 hook " + count + " 项。",
      );
    });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
main();
