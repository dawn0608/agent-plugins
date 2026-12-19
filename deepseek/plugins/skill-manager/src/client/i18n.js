export const NS = 'skillManager';

export const DICTS = {
  en: {
    title: 'Skills',
    search: 'Search skills',
    builtin: 'Built-in skills',
    self: 'Self-authored skills',
    'third-party': 'Third-party skills',
    loading: 'Loading skills…',
    empty: 'No skills to display.',
    noMatch: 'No skills match your search.',
    openDetail: 'View {name}',
    back: 'Back to Skills',
    'origin-builtin': 'Built-in',
    'origin-self': 'Self-authored',
    'origin-third-party': 'Third-party',
    unknownOrigin: 'Origin unconfirmed',
    openRepository: 'Open original repository {repository}',
    preview: 'SKILL.md preview',
    loadingPreview: 'Loading SKILL.md…',
    retry: 'Retry',
    copy: 'Copy',
    copied: 'Copied',
    codeBlock: 'Code block',
    wrap: 'Wrap lines',
    unwrap: 'Stop wrapping lines',
    footnotes: 'Footnotes',
    invalid: 'The request is invalid.',
    conflict: 'The skill catalog changed. Wait for the list to refresh and try again.',
    'not-found': 'This skill could not be found.',
    'too-large': 'The request payload is too large.',
    unavailable: 'Could not read from or connect to Harness.',
    forbidden: 'This page does not have permission to perform the action.',
    internal: 'The operation failed. Check the Harness logs.',
    incomplete: 'The skill catalog is incomplete. This page will retry automatically.',
  },
  zh: {
    title: '技能',
    search: '搜索技能',
    builtin: '内置技能',
    self: '自建技能',
    'third-party': '第三方技能',
    loading: '正在加载技能…',
    empty: '暂无可显示的技能。',
    noMatch: '没有符合搜索条件的技能。',
    openDetail: '查看 {name}',
    back: '返回技能列表',
    'origin-builtin': '内置',
    'origin-self': '自建',
    'origin-third-party': '第三方',
    unknownOrigin: '归属待确认',
    openRepository: '查看原仓库 {repository}',
    preview: 'SKILL.md 预览',
    loadingPreview: '正在加载 SKILL.md…',
    retry: '重试',
    copy: '复制',
    copied: '已复制',
    codeBlock: '代码块',
    wrap: '自动换行',
    unwrap: '取消自动换行',
    footnotes: '脚注',
    invalid: '请求无效。',
    conflict: '技能列表已变化。请等待列表刷新后重试。',
    'not-found': '找不到此技能。',
    'too-large': '请求内容过大。',
    unavailable: '无法连接 Harness 或读取数据。',
    forbidden: '当前页面没有执行此操作的权限。',
    internal: '操作失败，请查看 Harness 日志。',
    incomplete: '技能列表不完整。页面会自动重试。',
  },
};

export function translateFrom(dict, key, params) {
  const template = Object.hasOwn(dict, key) ? dict[key] : DICTS.en.internal;
  return template.replace(/\{(\w+)\}/g, (match, name) => params?.[name] ?? match);
}

export function createTranslator(locale) {
  const translate = locale.bind(NS);
  return (key, params) => {
    const value = translate(key, params);
    if (typeof value === 'string' && value !== key && value !== NS + '.' + key) return value;
    const language = locale.getSnapshot().active?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
    return translateFrom(DICTS[language], key, params);
  };
}
