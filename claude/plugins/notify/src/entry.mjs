import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { notice } from "./notice.mjs";

const dir = path.dirname(process.execPath);
const preview = process.argv.includes("--preview");
try {
  const result = await notice(JSON.parse(fs.readFileSync(0, "utf8")));
  if (preview) console.log(JSON.stringify(result));
  else if (result) {
    let exe,
      args = [],
      input = result;
    if (process.platform === "win32") {
      exe = "powershell.exe";
      args = [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "RemoteSigned",
        "-File",
        path.join(dir, "notify.ps1"),
        "-Icon",
        path.join(dir, "Claude.png"),
      ];
    } else {
      const contents = path.join(
        os.homedir(),
        "Applications",
        "Claude Code 通知助手.app",
        "Contents",
      );
      const legacy = path.join(contents, "Resources", "notify");
      if (
        fs.existsSync(legacy) &&
        fs
          .readFileSync(path.join(contents, "Info.plist"), "utf8")
          .includes("local.dawn.claudecode.notifier")
      ) {
        exe = legacy;
        input = { title: result.title, message: result.body };
      } else
        exe = path.join(dir, "Claude Code.app", "Contents", "MacOS", "Notify");
    }
    const sent = spawnSync(exe, args, {
      input: JSON.stringify(input),
      encoding: "utf8",
      windowsHide: true,
      timeout: 10000,
    });
    if (sent.status !== 0)
      console.error("Claude Code 通知未送达，请检查系统通知权限。");
  }
} catch (err) {
  console.error("无法处理 Claude Code 通知：" + err.name);
  if (preview) process.exitCode = 1;
}
