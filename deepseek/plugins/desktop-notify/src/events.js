/**
 * Pure Host-side event buffer and fixed notification policy aligned with
 * Antigravity CLI and Claude Code desktop-notify:
 *   1. Reply completed (`turn/end` completed with non-empty assistant reply)
 *   2. User question (`user-questions/request` non-plan-review)
 *   3. Plan approval (`user-questions/request` plan-review)
 *   4. Turn failed or hit a limit (`turn/end` error / max-tokens / blocked)
 *
 * Subagent sessions, user cancellations/interrupts, empty replies, and ordinary
 * tool permission prompts are silently ignored.
 */
import { randomUUID } from 'node:crypto';
import {
  extractErrorSummary,
  extractMessageText,
  extractQuestionSummary,
  plainText,
} from './redact.js';

const MAX_EVENTS = 64;
const MAX_SESSIONS = 128;

/** Subagent and delegated sessions are background work and should not spam notifications. */
export function isSubagentSession(session) {
  const header = session?.header;
  if (!header || typeof header !== 'object') return false;
  if (header.origin === 'subagent' || header.origin === 'side') return true;
  if (Number(header.delegationDepth) > 0) return true;
  return false;
}

export function isPlanReviewQuestions(questions) {
  if (!Array.isArray(questions)) return false;
  return questions.some(item => {
    const kind = String(item?.intent?.kind ?? item?.kind ?? '').toLowerCase();
    return kind === 'plan-review';
  });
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
  const sessions = new Map();

  function stateOf(sessionId, session) {
    let state = sessions.get(sessionId);
    if (state === undefined) {
      state = { title: '', firstPrompt: '', lastReply: '' };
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
      case 'user/message': {
        if (state.firstPrompt === '') {
          const text = extractMessageText(data, 80);
          if (text !== '') state.firstPrompt = text;
        }
        return undefined;
      }
      case 'turn/start': {
        state.lastReply = '';
        return undefined;
      }
      case 'assistant/message': {
        const summary = extractMessageText(data, 240);
        if (summary !== '') state.lastReply = summary;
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
        const sessionTitle = state.title || state.firstPrompt;

        if (reasonKind === 'error') {
          return pushEvent({
            kind: 'error',
            sessionId,
            sessionTitle,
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
            sessionTitle,
            turn,
            body: reasonKind === 'max-tokens' ? extractErrorSummary(reason) : (reply || extractErrorSummary(reason)),
            tag: `dsh:turn:${sessionId}:${turn}`,
          });
        }
        // Align with Antigravity & Claude Code: skip empty completed turns.
        if (reply === '') return undefined;
        return pushEvent({
          kind: 'completed',
          sessionId,
          sessionTitle,
          turn,
          body: reply,
          tag: `dsh:turn:${sessionId}:${turn}`,
        });
      }
      default:
        return undefined;
    }
  }

  function observeQuestion(request) {
    if (!request || typeof request !== 'object') return undefined;
    const session = request.agent?.session ?? request.session;
    if (isSubagentSession(session)) return undefined;
    const sessionId = typeof request.sessionId === 'string'
      ? request.sessionId
      : (typeof session?.id === 'string' ? session.id : '');
    if (sessionId === '') return undefined;

    const state = stateOf(sessionId, session);
    const sessionTitle = state.title || state.firstPrompt;
    const callId = typeof request.callId === 'string' ? request.callId : String(request.id ?? '');
    const questions = Array.isArray(request.questions) ? request.questions : [];
    const planReview = String(request.kind ?? '').toLowerCase() === 'plan-review'
      || isPlanReviewQuestions(questions);

    if (planReview) {
      return pushEvent({
        kind: 'plan-review',
        sessionId,
        sessionTitle,
        callId,
        body: '',
        tag: `dsh:question:${sessionId}:${callId || seq + 1}`,
      });
    }

    const { count, first } = extractQuestionSummary(questions);
    return pushEvent({
      kind: 'question',
      sessionId,
      sessionTitle,
      callId,
      questionCount: count,
      body: first,
      tag: `dsh:question:${sessionId}:${callId || seq + 1}`,
    });
  }

  function disposeSession(session) {
    const id = typeof session === 'string' ? session : session?.id;
    if (typeof id === 'string') sessions.delete(id);
  }

  function readSince(sinceParam, sound) {
    const base = { ok: true, bootId, cursor: seq, sound };
    if (sinceParam === null || sinceParam === undefined || sinceParam === '') {
      return { ...base, events: [] };
    }
    const parsed = Number(sinceParam);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      return { ...base, events: [] };
    }
    return {
      ...base,
      events: events.filter(entry => entry.seq > parsed),
    };
  }

  return {
    bootId,
    observe,
    observeQuestion,
    disposeSession,
    readSince,
    cursor: () => seq,
  };
}
