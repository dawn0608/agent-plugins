/**
 * Event-driven notification controller for DeepSeek Harness Client.
 *
 * Trigger rules are fixed on the Host (aligned with Antigravity CLI and Claude Code):
 * reply completed, user question, plan review, and turn failure / limit.
 * Ordinary tool-permission prompts are intentionally ignored.
 */

const EVENTS_ROUTE = 'api/desktop-notify/events';
const SOUND_ROUTE = 'api/desktop-notify/sound';
const PLAY_SOUND_ROUTE = 'api/desktop-notify/sound/play';
const DEDUP_WINDOW_MS = 30000;
const DEDUP_LIMIT = 128;

const DEFAULT_SOUND_INFO = Object.freeze({
  available: false,
  streamable: false,
  hostPlayable: false,
});

function cleanInline(raw, maxChars = 240) {
  if (typeof raw !== 'string') return '';
  const text = raw.replace(/\s+/g, ' ').trim();
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}

function classifyPendingInteraction(item) {
  if (!item || typeof item !== 'object') return undefined;
  const rawKind = String(item.kind ?? '').toLowerCase();
  if (rawKind === 'plan-review' || rawKind.includes('plan')) return 'plan-review';
  // Ignore ordinary tool-permission approvals to match Antigravity & Claude Code.
  if (rawKind.includes('approval') || typeof item.toolName === 'string') return undefined;
  if (rawKind === 'question' || Array.isArray(item.questions)) return 'question';
  return undefined;
}

function extractPendingQuestionSummary(item) {
  const list = Array.isArray(item?.questions) ? item.questions : [];
  const count = Math.max(1, list.length);
  for (const q of list) {
    const candidate = q?.question ?? q?.prompt ?? q?.title ?? q?.header;
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      return { count, first: cleanInline(candidate, 200) };
    }
  }
  const single = item?.question ?? item?.prompt ?? item?.title ?? item?.summary;
  return { count, first: cleanInline(typeof single === 'string' ? single : '', 200) };
}

function extractPendingCallId(item) {
  const raw = item?.callId ?? item?.id ?? item?.questionId ?? item?.key;
  return raw === undefined || raw === null ? '' : String(raw);
}

export function createNotifyController({
  ctx,
  prefsStore,
  translate,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  NotificationImpl = globalThis.Notification,
  AudioImpl = globalThis.Audio,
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
  let soundInfo = DEFAULT_SOUND_INFO;

  const runningBySession = new Map();
  const seenPendingBySession = new Map();
  const recentTags = new Map();
  const recentHostQuestionAt = new Map();
  const openNotifications = new Map();
  const pendingFallbackQueue = [];
  const cleanups = [];
  const stateListeners = new Set();

  function emitState() {
    for (const listener of stateListeners) {
      try { listener(); } catch {}
    }
  }

  function updateSoundInfo(next) {
    if (!next || typeof next !== 'object') return;
    const normalized = Object.freeze({
      available: Boolean(next.available),
      streamable: Boolean(next.streamable),
      hostPlayable: Boolean(next.hostPlayable),
    });
    if (
      normalized.available === soundInfo.available
      && normalized.streamable === soundInfo.streamable
      && normalized.hostPlayable === soundInfo.hostPlayable
    ) {
      return;
    }
    soundInfo = normalized;
    emitState();
  }

  function getSessionsService() {
    return ctx?.get?.('sessions') ?? ctx?.sessions;
  }

  function getSessionTitle(sessionId, fallback = '', eventKind = 'completed') {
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
    if (eventKind === 'question') return translate('fallbackTitleQuestion');
    if (eventKind === 'plan-review') return translate('fallbackTitlePlan');
    if (eventKind === 'error' || eventKind === 'blocked') return translate('fallbackTitleError');
    return translate('fallbackTitleReply');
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

  function isLocalOrigin() {
    try {
      const loc = win?.location;
      if (!loc) return false;
      if (loc.protocol === 'dsh-app:') return true;
      const host = String(loc.hostname || '').toLowerCase();
      return host === 'localhost' || host === '127.0.0.1' || host === '::1';
    } catch {
      return false;
    }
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

  function formatNotification(event) {
    const title = getSessionTitle(event.sessionId, event.sessionTitle, event.kind);
    const bodyText = cleanInline(event.body ?? '', 240);
    switch (event.kind) {
      case 'error':
        return { title, body: bodyText || translate('bodyErrorFallback') };
      case 'blocked':
        return {
          title,
          body: bodyText || (event.reasonKind === 'max-tokens'
            ? translate('bodyMaxTokensFallback')
            : translate('bodyBlockedFallback')),
        };
      case 'plan-review':
        return { title, body: translate('bodyPlanReview') };
      case 'question': {
        const count = Math.max(1, Number(event.questionCount) || 1);
        if (bodyText !== '') {
          return {
            title,
            body: cleanInline(
              count > 1
                ? translate('bodyQuestionMany', { count, question: bodyText })
                : translate('bodyQuestionOne', { question: bodyText }),
              240,
            ),
          };
        }
        return { title, body: translate('bodyQuestionFallback', { count }) };
      }
      default:
        return { title, body: bodyText };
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

  async function playSharedSound() {
    if (!soundInfo.available) return false;
    if (soundInfo.streamable && typeof AudioImpl === 'function') {
      try {
        const audio = new AudioImpl(SOUND_ROUTE);
        const result = audio.play?.();
        if (result && typeof result.then === 'function') await result;
        return true;
      } catch {
        // Fall through to local Host playback (e.g. autoplay policy before interaction).
      }
    }
    if (soundInfo.hostPlayable && isLocalOrigin() && typeof fetchImpl === 'function') {
      try {
        const response = await fetchImpl(PLAY_SOUND_ROUTE, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'x-dsh-desktop-notify': '1' },
        });
        return Boolean(response?.ok);
      } catch {
        return false;
      }
    }
    return false;
  }

  function trackNotification(notification, event) {
    if (!notification || typeof notification !== 'object') return;
    const key = event.tag || `${event.sessionId || 'global'}:${now()}`;
    const existing = openNotifications.get(key);
    if (existing && existing !== notification) {
      try { existing.close?.(); } catch {}
    }
    openNotifications.set(key, notification);

    const release = () => {
      if (openNotifications.get(key) === notification) openNotifications.delete(key);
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
      if (!prefs.enabled) return false;
      if (prefs.onlyWhenBackground && isViewingSession(event.sessionId)) return false;
      if (wasRecentlyNotified(event.tag)) return false;
    }

    const permission = await ensurePermission();
    if (permission !== 'granted') return false;
    if (!active && !bypassDnd) return false;

    const { title, body } = event.title && event.body
      ? { title: event.title, body: event.body }
      : formatNotification(event);
    if (!body) return false;

    markNotified(event.tag);

    const useCustomSound = prefs.sound && soundInfo.available;
    let customPlayed = false;
    if (useCustomSound) {
      customPlayed = await playSharedSound();
    }

    try {
      const notification = new NotificationImpl(title, {
        body,
        tag: event.tag,
        // Avoid double sound when our shared custom sound already played.
        silent: !prefs.sound || customPlayed,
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
      const lastHost = recentHostQuestionAt.get(fallback.sessionId) ?? 0;
      if (now() - lastHost < 5000) continue;
      void dispatchEvent(fallback);
    }
  }

  async function pullHostEvents({ baseline = false } = {}) {
    if (!active && !baseline) return;
    if (typeof fetchImpl !== 'function') return;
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
        if (!payload || payload.ok !== true) return;

        updateSoundInfo(payload.sound);

        if (payload.bootId !== bootId) {
          bootId = payload.bootId;
          cursor = Number(payload.cursor) || 0;
          initialized = true;
          return;
        }

        cursor = Math.max(cursor ?? 0, Number(payload.cursor) || 0);
        initialized = true;

        if (active && !baseline && Array.isArray(payload.events)) {
          for (const event of payload.events) {
            if (event.kind === 'question' || event.kind === 'plan-review') {
              recentHostQuestionAt.set(event.sessionId, now());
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
      const callId = extractPendingCallId(item);
      const key = `${sessionId}:${kind}:${callId}`;
      if (seenPendingBySession.get(sessionId) === key) continue;
      seenPendingBySession.set(sessionId, key);
      shouldPull = true;
      const summary = kind === 'question' ? extractPendingQuestionSummary(item) : { count: 1, first: '' };
      pendingFallbackQueue.push({
        kind,
        sessionId,
        questionCount: summary.count,
        body: summary.first,
        tag: `dsh:question:${sessionId}:${callId || key}`,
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
        if (kind) seenPendingBySession.set(sessionId, `${sessionId}:${kind}:${extractPendingCallId(item)}`);
      }
    }

    const releaseList = getSessionsService()?.list?.subscribe?.(observeSessionsSnapshot);
    if (typeof releaseList === 'function') cleanups.push(releaseList);

    const releasePending = uiSession?.pendingInteractions?.subscribe?.(observePendingSnapshot);
    if (typeof releasePending === 'function') cleanups.push(releasePending);

    const existingStatus = ctx?.get?.('uiSession.sessionStatus') ?? uiSession?.sessionStatus;
    if (existingStatus && typeof existingStatus.subscribe === 'function') {
      const release = existingStatus.subscribe(observeSessionStatusSnapshot);
      if (typeof release === 'function') cleanups.push(release);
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
    pendingFallbackQueue.length = 0;
  }

  function permissionState() {
    if (typeof NotificationImpl !== 'function') return 'unsupported';
    return NotificationImpl.permission || 'default';
  }

  function soundState() {
    return soundInfo;
  }

  function subscribeState(listener) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }

  async function sendTest() {
    if (typeof NotificationImpl !== 'function') return { ok: false, reason: 'unsupported' };
    if (!initialized) await pullHostEvents({ baseline: true });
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
    soundState,
    subscribeState,
    sendTest,
  };
}
