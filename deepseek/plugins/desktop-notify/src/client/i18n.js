/**
 * Bilingual client dictionary and translator for @dawn0608/dsh-desktop-notify.
 */

export const NS = 'desktop-notify';

const en = {
  appName: 'DeepSeek Harness',
  sectionTitle: 'Desktop notifications',
  sectionDesc: 'Receive native system alerts when a reply finishes, fails, or waits for your confirmation.',
  permGranted: 'Allowed',
  permDefault: 'Not requested',
  permDenied: 'Blocked',
  permUnsupported: 'Unsupported',
  testButton: 'Send test',
  testSent: 'Test notification sent.',
  testDenied: 'Notifications are blocked. Allow DeepSeek Harness in your system or browser settings.',
  testUnsupported: 'This environment does not support browser or desktop notifications.',
  testError: 'Failed to send test notification.',
  testTitle: 'DeepSeek Harness · Test notification',
  testBody: 'Desktop notifications are enabled and ready.',
  enableLabel: 'Enable desktop notifications',
  enableDesc: 'Master switch for all desktop alerts from this plugin.',
  backgroundLabel: 'Only when in background or another session',
  backgroundDesc: 'Stay quiet while you are actively viewing the same session.',
  soundLabel: 'Play notification sound',
  soundDesc: 'Use the default system alert sound when showing notifications.',
  onCompletedLabel: 'Reply completed',
  onCompletedDesc: 'Notify when an assistant turn finishes.',
  onInteractionLabel: 'Approval, question, or plan review',
  onInteractionDesc: 'Notify when a session pauses for your decision or input.',
  onErrorLabel: 'Task failed or blocked',
  onErrorDesc: 'Notify when a turn stops with an error or hits a limit.',
  titleCompleted: '{session} · Reply completed',
  titleError: '{session} · Task failed',
  titleBlocked: '{session} · Needs attention',
  titleApproval: '{session} · Approval required',
  titleQuestion: '{session} · Question for you',
  titlePlanReview: '{session} · Plan ready for review',
  bodyCompletedFallback: 'The current turn has finished.',
  bodyErrorFallback: 'The turn stopped with an error. Open the session to inspect details.',
  bodyBlockedFallback: 'The turn paused or reached its output limit.',
  bodyApprovalWithTool: 'Waiting for approval to run {tool}.',
  bodyApprovalFallback: 'Waiting for your approval to continue.',
  bodyQuestionFallback: 'DeepSeek Harness asked a question and is waiting for your reply.',
  bodyPlanReviewFallback: 'A plan is ready for your review and approval.',
  untitledSession: 'DeepSeek Harness',
};

const zh = {
  appName: 'DeepSeek Harness',
  sectionTitle: '桌面通知',
  sectionDesc: '在回复完成、等待审批、提问、计划确认或任务出错时发送系统通知。',
  permGranted: '已允许',
  permDefault: '待授权',
  permDenied: '已拒绝',
  permUnsupported: '不支持',
  testButton: '发送测试通知',
  testSent: '已发送测试通知。',
  testDenied: '通知权限已被拒绝，请在系统设置或浏览器设置中允许 DeepSeek Harness 通知。',
  testUnsupported: '当前环境不支持系统桌面通知。',
  testError: '测试通知发送失败。',
  testTitle: 'DeepSeek Harness · 测试通知',
  testBody: '桌面通知已就绪，点击通知可回到应用窗口。',
  enableLabel: '启用桌面通知',
  enableDesc: '所有桌面通知事件的总开关。',
  backgroundLabel: '仅在后台或非当前会话时通知',
  backgroundDesc: '当前窗口位于前台且正在查看同一会话时保持静音。',
  soundLabel: '播放提示音',
  soundDesc: '弹出通知时使用系统默认提示音。',
  onCompletedLabel: '回复完成',
  onCompletedDesc: '助手完成一轮回复后提醒。',
  onInteractionLabel: '等待审批、提问或计划确认',
  onInteractionDesc: '会话暂停等待你授权操作、回答问题或确认计划时提醒。',
  onErrorLabel: '任务出错或受阻',
  onErrorDesc: '回合发生错误或触发限制而中止时提醒。',
  titleCompleted: '{session} · 回复完成',
  titleError: '{session} · 任务出错',
  titleBlocked: '{session} · 需要处理',
  titleApproval: '{session} · 等待审批',
  titleQuestion: '{session} · 等待回答',
  titlePlanReview: '{session} · 计划待确认',
  bodyCompletedFallback: '本轮回复已完成。',
  bodyErrorFallback: '回合执行出错，点击查看详情。',
  bodyBlockedFallback: '回合已暂停或达到上限，请查看会话。',
  bodyApprovalWithTool: '等待确认执行工具 {tool}。',
  bodyApprovalFallback: '有待确认的操作请求，点击查看。',
  bodyQuestionFallback: '助手提出了问题，正在等待你的回复。',
  bodyPlanReviewFallback: '执行计划已就绪，等待你的审批确认。',
  untitledSession: 'DeepSeek Harness',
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
