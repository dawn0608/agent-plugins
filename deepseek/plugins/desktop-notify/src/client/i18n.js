/**
 * Bilingual client dictionary and translator for @dawn0608/dsh-desktop-notify.
 */

export const NS = 'desktop-notify';

const en = {
  enableLabel: 'Desktop notifications',
  enableDesc: 'Automatically notify on completed replies, questions, plan approvals, and task failures.',
  backgroundLabel: 'Only in background or another session',
  backgroundDesc: 'Stay quiet while the window is focused on the same session.',
  soundLabel: 'Notification sound',
  soundDescShared: 'Plays the shared notification sound (aligned with Antigravity CLI and Claude Code).',
  soundDescDefault: 'Plays the default system notification sound.',
  permGranted: 'Allowed',
  permDefault: 'Not requested',
  permDenied: 'Blocked',
  permUnsupported: 'Unsupported',
  testButton: 'Send test',
  testSent: 'Test notification sent.',
  testDenied: 'Notifications are blocked. Allow DeepSeek Harness in your system or browser settings.',
  testUnsupported: 'This environment does not support desktop notifications.',
  testError: 'Failed to send test notification.',
  testTitle: 'DeepSeek Harness',
  testBody: 'Desktop notifications are enabled and ready.',
  fallbackTitleReply: 'Session reply',
  fallbackTitleQuestion: 'Input required',
  fallbackTitlePlan: 'Plan approval',
  fallbackTitleError: 'Task failed',
  bodyErrorFallback: 'API request failed without a server reason.',
  bodyMaxTokensFallback: 'Reached the maximum output token limit.',
  bodyBlockedFallback: 'The turn paused. Open the session to continue.',
  bodyQuestionOne: 'Needs answer: {question}',
  bodyQuestionMany: 'Needs answer ({count}): {question}',
  bodyQuestionFallback: 'Needs answer to {count} question(s).',
  bodyPlanReview: 'Plan is ready for your approval.',
};

const zh = {
  enableLabel: '桌面通知',
  enableDesc: '在回复完成、提问、计划审批或任务出错时自动发送系统通知。',
  backgroundLabel: '仅在后台或非当前会话时通知',
  backgroundDesc: '当前窗口位于前台且正在查看同一会话时保持静音。',
  soundLabel: '通知提示音',
  soundDescShared: '已自动匹配本机同款提示音（与 Antigravity CLI、Claude Code 一致）。',
  soundDescDefault: '使用系统默认通知提示音。',
  permGranted: '已允许',
  permDefault: '待授权',
  permDenied: '已拒绝',
  permUnsupported: '不支持',
  testButton: '发送测试通知',
  testSent: '已发送测试通知。',
  testDenied: '通知权限已被拒绝，请在系统设置或浏览器设置中允许 DeepSeek Harness 通知。',
  testUnsupported: '当前环境不支持系统桌面通知。',
  testError: '测试通知发送失败。',
  testTitle: 'DeepSeek Harness',
  testBody: '桌面通知已就绪，点击通知可回到应用窗口。',
  fallbackTitleReply: '会话回复',
  fallbackTitleQuestion: '需要你的输入',
  fallbackTitlePlan: '计划审批',
  fallbackTitleError: '任务出错',
  bodyErrorFallback: 'API 请求失败，服务端未提供原因。',
  bodyMaxTokensFallback: '已达到最大输出 token 数。',
  bodyBlockedFallback: '回合已暂停，请查看会话。',
  bodyQuestionOne: '需要回答：{question}',
  bodyQuestionMany: '需要回答（{count} 题）：{question}',
  bodyQuestionFallback: '需要回答 {count} 个问题。',
  bodyPlanReview: '计划已就绪，需要批准。',
};

export const DICTS = { en, zh };

export function format(template, params) {
  if (!params || typeof template !== 'string') return String(template ?? '');
  return template.replace(/\{(\w+)\}/g, (match, key) => (
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match
  ));
}

export function registerLocale(ctx) {
  if (!ctx?.locale || typeof ctx.locale.register !== 'function') return;
  ctx.effect(() => ctx.locale.register(NS, DICTS), 'desktop-notify: locale dictionaries');
}

export function createTranslator(ctx) {
  const bound = ctx?.locale && typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : undefined;
  return (key, params) => {
    if (typeof bound === 'function') {
      try {
        const resolved = bound(key, params);
        if (typeof resolved === 'string' && resolved !== key && resolved !== `${NS}.${key}`) {
          return format(resolved, params);
        }
      } catch {
        // Fall back to direct dictionary lookup.
      }
    }
    const active = String(ctx?.locale?.getSnapshot?.()?.active ?? '').toLowerCase();
    const dict = active.startsWith('zh') ? zh : en;
    const raw = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : en[key] ?? key;
    return format(raw, params);
  };
}
