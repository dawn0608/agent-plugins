/**
 * Event-driven notification controller for DeepSeek Harness Client.
 *
 * Zero idle polling: subscribes to Host-mirrored Session state changes
 * (`sessions.list`, `uiSession.pendingInteractions`, `uiSession.sessionStatus`,
 * and `remote['api-session/status']`) and fetches rich, redacted events from
 * `GET api/desktop-notify/events?since=<cursor>` only when state transitions occur.
 */

const EVENTS_ROUTE = 'api/desktop-notify/events';
const DEDUP_WINDOW_MS = 30000;
const DEDUP_LIMIT = 128;

function cleanInline(raw, maxChars = 140) {
  if (typeof raw !== 'string') return '';
  const text = raw.replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function classifyPendingInteraction(item) {
  if (!item || typeof item !== 'object') return undefined;
  const rawKind = String(item.kind ?? '').toLowerCase();
  if (rawKind.includes('plan')) return 'plan-review';
  if (rawKind.includes('approval') || typeof item.toolName === 'string') return 'approval';
  return 'question';
}

function extractPendingKey(sessionId, item, kind) {
  const id = item?.id ?? item?.requestId ?? item?.callId ?? item?.questionId ?? item?.toolName ?? '';
  return `${sessionId}:${kind}:${String(id)}`;
}

function extractPendingDetail(item) {
  if (!item || typeof item !== 'object') return '';
  const candidate = item.reason
    ?? item.prompt
    ?? item.question
    ?? item.title
    ?? item.summary
    ?? (Array.isArray(item.questions) ? item.questions[0]?.question ?? item.questions[0]?.header : undefined);
  return cleanInline(typeof candidate === 'string' ? candidate : '');
}

export function createNotifyController({
  ctx,
  prefsStore,
  translate,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  NotificationImpl = globalThis.Notification,
  doc = typeof document !== 'undefined' ? document : undefined,
  win = typeof window !== 'undefined' ? window : undefined,
  now = () => Date.now(),
}) {
  let active = false;
  let bootId;
  let cursor;
  let initialized = false;
  let inflight;
  let queuedPull = false;
  let pullController;

  const runningBySession = new Map();
  const seenPendingBySession = new Map();
  const recentTags = new Map();
  const recentHostApprovalAt = new Map();
  const openNotifications = new Map();
  const openByApprovalId = new Map();
  const pendingFallbackQueue = [];
  const cleanups = [];

  function getSessionsService() {
    return ctx?.get?.('sessions') ?? ctx?.sessions;
  }

  function getSessionTitle(sessionId, fallback = '') {
    if (typeof fallback === 'string' && fallback.trim() !== '') return cleanInline(fallback, 80);
    try {
      const list = getSessionsService()?.list?.getSnapshot?.();
      const row = list?.byId?.[sessionId];
      if (row && typeof row.title === 'string' && row.title.trim() !== '') {
        return cleanInline(row.title, 80);
      }
    } catch {
      // Optional sessions service.
    }
    return translate('untitledSession');
  }

  function currentMainViewSessionId() {
    try {
      const list = getSessionsService()?.list?.getSnapshot?.();
      const byId = list?.byId;
      if (!byId || typeof byId !== 'object') return undefined;
      const entry = Object.values(byId).find(row => (row?.retainedBy?.mainView ?? 0) > 0);
      return entry?.id;
    } catch {
      return undefined;
    }
  }

  function isViewingSession(sessionId) {
    if (!doc || !sessionId) return false;
    const visible = doc.visibilityState === 'visible';
    const focused = typeof doc.hasFocus === 'function' ? doc.hasFocus() : true;
    if (!visible || !focused) return false;
    return currentMainViewSessionId() === sessionId;
  }

  function pruneDedup() {
    const cutoff = now() - DEDUP_WINDOW_MS;
    for (const [tag, ts] of recentTags) {
      if (ts < cutoff) recentTags.delete(tag);
    }
    while (recentTags.size > DEDUP_LIMIT) {
      const oldest = recentTags.keys().next().value;
      if (oldest === undefined) break;
      recentTags.delete(oldest);
    }
  }

  function wasRecentlyNotified(tag) {
    if (!tag) return false;
    pruneDedup();
    const ts = recentTags.get(tag);
    return ts !== undefined && now() - ts < DEDUP_WINDOW_MS;
  }

  function markNotified(tag) {
    if (!tag) return;
    recentTags.set(tag, now());
    pruneDedup();
  }

  function shouldNotifyKind(prefs, kind) {
    if (!prefs.enabled) return false;
    if (kind === 'completed') return prefs.onCompleted;
    if (kind === 'error' || kind === 'blocked') return prefs.onError;
    if (kind === 'approval' || kind === 'question' || kind === 'plan-review') return prefs.onInteraction;
    return true;
  }

  function formatNotification(event) {
    const session = getSessionTitle(event.sessionId, event.sessionTitle);
    const bodyText = cleanInline(event.body ?? '');
    switch (event.kind) {
      case 'error':
        return {
          title: translate('titleError', { session }),
          body: bodyText || translate('bodyErrorFallback'),
        };
      case 'blocked':
        return {
          title: translate('titleBlocked', { session }),
          body: bodyText || translate('bodyBlockedFallback'),
        };
      case 'approval':
        return {
          title: translate('titleApproval', { session }),
          body: bodyText || (event.toolName
            ? translate('bodyApprovalWithTool', { tool: event.toolName })
            : translate('bodyApprovalFallback')),
        };
      case 'question':
        return {
          title: translate('titleQuestion', { session }),
          body: bodyText || translate('bodyQuestionFallback'),
        };
      case 'plan-review':
        return {
          title: translate('titlePlanReview', { session }),
          body: bodyText || translate('bodyPlanReviewFallback'),
        };
      default:
        return {
          title: translate('titleCompleted', { session }),
          body: bodyText || translate('bodyCompletedFallback'),
        };
    }
  }

  async function ensurePermission() {
    if (typeof NotificationImpl !== 'function') return 'unsupported';
    const current = NotificationImpl.permission;
    if (current === 'granted' || current === 'denied') return current;
    if (typeof NotificationImpl.requestPermission !== 'function') return 'denied';
    try {
      return await NotificationImpl.requestPermission();
    } catch {
      return 'denied';
    }
  }

  function trackNotification(notification, event) {
    if (!notification || typeof notification !== 'object') return;
    const key = event.tag || `${event.sessionId || 'global'}:${now()}`;
    const existing = openNotifications.get(key);
    if (existing && existing !== notification) {
      try { existing.close?.(); } catch {}
    }
    openNotifications.set(key, notification);
    if (event.approvalId) openByApprovalId.set(event.approvalId, notification);

    const release = () => {
      if (openNotifications.get(key) === notification) openNotifications.delete(key);
      if (event.approvalId && openByApprovalId.get(event.approvalId) === notification) {
        openByApprovalId.delete(event.approvalId);
      }
    };

    notification.onclose = release;
    notification.onerror = release;
    notification.onclick = () => {
      try { win?.focus?.(); } catch {}
      try {
        if (event.sessionId) {
          const workspace = ctx?.get?.('uiWorkspace') ?? ctx?.uiWorkspace;
          workspace?.openSession?.(event.sessionId);
        }
      } catch {
        // Session navigation is best-effort.
      }
      try { notification.close?.(); } catch {}
      release();
    };
  }

  function closeApprovalNotification(approvalId) {
    const handle = openByApprovalId.get(approvalId);
    if (!handle) return;
    openByApprovalId.delete(approvalId);
    try { handle.close?.(); } catch {}
  }

  function closeViewedSessionNotifications() {
    if (!doc || doc.visibilityState !== 'visible') return;
    if (typeof doc.hasFocus === 'function' && !doc.hasFocus()) return;
    const currentId = currentMainViewSessionId();
    if (!currentId) return;
    for (const [key, handle] of openNotifications) {
      if (key.includes(`:${currentId}:`)) {
        openNotifications.delete(key);
        try { handle.close?.(); } catch {}
      }
    }
  }

  async function dispatchEvent(event, { bypassDnd = false } = {}) {
    if (!active && !bypassDnd) return false;
    const prefs = prefsStore.getSnapshot();
    if (!bypassDnd) {
      if (!shouldNotifyKind(prefs, event.kind)) return false;
      if (prefs.onlyWhenBackground && isViewingSession(event.sessionId)) return false;
      if (wasRecentlyNotified(event.tag)) return false;
    }

    const permission = await ensurePermission();
    if (permission !== 'granted') return false;
    if (!active && !bypassDnd) return false;

    const { title, body } = event.title && event.body
      ? { title: event.title, body: event.body }
      : formatNotification(event);

    markNotified(event.tag);
    try {
      const notification = new NotificationImpl(title, {
        body,
        tag: event.tag,
        silent: !prefs.sound,
      });
      trackNotification(notification, event);
      return true;
    } catch {
      return false;
    }
  }

  function flushPendingFallbacks() {
    const items = pendingFallbackQueue.splice(0, pendingFallbackQueue.length);
    for (const fallback of items) {
      if (fallback.kind === 'approval') {
        const lastHost = recentHostApprovalAt.get(fallback.sessionId) ?? 0;
        if (now() - lastHost < 5000) continue;
      }
      void dispatchEvent(fallback);
    }
  }

  async function pullHostEvents({ baseline = false } = {}) {
    if (!active || typeof fetchImpl !== 'function') return;
    if (inflight !== undefined) {
      if (!baseline) queuedPull = true;
      return inflight;
    }

    const url = baseline || !initialized || cursor === undefined
      ? EVENTS_ROUTE
      : `${EVENTS_ROUTE}?since=${encodeURIComponent(String(cursor))}`;

    pullController = new AbortController();
    const signal = pullController.signal;

    inflight = (async () => {
      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          signal,
        });
        if (!response?.ok) return;
        const payload = await response.json();
        if (!active || !payload || payload.ok !== true) return;

        if (payload.bootId !== bootId) {
          bootId = payload.bootId;
          cursor = Number(payload.cursor) || 0;
          initialized = true;
          return;
        }

        cursor = Math.max(cursor ?? 0, Number(payload.cursor) || 0);
        initialized = true;

        const resolvedSet = new Set(Array.isArray(payload.resolvedApprovals) ? payload.resolvedApprovals : []);
        for (const approvalId of resolvedSet) closeApprovalNotification(approvalId);

        if (!baseline && Array.isArray(payload.events)) {
          for (const event of payload.events) {
            if (event.kind === 'approval') {
              recentHostApprovalAt.set(event.sessionId, now());
              if (event.approvalId && resolvedSet.has(event.approvalId)) continue;
            }
            await dispatchEvent(event);
          }
        }
      } catch {
        // Transport errors are silent; the next session state transition retries naturally.
      } finally {
        inflight = undefined;
        pullController = undefined;
        if (active) flushPendingFallbacks();
        if (active && queuedPull) {
          queuedPull = false;
          void pullHostEvents({ baseline: false });
        }
      }
    })();

    return inflight;
  }

  function observeSessionsSnapshot() {
    const list = getSessionsService()?.list?.getSnapshot?.();
    if (!list?.byId) return;
    let shouldPull = false;
    const seenIds = new Set();

    for (const [id, row] of Object.entries(list.byId)) {
      seenIds.add(id);
      const running = Boolean(row?.running);
      const previous = runningBySession.get(id);
      runningBySession.set(id, running);
      if (previous === true && running === false) shouldPull = true;
    }

    for (const id of runningBySession.keys()) {
      if (!seenIds.has(id)) runningBySession.delete(id);
    }

    closeViewedSessionNotifications();
    if (shouldPull) void pullHostEvents({ baseline: false });
  }

  function observePendingSnapshot() {
    const uiSession = ctx?.get?.('uiSession') ?? ctx?.uiSession;
    const pending = uiSession?.pendingInteractions?.getSnapshot?.();
    if (!(pending instanceof Map)) return;

    let shouldPull = false;
    for (const [sessionId, item] of pending.entries()) {
      const kind = classifyPendingInteraction(item);
      if (!kind) continue;
      const key = extractPendingKey(sessionId, item, kind);
      if (seenPendingBySession.get(sessionId) === key) continue;
      seenPendingBySession.set(sessionId, key);
      shouldPull = true;
      pendingFallbackQueue.push({
        kind,
        sessionId,
        toolName: typeof item?.toolName === 'string' ? cleanInline(item.toolName, 60) : '',
        body: extractPendingDetail(item),
        tag: `dsh:pending:${key}`,
      });
    }

    for (const sessionId of seenPendingBySession.keys()) {
      if (!pending.has(sessionId)) seenPendingBySession.delete(sessionId);
    }

    if (shouldPull) {
      if (typeof fetchImpl === 'function') {
        void pullHostEvents({ baseline: false });
      } else {
        flushPendingFallbacks();
      }
    }
  }

  function observeSessionStatusSnapshot() {
    const statusSvc = ctx?.get?.('uiSession.sessionStatus') ?? ctx?.get?.('uiSession')?.sessionStatus;
    const snapshot = statusSvc?.getSnapshot?.();
    if (!(snapshot instanceof Map)) return;

    let shouldPull = false;
    for (const [id, status] of snapshot.entries()) {
      const running = Boolean(status?.running);
      const previous = runningBySession.get(id);
      if (previous === true && running === false) shouldPull = true;
      runningBySession.set(id, running);
    }
    if (shouldPull) void pullHostEvents({ baseline: false });
  }

  function start() {
    if (active) return;
    active = true;

    // Seed baseline state without replaying historical notifications.
    const list = getSessionsService()?.list?.getSnapshot?.();
    if (list?.byId) {
      for (const [id, row] of Object.entries(list.byId)) {
        runningBySession.set(id, Boolean(row?.running));
      }
    }
    const uiSession = ctx?.get?.('uiSession') ?? ctx?.uiSession;
    const initialPending = uiSession?.pendingInteractions?.getSnapshot?.();
    if (initialPending instanceof Map) {
      for (const [sessionId, item] of initialPending.entries()) {
        const kind = classifyPendingInteraction(item);
        if (kind) seenPendingBySession.set(sessionId, extractPendingKey(sessionId, item, kind));
      }
    }

    const releaseList = getSessionsService()?.list?.subscribe?.(observeSessionsSnapshot);
    if (typeof releaseList === 'function') cleanups.push(releaseList);

    const releasePending = uiSession?.pendingInteractions?.subscribe?.(observePendingSnapshot);
    if (typeof releasePending === 'function') cleanups.push(releasePending);

    const attachStatusService = statusSvc => {
      if (!statusSvc || typeof statusSvc.subscribe !== 'function') return;
      const release = statusSvc.subscribe(observeSessionStatusSnapshot);
      if (typeof release === 'function') cleanups.push(release);
    };

    const existingStatus = ctx?.get?.('uiSession.sessionStatus') ?? uiSession?.sessionStatus;
    if (existingStatus) {
      attachStatusService(existingStatus);
    } else if (typeof ctx?.inject === 'function') {
      try {
        ctx.inject(['uiSession.sessionStatus'], subCtx => {
          const svc = subCtx.get('uiSession.sessionStatus');
          if (svc && typeof svc.subscribe === 'function') {
            subCtx.effect(() => svc.subscribe(observeSessionStatusSnapshot), 'desktop-notify: sessionStatus');
          }
        });
      } catch {
        // Optional delayed service injection.
      }
    }

    const remote = ctx?.get?.('remote') ?? ctx?.remote;
    if (remote && typeof remote.$on === 'function') {
      try {
        const releaseRemote = remote.$on('api-session/status', (sessionId, running) => {
          const previous = runningBySession.get(sessionId);
          runningBySession.set(sessionId, Boolean(running));
          if (previous === true && !running) void pullHostEvents({ baseline: false });
        });
        if (typeof releaseRemote === 'function') cleanups.push(releaseRemote);
      } catch {
        // Optional remote event subscription.
      }
    }

    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', closeViewedSessionNotifications);
      cleanups.push(() => doc.removeEventListener('visibilitychange', closeViewedSessionNotifications));
    }
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('focus', closeViewedSessionNotifications);
      cleanups.push(() => win.removeEventListener('focus', closeViewedSessionNotifications));
    }

    void pullHostEvents({ baseline: true });
  }

  function stop() {
    active = false;
    queuedPull = false;
    pullController?.abort();
    pullController = undefined;
    for (const release of cleanups.splice(0, cleanups.length)) {
      try { release(); } catch {}
    }
    for (const handle of openNotifications.values()) {
      try { handle.close?.(); } catch {}
    }
    openNotifications.clear();
    openByApprovalId.clear();
    pendingFallbackQueue.length = 0;
  }

  function permissionState() {
    if (typeof NotificationImpl !== 'function') return 'unsupported';
    return NotificationImpl.permission || 'default';
  }

  async function sendTest() {
    if (typeof NotificationImpl !== 'function') return { ok: false, reason: 'unsupported' };
    const permission = await ensurePermission();
    if (permission !== 'granted') return { ok: false, reason: 'denied' };
    const ok = await dispatchEvent({
      kind: 'test',
      title: translate('testTitle'),
      body: translate('testBody'),
      tag: `dsh:test:${now()}`,
    }, { bypassDnd: true });
    return ok ? { ok: true } : { ok: false, reason: 'error' };
  }

  return {
    start,
    stop,
    pullHostEvents,
    permissionState,
    sendTest,
  };
}
