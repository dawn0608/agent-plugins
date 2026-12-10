import path from "node:path";

const group = "agy-footer-notifications";
const events = {
  Stop: null, PreToolUse: "ask_question", PostToolUse: "write_file|replace_file_content|multi_replace_file_content"
};

function owned(entry, home, win) {
  if (entry?.type !== "command" || typeof entry.command !== "string") return false;
  const normalize = s => win ? s.replaceAll("\\", "/").toLowerCase() : s;
  const cmd = normalize(entry.command.trim()), prefix = normalize(home);
  // Match whole invocations only. A compound shell command may contain user logic.
  const legacy = prefix + "/.gemini/config/hooks/notify-agy.py";
  const split = cmd.match(/^(?:"([^"]+)"|'([^']+)'|([^\s]+))\s+(?:(?:-b|-B|-3|-3\.\d+|-[xX]\s+utf8)\s+)*(?:"([^"]+)"|'([^']+)'|([^\s]+))$/);
  if (split && /^(?:py|pythonw?(?:3(?:\.\d+)?)?)(?:\.exe)?$/i.test(path.posix.basename(split[1] || split[2] || split[3]))) {
    const file = split[4] || split[5] || split[6];
    if ([legacy, ...["~", ...(win ? ["%userprofile%", "$env:userprofile"] : ["$HOME"])].map(k => k + "/.gemini/config/hooks/notify-agy.py")].includes(file)) return true;
  }
  const start = prefix + "/.gemini/antigravity-cli/footer-status/releases/";
  const end = win ? "/agy-render.exe" : "/agy-render";
  let bin = null;
  const m = cmd.match(/^(?:"([^"]+)"|'(.+)'|(\S+)) --notify$/);
  if (m) bin = m[1] || m[2] || m[3];
  else if (win) {
    const cd = cmd.match(/^cd \/d (.+) && agy-render\.exe --notify$/);
    if (cd) bin = cd[1].replace(/\^([&|<>^()])/g, "$1") + end;
  }
  return Boolean(bin && bin.startsWith(start) && bin.endsWith(end) && /^v\d+\.\d+\.\d+-(?:win32|darwin)-(?:arm64|x64)$/.test(bin.slice(start.length, -end.length)));
}

export function mergeHooks(config, command, home, win) {
  for (const [name, rules] of Object.entries(config)) {
    if (typeof rules !== "object" || !rules || Array.isArray(rules)) continue;
    for (const event of Object.keys(events)) {
      if (!Array.isArray(rules[event])) continue;
      const result = [];
      for (const rule of rules[event]) {
        if (owned(rule, home, win) || (name === group && rule?.command === command)) continue;
        if (!Array.isArray(rule?.hooks)) { result.push(rule); continue; }
        const kept = rule.hooks.filter(h => !owned(h, home, win) && !(name === group && h?.command === command));
        if (kept.length === rule.hooks.length) result.push(rule);
        else if (kept.length) result.push({...rule, hooks:kept});
      }
      if (result.length !== rules[event].length || result.some((v,i) => v !== rules[event][i])) {
        if (result.length) rules[event] = result;
        else delete rules[event];
      }
    }
    if (!Object.keys(rules).length && (name === group || name === "macos-notify" || name === "windows-notify")) delete config[name];
  }
  const rules = config[group] ??= {};
  if (Array.isArray(rules) || typeof rules !== "object") throw Error("通知 hook 配置组的格式无效。");
  for (const [event, matcher] of Object.entries(events)) {
    const hook = {type:"command", command, timeout:15};
    (rules[event] ??= []).push(matcher ? {matcher, hooks:[hook]} : hook);
  }
  return config;
}
