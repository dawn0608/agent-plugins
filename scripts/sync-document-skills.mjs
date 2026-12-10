import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const check = args.includes("--check");
const scope = args.includes("--block")
  ? args[args.indexOf("--block") + 1]
  : undefined;
if (scope && !["claude", "antigravity"].includes(scope))
  throw Error("未知工具块");
const targets = (scope ? [scope] : ["claude", "antigravity"]).map((block) =>
  path.join(root, block, "plugins/document-skills"),
);
const recorded = (folder) =>
  JSON.parse(fs.readFileSync(path.join(folder, ".provenance.json"), "utf8"));
const ref = args.includes("--ref")
  ? args[args.indexOf("--ref") + 1]
  : check
    ? recorded(targets[0]).commit
    : "main";
if (ref !== "main" && !/^[a-f0-9]{40}$/.test(ref))
  throw Error("请指定完整上游提交");
const repo = "https://github.com/anthropics/skills.git";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "document-skills-"));
const git = (...args) =>
  execFileSync("git", ["-C", temp, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
function inventory(dir) {
  const result = {};
  function walk(current) {
    for (const name of fs.readdirSync(current).sort()) {
      const file = path.join(current, name);
      const st = fs.lstatSync(file);
      if (st.isDirectory()) walk(file);
      else if (st.isFile())
        result[path.relative(dir, file).split(path.sep).join("/")] = createHash(
          "sha256",
        )
          .update(fs.readFileSync(file))
          .digest("hex");
      else throw Error("技能副本包含非普通文件");
    }
  }
  walk(dir);
  return result;
}
try {
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("fetch", "--quiet", "--depth=1", repo, ref);
  const commit = git("rev-parse", "FETCH_HEAD").trim();
  const date = git("show", "-s", "--format=%cI", commit).trim();
  const names = ["docx", "pdf", "pptx", "xlsx"];
  git("checkout", "-q", commit, "--", ...names.map((n) => "skills/" + n));
  const source = path.join(temp, "skills");
  for (const f of fs.readdirSync(source, { recursive: true })) {
    if (path.basename(f) === "__pycache__")
      fs.rmSync(path.join(source, f), { recursive: true, force: true });
  }
  const files = inventory(source);
  const provenance = { repository: repo, commit, date, files };
  for (const target of targets) {
    const dest = path.join(target, "skills");
    if (check) {
      if (
        JSON.stringify(inventory(dest)) !== JSON.stringify(files) ||
        JSON.stringify(recorded(target)) !== JSON.stringify(provenance)
      )
        throw Error("上游与本地不一致：" + path.relative(root, target));
    } else {
      fs.mkdirSync(target, { recursive: true });
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(source, dest, { recursive: true });
      fs.writeFileSync(
        path.join(target, ".provenance.json"),
        JSON.stringify(provenance, null, 2) + "\n",
      );
    }
  }
  console.log(commit, Object.keys(files).length + " files per block");
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
