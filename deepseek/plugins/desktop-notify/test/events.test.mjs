import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { extractAssistantText, extractErrorSummary, extractQuestionSummary, plainText } from '../src/redact.js';
import { createNotificationTracker, isSubagentSession } from '../src/events.js';
import { createSoundPlayer, DEFAULT_LOCAL_SOUND, readSoundBytes, resolveSound, soundMetadata } from '../src/sound.js';
import { apply, Config, inject, name } from '../lib/index.js';

test('plainText strips ANSI, Markdown, preserves __init__, and redacts credentials', () => {
  const raw = '\x1b[31m## Error\x1b[0m calling `__init__` with sk-ant-1234567890abcdef1234 AIzaSyD1234567890abcdefghijk12345678901 AKIAIOSFODNN7EXAMPLE Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123456 and auth_token=supersecretvalue';
  const cleaned = plainText(raw, 400);
  assert.doesNotMatch(cleaned, /\x1b/);
  assert.match(cleaned, /__init__/);
  assert.doesNotMatch(cleaned, /sk-ant-/);
  assert.doesNotMatch(cleaned, /AIzaSyD/);
  assert.doesNotMatch(cleaned, /AKIAIOSFODNN7EXAMPLE/);
  assert.doesNotMatch(cleaned, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(cleaned, /supersecretvalue/);
  assert.match(cleaned, /\[已隐藏\]/);
});

test('extractAssistantText, extractQuestionSummary, and extractErrorSummary align with Antigravity & Claude Code', () => {
  assert.equal(
    extractAssistantText({ content: [{ type: 'text', text: '**Done** updating files.' }] }),
    'Done updating files.',
  );
  assert.deepEqual(
    extractQuestionSummary([{ question: 'Choose a database?' }, { question: 'Use SSL?' }]),
    { count: 2, first: 'Choose a database?' },
  );
  assert.equal(
    extractErrorSummary({ message: 'API Error: 429 {"error":{"message":"Too Many Requests"}} (request_id: r1)' }),
    'HTTP 429 · 请求频率超限',
  );
  assert.equal(
    extractErrorSummary({ message: '503 overloaded' }),
    'HTTP 503 · 服务过载',
  );
  // Prototype-safe lookup must not return Object.prototype methods.
  assert.equal(extractErrorSummary({ message: 'constructor' }), 'constructor');
});

test('tracker enforces fixed 4-event policy and ignores subagents, aborts, empty replies, and ordinary approvals', () => {
  let clock = 1000;
  const tracker = createNotificationTracker({ bootId: 'boot-1', now: () => (clock += 10) });

  const mainSession = { id: 'sess-1', header: {} };
  const subSession = { id: 'sess-sub', header: { origin: 'subagent', delegationDepth: 1 } };
  assert.equal(isSubagentSession(mainSession), false);
  assert.equal(isSubagentSession(subSession), true);

  // Baseline read has no events.
  assert.deepEqual(tracker.readSince(null, { available: false, streamable: false, hostPlayable: false }), {
    ok: true,
    bootId: 'boot-1',
    cursor: 0,
    sound: { available: false, streamable: false, hostPlayable: false },
    events: [],
  });

  // Subagent events are ignored.
  tracker.observe(subSession, { type: 'assistant/message', data: { content: 'Subagent done.' } });
  tracker.observe(subSession, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(tracker.cursor(), 0);

  // Ordinary tool approval prompts are ignored (matching Antigravity & Claude Code).
  tracker.observe(mainSession, { type: 'approval/asked', data: { id: 'appr-1', toolName: 'bash', reason: 'Run ls' } });
  assert.equal(tracker.cursor(), 0);

  // Empty completed turn is ignored.
  tracker.observe(mainSession, { type: 'user/message', data: { content: 'Fix auth token refresh' } });
  tracker.observe(mainSession, { type: 'turn/start', data: { turn: 1 } });
  tracker.observe(mainSession, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(tracker.cursor(), 0);

  // Non-empty completed turn falls back to first user prompt when no title exists yet.
  tracker.observe(mainSession, { type: 'turn/start', data: { turn: 2 } });
  tracker.observe(mainSession, { type: 'assistant/message', data: { content: 'All 12 tests now pass.' } });
  tracker.observe(mainSession, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });

  // Aborted turn is suppressed.
  tracker.observe(mainSession, { type: 'turn/start', data: { turn: 3 } });
  tracker.observe(mainSession, { type: 'assistant/message', data: { content: 'Partial...' } });
  tracker.observe(mainSession, { type: 'turn/end', data: { turn: 3, reason: { kind: 'aborted' } } });

  // User question and plan review via waterfall tap.
  tracker.observe(mainSession, { type: 'session/title', data: { title: 'Auth Refactor' } });
  tracker.observeQuestion({
    agent: { session: mainSession },
    callId: 'call-q1',
    questions: [{ id: 'q1', question: 'Keep legacy cookies?' }, { id: 'q2', question: 'Enable PKCE?' }],
  });
  tracker.observeQuestion({
    agent: { session: mainSession },
    callId: 'call-plan',
    questions: [{ id: 'p1', intent: { kind: 'plan-review' }, question: 'Approve plan?' }],
  });

  // Error turn.
  tracker.observe(mainSession, {
    type: 'turn/end',
    data: { turn: 4, reason: { kind: 'error', message: '503 Service Unavailable' } },
  });

  const delta = tracker.readSince('0', { available: true, streamable: true, hostPlayable: true });
  assert.equal(delta.events.length, 4);
  assert.equal(delta.events[0].kind, 'completed');
  assert.equal(delta.events[0].sessionTitle, 'Fix auth token refresh');
  assert.equal(delta.events[0].body, 'All 12 tests now pass.');
  assert.equal(delta.events[1].kind, 'question');
  assert.equal(delta.events[1].sessionTitle, 'Auth Refactor');
  assert.equal(delta.events[1].questionCount, 2);
  assert.equal(delta.events[1].body, 'Keep legacy cookies?');
  assert.equal(delta.events[2].kind, 'plan-review');
  assert.equal(delta.events[2].sessionTitle, 'Auth Refactor');
  assert.equal(delta.events[3].kind, 'error');
  assert.equal(delta.events[3].body, 'HTTP 503 · 服务暂时不可用');
});

test('sound resolution matches DESKTOP_NOTIFY_SOUND, macOS default, and afplay throttle', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-notify-sound-'));
  try {
    const wav = join(dir, 'custom.wav');
    const caf = join(dir, 'custom.caf');
    writeFileSync(wav, Buffer.from('RIFF0000WAVE'));
    writeFileSync(caf, Buffer.from('caff0000'));

    const foundWav = resolveSound({ env: { DESKTOP_NOTIFY_SOUND: wav }, platform: 'darwin' });
    assert.equal(foundWav.file, wav);
    assert.equal(foundWav.streamable, true);
    assert.equal(foundWav.hostPlayable, true);
    assert.deepEqual(soundMetadata(foundWav), { available: true, streamable: true, hostPlayable: true });
    assert.equal(readSoundBytes(foundWav).toString(), 'RIFF0000WAVE');

    const foundCaf = resolveSound({ env: { DESKTOP_NOTIFY_SOUND: caf }, platform: 'darwin' });
    assert.equal(foundCaf.streamable, false);
    assert.equal(foundCaf.hostPlayable, true);
    assert.equal(readSoundBytes(foundCaf), null);

    // Unsupported extension rejected.
    const bad = join(dir, 'sound.exe');
    writeFileSync(bad, Buffer.from('MZ'));
    assert.equal(resolveSound({ env: { DESKTOP_NOTIFY_SOUND: bad }, platform: 'darwin' }), null);

    // macOS default ChatGPT sound probe.
    const probed = [];
    const expectedDefault = resolve(DEFAULT_LOCAL_SOUND);
    const defaultFound = resolveSound({
      env: {},
      platform: 'darwin',
      exists: p => { probed.push(p); return p === expectedDefault; },
      stat: () => ({ isFile: () => true, size: 1024 }),
    });
    assert.equal(defaultFound.file, expectedDefault);
    assert.ok(probed.includes(expectedDefault));

    // afplay throttle avoids overlapping chimes within 250ms.
    let t = 1000;
    const spawned = [];
    const play = createSoundPlayer({
      resolveFn: () => foundWav,
      platform: 'darwin',
      now: () => t,
      spawnImpl: (bin, args) => {
        spawned.push([bin, args]);
        return { on() {}, unref() {} };
      },
    });
    assert.equal(play(), true);
    assert.equal(play(), true);
    assert.equal(spawned.length, 1);
    t += 300;
    assert.equal(play(), true);
    assert.equal(spawned.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('host apply exposes Loader exports, honors volatile Config.soundPath, uses getProjections, and enforces CSRF header on sound/play', async () => {
  const routes = new Map();
  const handlers = new Map();
  const dir = mkdtempSync(join(tmpdir(), 'dsh-notify-host-'));
  const wavEnv = join(dir, 'tone-env.wav');
  const wavCfg = join(dir, 'tone-cfg.wav');
  writeFileSync(wavEnv, Buffer.from('RIFF1234WAVE'));
  writeFileSync(wavCfg, Buffer.from('RIFF9999WAVE'));
  const prevEnv = process.env.DESKTOP_NOTIFY_SOUND;
  process.env.DESKTOP_NOTIFY_SOUND = wavEnv;
  let configuredSoundPath = '';

  try {
    assert.equal(name, 'desktop-notify');
    assert.deepEqual(inject, ['connection']);
    assert.equal(Reflect.get(Config, Symbol.for('schemastery')), true);

    const ctx = {
      on(event, listener) {
        handlers.set(event, listener);
        return () => handlers.delete(event);
      },
      get(serviceName) {
        if (serviceName === 'sessionProjections') {
          return {
            getProjections(_session, keys) {
              assert.deepEqual(keys, ['title']);
              return { values: { title: 'Projected Title' } };
            },
            snapshot() {
              assert.fail('must not call deprecated sessionProjections.snapshot');
            },
          };
        }
        return undefined;
      },
      effect(fn) {
        const cleanup = fn();
        return () => cleanup?.();
      },
      connection: {
        fetch: {
          register(route) {
            routes.set(route.path, route);
            return () => routes.delete(route.path);
          },
        },
      },
    };

    apply(ctx, { soundPath: { get: () => configuredSoundPath } });
    assert.deepEqual([...routes.keys()].sort(), [
      '/api/desktop-notify/events',
      '/api/desktop-notify/sound',
      '/api/desktop-notify/sound/play',
    ]);

    // Non-blocking user-questions waterfall tap returns next() result untouched.
    const nextResult = handlers.get('user-questions/request')(
      { agent: { session: { id: 's-1', header: {} } }, callId: 'c1', questions: [{ question: 'Deploy now?' }] },
      () => 'forwarded',
    );
    assert.equal(nextResult, 'forwarded');

    const evRes = await routes.get('/api/desktop-notify/events').fetch(
      new Request('http://localhost/api/desktop-notify/events?since=0'),
    );
    const evJson = await evRes.json();
    assert.equal(evJson.sound.available, true);
    assert.equal(evJson.events.length, 1);
    assert.equal(evJson.events[0].kind, 'question');
    assert.equal(evJson.events[0].sessionTitle, 'Projected Title');
    assert.equal(evJson.events[0].body, 'Deploy now?');

    let soundRes = await routes.get('/api/desktop-notify/sound').fetch(
      new Request('http://localhost/api/desktop-notify/sound'),
    );
    assert.equal(soundRes.status, 200);
    assert.equal(soundRes.headers.get('content-type'), 'audio/wav');
    assert.equal(Buffer.from(await soundRes.arrayBuffer()).toString(), 'RIFF1234WAVE');

    // Volatile Config.soundPath overrides DESKTOP_NOTIFY_SOUND immediately without restart.
    configuredSoundPath = wavCfg;
    soundRes = await routes.get('/api/desktop-notify/sound').fetch(
      new Request('http://localhost/api/desktop-notify/sound'),
    );
    assert.equal(soundRes.status, 200);
    assert.equal(Buffer.from(await soundRes.arrayBuffer()).toString(), 'RIFF9999WAVE');

    // Missing custom header on POST /sound/play is rejected with 403.
    const forbiddenRes = await routes.get('/api/desktop-notify/sound/play').fetch(
      new Request('http://localhost/api/desktop-notify/sound/play', { method: 'POST' }),
    );
    assert.equal(forbiddenRes.status, 403);
  } finally {
    if (prevEnv === undefined) delete process.env.DESKTOP_NOTIFY_SOUND;
    else process.env.DESKTOP_NOTIFY_SOUND = prevEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});
