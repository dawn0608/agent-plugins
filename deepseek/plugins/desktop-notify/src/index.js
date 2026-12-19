/**
 * Host half of the desktop-notify bundle.
 *
 * Subscribes to durable Session events (`turn/end`, `approval/asked`,
 * `approval/decided`, `session/title`, `assistant/message`), filters out
 * subagent work and user cancellations, redacts secrets, and serves
 * incremental snapshots over the authenticated connection Fetch route.
 */
import { createNotificationTracker } from './events.js';

const CHANNEL_PATH = '/api/desktop-notify/events';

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

  if (typeof ctx.on === 'function') {
    ctx.on('session/event', (session, event) => {
      tracker.observe(session, event);
    });
    ctx.on('session/disposed', session => {
      tracker.disposeSession(session);
    });
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: CHANNEL_PATH,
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
      return json(tracker.readSince(since));
    },
  }), 'desktop-notify: authenticated event channel');
}
