import test from 'node:test';
import assert from 'node:assert/strict';
import { extractAssistantText, extractErrorSummary, plainText } from '../src/redact.js';
import { createNotificationTracker, isSubagentSession } from '../src/events.js';
import { apply } from '../src/index.js';

test('plainText strips ANSI, Markdown, and redacts API keys, JWTs, and secret pairs', () => {
  const raw = '\x1b[31m## Error\x1b[0m calling `__init__` with sk-ant-1234567890abcdef1234 AIzaSyD1234567890abcdefghijk12345678901 AKIAIOSFODNN7EXAMPLE Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123456 and auth_token=supersecretvalue';
  const cleaned = plainText(raw, 400);
  assert.doesNotMatch(cleaned, /\x1b/);
  assert.match(cleaned, /__init__/);
  assert.doesNotMatch(cleaned, /sk-ant-/);
  assert.doesNotMatch(cleaned, /AIzaSyD/);
  assert.doesNotMatch(cleaned, /AKIAIOSFODNN7EXAMPLE/);
  assert.doesNotMatch(cleaned, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(cleaned, /supersecretvalue/);
  assert.match(cleaned, /\[REDACTED\]/);
});

test('extractAssistantText and extractErrorSummary parse structured blocks and trailing JSON', () => {
  assert.equal(
    extractAssistantText({ content: [{ type: 'text', text: '**Done** updating files.' }] }),
    'Done updating files.',
  );
  assert.equal(
    extractErrorSummary({ message: '500 {"error":{"message":"Rate limit exceeded"}} (request_id: req_1)' }),
    'Rate limit exceeded',
  );
});

test('tracker captures completed, error, blocked, and approval events while filtering subagents and aborts', () => {
  let clock = 1000;
  const tracker = createNotificationTracker({ bootId: 'boot-1', now: () => (clock += 10) });

  const mainSession = { id: 'sess-1', header: { title: 'Refactor Auth' } };
  const subSession = { id: 'sess-sub', header: { origin: 'subagent', delegationDepth: 1 } };
  assert.equal(isSubagentSession(mainSession), false);
  assert.equal(isSubagentSession(subSession), true);

  // Baseline read has no events and cursor 0.
  assert.deepEqual(tracker.readSince(null), {
    ok: true,
    bootId: 'boot-1',
    cursor: 0,
    events: [],
    resolvedApprovals: [],
  });

  // Subagent events are ignored.
  tracker.observe(subSession, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(tracker.cursor(), 0);

  // Main session turn completion captures last assistant message and session title.
  tracker.observe(mainSession, { type: 'session/title', data: { title: 'Auth Refactor' } });
  tracker.observe(mainSession, { type: 'turn/start', data: { turn: 1 } });
  tracker.observe(mainSession, { type: 'assistant/message', data: { content: 'All 12 tests now pass.' } });
  tracker.observe(mainSession, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });

  // Aborted turn is suppressed.
  tracker.observe(mainSession, { type: 'turn/start', data: { turn: 2 } });
  tracker.observe(mainSession, { type: 'assistant/message', data: { content: 'Partial...' } });
  tracker.observe(mainSession, { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted' } } });

  // Approval asked then decided.
  tracker.observe(mainSession, {
    type: 'approval/asked',
    data: { id: 'appr-1', toolName: 'bash', reason: 'Run npm publish' },
  });
  tracker.observe(mainSession, { type: 'approval/decided', data: { id: 'appr-1', outcome: 'allowed-once' } });

  // Error turn.
  tracker.observe(mainSession, {
    type: 'turn/end',
    data: { turn: 3, reason: { kind: 'error', message: 'Upstream 503 overloaded' } },
  });

  const delta = tracker.readSince('0');
  assert.equal(delta.events.length, 3);
  assert.equal(delta.events[0].kind, 'completed');
  assert.equal(delta.events[0].sessionTitle, 'Auth Refactor');
  assert.equal(delta.events[0].body, 'All 12 tests now pass.');
  assert.equal(delta.events[1].kind, 'approval');
  assert.equal(delta.events[1].toolName, 'bash');
  assert.equal(delta.events[2].kind, 'error');
  assert.equal(delta.events[2].body, 'Upstream 503 overloaded');
  assert.deepEqual(delta.resolvedApprovals, ['appr-1']);
});

test('host apply registers only the authenticated connection route and serves GET and HEAD', async () => {
  const routes = [];
  const handlers = new Map();
  let disposed = false;

  const ctx = {
    on(event, listener) {
      handlers.set(event, listener);
      return () => handlers.delete(event);
    },
    get() {
      return undefined;
    },
    effect(fn) {
      const cleanup = fn();
      return () => {
        disposed = true;
        cleanup?.();
      };
    },
    connection: {
      fetch: {
        register(route) {
          routes.push(route);
          return () => {};
        },
      },
    },
  };

  apply(ctx);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].path, '/api/desktop-notify/events');
  assert.deepEqual(routes[0].methods, ['GET', 'HEAD']);

  const headRes = await routes[0].fetch(new Request('http://localhost/api/desktop-notify/events', { method: 'HEAD' }));
  assert.equal(headRes.status, 200);

  const baselineRes = await routes[0].fetch(new Request('http://localhost/api/desktop-notify/events'));
  const baseline = await baselineRes.json();
  assert.equal(baseline.ok, true);
  assert.equal(baseline.cursor, 0);
  assert.deepEqual(baseline.events, []);

  const session = { id: 's-1', header: { title: 'Build Fix' } };
  handlers.get('session/event')(session, { type: 'assistant/message', data: { content: 'Fixed build error.' } });
  handlers.get('session/event')(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });

  const nextRes = await routes[0].fetch(new Request('http://localhost/api/desktop-notify/events?since=0'));
  const next = await nextRes.json();
  assert.equal(next.events.length, 1);
  assert.equal(next.events[0].body, 'Fixed build error.');
  assert.equal(disposed, false);
});
