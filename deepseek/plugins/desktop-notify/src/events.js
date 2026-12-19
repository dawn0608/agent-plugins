/**
 * Pure Host-side event buffer and Session event classifier for desktop-notify.
 */
import { randomUUID } from 'node:crypto';
import { extractAssistantText, extractErrorSummary, plainText } from './redact.js';

const MAX_EVENTS = 64;
const MAX_RESOLVED = 64;
const MAX_SESSIONS = 128;

/** Subagent and delegated sessions are background work and should not spam notifications. */
export function isSubagentSession(session) {
  const header = session?.header;
  if (!header || typeof header !== 'object') return false;
  if (header.origin === 'subagent' || header.origin === 'side') return true;
  if (Number(header.delegationDepth) > 0) return true;
  return false;
}

function touchLru(map, key, value, limit) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function createNotificationTracker({ bootId = randomUUID(), now = () => Date.now(), resolveTitle } = {}) {
  let seq = 0;
  const events = [];
  const resolvedApprovals = [];
  const sessions = new Map();

  function stateOf(sessionId, session) {
    let state = sessions.get(sessionId);
    if (state === undefined) {
      state = { title: '', lastReply: '' };
    }
    if (state.title === '' && typeof session?.header?.title === 'string' && session.header.title.trim() !== '') {
      state.title = plainText(session.header.title, 80);
    }
    if (state.title === '' && typeof resolveTitle === 'function' && session) {
      const resolved = resolveTitle(session);
      if (typeof resolved === 'string' && resolved.trim() !== '') {
        state.title = plainText(resolved, 80);
      }
    }
    touchLru(sessions, sessionId, state, MAX_SESSIONS);
    return state;
  }

  function pushEvent(entry) {
    seq += 1;
    const record = { seq, createdAt: now(), ...entry };
    events.push(record);
    if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
    return record;
  }

  function pushResolved(approvalId) {
    if (typeof approvalId !== 'string' || approvalId === '') return;
    seq += 1;
    resolvedApprovals.push({ seq, id: approvalId });
    if (resolvedApprovals.length > MAX_RESOLVED) {
      resolvedApprovals.splice(0, resolvedApprovals.length - MAX_RESOLVED);
    }
  }

  function observe(session, event) {
    if (!session || typeof session.id !== 'string' || !event || typeof event !== 'object') return undefined;
    if (isSubagentSession(session)) return undefined;

    const sessionId = session.id;
    const state = stateOf(sessionId, session);
    const data = event.data && typeof event.data === 'object' ? event.data : {};

    switch (event.type) {
      case 'session/title': {
        const title = typeof data.title === 'string' ? plainText(data.title, 80) : '';
        if (title !== '') state.title = title;
        return undefined;
      }
      case 'turn/start': {
        state.lastReply = '';
        return undefined;
      }
      case 'assistant/message': {
        const summary = extractAssistantText(data);
        if (summary !== '') state.lastReply = summary;
        return undefined;
      }
      case 'approval/asked': {
        const approvalId = typeof data.id === 'string' ? data.id : String(data.callId ?? '');
        const toolName = typeof data.toolName === 'string' ? plainText(data.toolName, 60) : '';
        const reason = typeof data.reason === 'string' ? plainText(data.reason, 120) : '';
        return pushEvent({
          kind: 'approval',
          sessionId,
          sessionTitle: state.title,
          approvalId,
          toolName,
          body: reason,
          tag: `dsh:approval:${sessionId}:${approvalId || seq + 1}`,
        });
      }
      case 'approval/decided': {
        const approvalId = typeof data.id === 'string' ? data.id : String(data.requestId ?? '');
        pushResolved(approvalId);
        return undefined;
      }
      case 'turn/end': {
        const reason = data.reason && typeof data.reason === 'object' ? data.reason : {};
        const reasonKind = typeof reason.kind === 'string' ? reason.kind : 'completed';
        const turn = Number.isFinite(Number(data.turn)) ? Number(data.turn) : 0;

        // Suppress user-initiated cancellations, interrupts, and forks.
        if (reasonKind === 'aborted' || reasonKind === 'interrupted' || reasonKind === 'forked') {
          state.lastReply = '';
          return undefined;
        }

        const reply = state.lastReply;
        state.lastReply = '';

        if (reasonKind === 'error') {
          return pushEvent({
            kind: 'error',
            sessionId,
            sessionTitle: state.title,
            turn,
            body: extractErrorSummary(reason),
            tag: `dsh:turn:${sessionId}:${turn}`,
          });
        }
        if (reasonKind === 'blocked' || reasonKind === 'max-tokens') {
          return pushEvent({
            kind: 'blocked',
            reasonKind,
            sessionId,
            sessionTitle: state.title,
            turn,
            body: reply || extractErrorSummary(reason),
            tag: `dsh:turn:${sessionId}:${turn}`,
          });
        }
        return pushEvent({
          kind: 'completed',
          sessionId,
          sessionTitle: state.title,
          turn,
          body: reply,
          tag: `dsh:turn:${sessionId}:${turn}`,
        });
      }
      default:
        return undefined;
    }
  }

  function disposeSession(session) {
    const id = typeof session === 'string' ? session : session?.id;
    if (typeof id === 'string') sessions.delete(id);
  }

  function readSince(sinceParam) {
    if (sinceParam === null || sinceParam === undefined || sinceParam === '') {
      return { ok: true, bootId, cursor: seq, events: [], resolvedApprovals: [] };
    }
    const parsed = Number(sinceParam);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      return { ok: true, bootId, cursor: seq, events: [], resolvedApprovals: [] };
    }
    return {
      ok: true,
      bootId,
      cursor: seq,
      events: events.filter(entry => entry.seq > parsed),
      resolvedApprovals: resolvedApprovals.filter(entry => entry.seq > parsed).map(entry => entry.id),
    };
  }

  return {
    bootId,
    observe,
    disposeSession,
    readSince,
    cursor: () => seq,
  };
}
