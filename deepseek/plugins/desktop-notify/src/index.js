/**
 * Host half of the desktop-notify bundle.
 *
 * Applies a fixed notification trigger policy aligned with Antigravity CLI and
 * Claude Code (reply completion, user questions, plan review, turn errors and
 * limits), redacts secrets, serves incremental event snapshots over the
 * authenticated Fetch channel, and exposes the shared local notification sound.
 */
import { createNotificationTracker } from './events.js';
import { createSoundPlayer, readSoundBytes, resolveSound, soundMetadata } from './sound.js';

const EVENTS_PATH = '/api/desktop-notify/events';
const SOUND_PATH = '/api/desktop-notify/sound';
const PLAY_SOUND_PATH = '/api/desktop-notify/sound/play';

export const inject = ['connection'];

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export function apply(ctx) {
  function resolveTitle(session) {
    try {
      const projections = ctx.get('sessionProjections');
      if (projections && typeof projections.snapshot === 'function') {
        const value = projections.snapshot(session, ['title'])?.values?.title;
        if (typeof value === 'string' && value.trim() !== '') return value;
      }
    } catch {
      // Optional projection service.
    }
    return '';
  }

  const tracker = createNotificationTracker({ resolveTitle });
  const playHostSound = createSoundPlayer();

  if (typeof ctx.on === 'function') {
    ctx.on('session/event', (session, event) => {
      tracker.observe(session, event);
    });
    ctx.on('session/disposed', session => {
      tracker.disposeSession(session);
    });
    // Non-blocking read-only tap on user-questions waterfall (questions & plan review).
    ctx.on('user-questions/request', (request, next) => {
      try {
        tracker.observeQuestion(request);
      } catch {
        // Never interfere with the question provider chain.
      }
      return typeof next === 'function' ? next() : undefined;
    });
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: EVENTS_PATH,
    methods: ['GET', 'HEAD'],
    requestBody: 'none',
    fetch: async request => {
      if (request.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        });
      }
      const url = new URL(request.url, 'http://localhost');
      const since = url.searchParams.get('since');
      const sound = soundMetadata(resolveSound());
      return json(tracker.readSince(since, sound));
    },
  }), 'desktop-notify: authenticated event channel');

  ctx.effect(() => ctx.connection.fetch.register({
    path: SOUND_PATH,
    methods: ['GET', 'HEAD'],
    requestBody: 'none',
    fetch: async request => {
      const resolved = resolveSound();
      if (!resolved || !resolved.streamable) {
        return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
      }
      if (request.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'content-type': resolved.mime,
            'cache-control': 'private, max-age=3600',
          },
        });
      }
      const data = readSoundBytes(resolved);
      if (!data) {
        return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
      }
      return new Response(data, {
        status: 200,
        headers: {
          'content-type': resolved.mime,
          'cache-control': 'private, max-age=3600',
        },
      });
    },
  }), 'desktop-notify: authenticated sound asset');

  ctx.effect(() => ctx.connection.fetch.register({
    path: PLAY_SOUND_PATH,
    methods: ['POST'],
    requestBody: 'none',
    fetch: async () => {
      const played = playHostSound();
      return json({ ok: played }, played ? 200 : 404);
    },
  }), 'desktop-notify: authenticated host sound fallback');
}
