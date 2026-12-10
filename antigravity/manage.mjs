import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  home,
  win,
  source,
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
  has,
  checksum,
} from "./installer.mjs";
const cli = locate("agy");
const base = path.join(home, ".gemini"),
  config = path.join(base, "config"),
  agy = path.join(base, "antigravity-cli");
const root = path.join(agy, "footer-status"),
  active = path.join(root, "active-renderer");
const hooks = path.join(config, "hooks.json"),
  settings = path.join(agy, "settings.json");
const document = path.join(config, "plugins/document-skills"),
  version = "1.1.7";
const sourceDocs = path.join(source, "plugins/document-skills");
function shellFiles() {
  if (win) return [];
  const shell = path.basename(process.env.SHELL || "/bin/zsh");
  if (shell === "fish")
    return [
      path.join(
        process.env.XDG_CONFIG_HOME || path.join(home, ".config"),
        "fish/conf.d/agy-footer.fish",
      ),
    ];
  if (shell === "zsh")
    return [path.join(process.env.ZDOTDIR || home, ".zshrc")];
  if (shell === "bash")
    return [
      path.join(
        home,
        [".bash_profile", ".bash_login", ".profile"].find((n) =>
          exists(path.join(home, n)),
        ) || ".bash_profile",
      ),
      path.join(home, ".bashrc"),
    ];
  return [];
}
function matchesDocs() {
  const pinned = json(path.join(sourceDocs, ".provenance.json"));
  if (
    json(path.join(document, ".provenance.json"), {}).commit !== pinned.commit
  )
    return false;
  return Object.entries(pinned.files).every(
    ([f, hash]) =>
      exists(path.join(document, "skills", f)) &&
      checksum(path.join(document, "skills", f)) === hash,
  );
}
function main() {
  if (!supported(cli)) return;
  const list = () => JSON.parse(run(cli, ["plugin", "list", "--json"]));
  const installed = list().find((p) => p.name === "document-skills");
  const oldHooks = json(hooks, {}),
    group = oldHooks["agy-footer-notifications"] || {};
  if (doctor || dry) {
    console.log(
      JSON.stringify({
        ...environmentReport(),
        tool: "agy",
        version: run(cli, ["--version"]).trim(),
        footerVersion: exists(active)
          ? path.basename(path.dirname(read(active).trim()))
          : null,
        documentSkills: installed?.enabled || false,
        officialSkills: matchesDocs(),
        notificationGroups: Object.keys(oldHooks).filter((k) =>
          [
            "macos-notify",
            "windows-notify",
            "agy-footer-notifications",
          ].includes(k),
        ),
        stopHooks: group.Stop?.length || 0,
      }),
    );
    return;
  }
  if (process.platform !== "darwin" && !win)
    throw Error("状态栏支持 macOS 和 Windows");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "antigravity-install-"));
  try {
    const payload = remove
      ? null
      : unpack(
          "agy-footer-" +
            (win ? "windows-x64.zip" : "macos-" + process.arch + ".tar.gz"),
          "antigravity-footer-v" + version,
          version,
          temp,
        );
    const dest = path.join(
        root,
        "releases",
        "v" + version + "-" + process.platform + "-" + process.arch,
      ),
      renderer = win ? "agy-render.exe" : "agy-render";
    const shell = shellFiles();
    protect(
      [
        settings,
        hooks,
        document,
        path.join(config, "config.json"),
        active,
        path.join(root, "activate.sh"),
        path.join(root, "checkout.json"),
        dest,
        ...shell,
      ],
      () => {
        if (remove) {
          if (installed && exists(path.join(document, ".provenance.json")))
            run(cli, ["plugin", "uninstall", "document-skills"]);
          const cfg = json(settings, {}),
            h = json(hooks, {});
          const normalized = (v) =>
            win ? String(v).replaceAll("\\", "/").toLowerCase() : String(v);
          const ownRoot = normalized(root) + "/releases/";
          const isOwned = (value) =>
            typeof value === "string" && normalized(value).includes(ownRoot);
          if (
            isOwned(cfg.statusLine?.command) &&
            /(?:agy-render|StatusHost\.exe)['"]?$/i.test(cfg.statusLine.command)
          ) {
            for (const k of ["command", "enabled", "type"])
              delete cfg.statusLine[k];
            if (!Object.keys(cfg.statusLine).length) delete cfg.statusLine;
            atomic(settings, JSON.stringify(cfg, null, 2) + "\n");
          }
          if (h["agy-footer-notifications"]) {
            const group = h["agy-footer-notifications"];
            const owned = (v) =>
              isOwned(v?.command) && v.command.endsWith(" --notify");
            for (const [event, rules] of Object.entries(group))
              if (Array.isArray(rules)) {
                group[event] = rules
                  .filter((r) => !owned(r))
                  .map((r) =>
                    Array.isArray(r.hooks)
                      ? { ...r, hooks: r.hooks.filter((x) => !owned(x)) }
                      : r,
                  )
                  .filter((r) => !Array.isArray(r.hooks) || r.hooks.length);
                if (!group[event].length) delete group[event];
              }
            if (!Object.keys(group).length)
              delete h["agy-footer-notifications"];
            atomic(hooks, JSON.stringify(h, null, 2) + "\n");
          }
          for (const file of shell.filter(exists)) {
            const text = read(file);
            if (file.endsWith("agy-footer.fish")) {
              if (text.includes("footer-status/releases/")) fs.rmSync(file);
              continue;
            }
            const lines = text.split("\n"),
              i = lines.findIndex(
                (line) =>
                  line.includes("/footer-status/activate.sh") &&
                  line.startsWith("[ -r "),
              );
            if (i >= 0) {
              const from = i > 0 && lines[i - 1] === "# agy-footer" ? i - 1 : i;
              lines.splice(from, i - from + 1);
              atomic(file, lines.join("\n"));
            }
          }
          for (const f of [
            active,
            path.join(root, "activate.sh"),
            path.join(root, "checkout.json"),
            dest,
          ])
            fs.rmSync(f, { recursive: true, force: true });
          if (win)
            run("powershell.exe", [
              "-NoProfile",
              "-Command",
              "Remove-Item -LiteralPath 'HKCU:\\Software\\Classes\\AppUserModelId\\AntigravityCLI.AgyFooter' -ErrorAction SilentlyContinue; exit 0",
            ]);
          return;
        }
        run(path.join(payload, renderer), ["--install", payload]);
        if (!matchesDocs() || has("--force")) {
          if (installed) run(cli, ["plugin", "uninstall", "document-skills"]);
          run(cli, ["plugin", "install", sourceDocs]);
          if (!matchesDocs()) throw Error("安装后的文档技能校验失败");
        }
        if (!list().find((p) => p.name === "document-skills")?.enabled)
          run(cli, ["plugin", "enable", "document-skills"]);
        console.log("Antigravity 状态栏、通知和四项文档技能已就绪。");
      },
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
main();
