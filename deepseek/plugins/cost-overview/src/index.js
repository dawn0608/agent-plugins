/**
 * Host half of the cost-overview bundle.
 *
 * Two facts shape this half:
 *
 * 1. DeepSeek publishes prices, not a bill. `GET /user/balance` reports the
 *    account's money. The session cost is calculated from each logged call's
 *    usage and the published unit prices for its recorded time window.
 * 2. The browser cannot read the balance itself: the key lives with the Host.
 *
 * The result is served on the authenticated connection's Fetch route so
 * both the browser and the desktop carrier use the same transport.
 */
import { readFileSync } from 'node:fs';
import { DOCS_URL, MODEL_LABELS, TOOL_PRICE_FALLBACK, parsePricing, pricingTtl } from './pricing.js';
import { createCostAccumulator } from './cost.js';
import { isHttpUrl, normalizeBase, walletsOf } from './balance.js';

const CHANNEL_PATH = '/api/cost-overview/state';
const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_API_KEY_ENV = 'DEEPSEEK_API_KEY';
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string'
  ? __PLUGIN_VERSION__
  : JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const USER_AGENT = `dsh-cost-overview/${PLUGIN_VERSION}`;
const REQUEST_TIMEOUT_MS = 8000;
/** Balance is account state, not a live feed: one upstream read per minute at most. */
const SUCCESS_CACHE_MS = 60000;
const FAILURE_CACHE_MS = 60000;
const CONFIG_CACHE_MS = 30000;
const COST_CACHE_LIMIT = 16;
const TRACKER_CACHE_LIMIT = 64;

export const inject = ['connection'];

export function apply(ctx) {
  const lifecycle = new AbortController();
  ctx.effect(() => () => lifecycle.abort(), 'cost-overview: upstream requests');
  /** The only price table in play: `table` stays undefined until the page parses. */
  let pricing = {
    table: undefined,
    toolPrices: { search: TOOL_PRICE_FALLBACK, fetch: TOOL_PRICE_FALLBACK },
    at: 0,
    error: undefined,
  };
  let pricingAttemptAt = 0;
  let pricingInflight;
  let cachedConfig;
  let cachedBalance;
  let balanceInflight;

  /**
   * Re-read the published table at most once a day; a bad parse keeps the old
   * one. Returns the shared in-flight attempt, or undefined while it is throttled.
   */
  function refreshPricing() {
    if (pricingInflight !== undefined) return pricingInflight;
    const now = Date.now();
    const ttl = pricingTtl(pricing);
    if (now - pricingAttemptAt < ttl) return undefined;
    pricingAttemptAt = now;
    pricingInflight = readPricingPage(lifecycle.signal)
      .then(parsed => {
        if (parsed === undefined) {
          pricing = { ...pricing, error: 'parse' };
          return;
        }
        pricing = {
          table: parsed.table,
          toolPrices: parsed.toolPrices !== undefined
            ? parsed.toolPrices
            : { search: TOOL_PRICE_FALLBACK, fetch: TOOL_PRICE_FALLBACK },
          at: Date.now(),
          error: undefined,
        };
      })
      .catch(error => {
        pricing = { ...pricing, error: error && error.name === 'AbortError' ? 'timeout' : 'network' };
      })
      .finally(() => {
        pricingInflight = undefined;
      });
    return pricingInflight;
  }

  /** Read the DeepSeek route's own `apiKeyEnv` and `baseURL` from live settings. */
  async function resolveConfig({ fresh = false } = {}) {
    if (!fresh && cachedConfig !== undefined && Date.now() - cachedConfig.at < CONFIG_CACHE_MS) {
      return cachedConfig.value;
    }
    let apiKeyEnv = process.env.COST_OVERVIEW_API_KEY_ENV || DEFAULT_API_KEY_ENV;
    let baseURL = process.env.DEEPSEEK_BASE_URL || DEFAULT_BASE_URL;
    try {
      const settings = ctx.get('settings');
      const list = settings && typeof settings.describe === 'function'
        ? settings.describe({ redactSecrets: true })
        : [];
      const entries = Array.isArray(list) ? list : [];
      const exact = entries.find(entry => String(entry.ns) === 'llm-deepseek');
      const fallback = entries.find(entry => /^llm-deepseek(?:$|-api-key$)/.test(String(entry.ns)));
      const value = (exact || fallback || {}).value;
      if (value && typeof value.apiKeyEnv === 'string' && value.apiKeyEnv !== '') apiKeyEnv = value.apiKeyEnv;
      if (value && typeof value.baseURL === 'string' && value.baseURL !== '') baseURL = value.baseURL;
    } catch (error) {
      // Settings are optional here: the defaults still resolve an environment key.
    }
    const value = { apiKeyEnv, baseURL: normalizeBase(baseURL, DEFAULT_BASE_URL) };
    cachedConfig = { at: Date.now(), value };
    return value;
  }

  /** Resolve the key where the model route resolves it, then from the launch environment. */
  async function resolveKey(apiKeyEnv) {
    try {
      const credentials = ctx.get('credentials');
      if (credentials && typeof credentials.resolve === 'function') {
        const resolved = await credentials.resolve(apiKeyEnv);
        if (resolved && typeof resolved.value === 'string' && resolved.value !== '') return resolved.value;
      }
    } catch (error) {
      // Fall through to the launch environment.
    }
    const ambient = process.env[apiKeyEnv];
    return typeof ambient === 'string' && ambient !== '' ? ambient : undefined;
  }

  async function readBalance({ freshConfig = false } = {}) {
    const config = await resolveConfig({ fresh: freshConfig });
    const apiKey = await resolveKey(config.apiKeyEnv);
    if (apiKey === undefined) {
      return { ok: false, reason: 'missing-key', apiKeyEnv: config.apiKeyEnv };
    }
    if (!isHttpUrl(config.baseURL)) {
      return { ok: false, reason: 'invalid-url' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`${config.baseURL}/user/balance`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${apiKey}`,
          accept: 'application/json',
          'user-agent': USER_AGENT,
        },
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, lifecycle.signal]),
      });
      if (response.status === 401 || response.status === 403) return { ok: false, reason: 'unauthorized' };
      if (!response.ok) return { ok: false, reason: `http-${response.status}` };
      let body;
      try {
        body = await response.json();
      } catch {
        return { ok: false, reason: 'invalid-response' };
      }
      const wallets = walletsOf(body);
      if (wallets.length === 0) return { ok: false, reason: 'no-wallet' };
      return {
        ok: true,
        available: body !== null && typeof body === 'object' && body.is_available === true,
        wallets,
        fetchedAt: Date.now(),
      };
    } catch (error) {
      return { ok: false, reason: error && error.name === 'AbortError' ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function balance({ bypassFailureCache = false } = {}) {
    const now = Date.now();
    if (cachedBalance !== undefined) {
      if (cachedBalance.value.ok === true) {
        if (now - cachedBalance.at < SUCCESS_CACHE_MS) return cachedBalance.value;
      } else if (cachedBalance.value.reason !== 'missing-key' && !bypassFailureCache) {
        if (now - cachedBalance.at < FAILURE_CACHE_MS) return cachedBalance.value;
      }
    }
    if (balanceInflight !== undefined) return balanceInflight;
    const freshConfig = bypassFailureCache || cachedBalance?.value?.ok === false;
    balanceInflight = readBalance({ freshConfig })
      .then(value => {
        if (value.reason === 'missing-key') {
          cachedBalance = undefined;
          cachedConfig = undefined;
        } else {
          cachedBalance = { at: Date.now(), value };
        }
        return value;
      })
      .finally(() => {
        balanceInflight = undefined;
      });
    return balanceInflight;
  }

  /** LRU cache of priced session results keyed by sessionId. */
  const costCache = new Map();
  /** Incremental per-session event accumulators maintained via `session/event`. */
  const trackers = new Map();

  function touchLru(map, key, value, limit) {
    map.delete(key);
    map.set(key, value);
    if (map.size > limit) {
      const oldest = map.keys().next();
      if (oldest.done !== true) map.delete(oldest.value);
    }
  }

  if (typeof ctx.on === 'function') {
    ctx.on('session/event', (session, event) => {
      if (!session || typeof session.id !== 'string' || !event) return;
      const seq = event.seq;
      if (typeof seq !== 'number') return;
      const existing = trackers.get(session.id);
      if (existing !== undefined && existing.session === session) {
        if (seq === existing.lastSeq + 1) {
          existing.acc.push(event);
          existing.lastSeq = seq;
          touchLru(trackers, session.id, existing, TRACKER_CACHE_LIMIT);
        }
      } else if (seq === 0) {
        const tracker = { session, acc: createCostAccumulator(), lastSeq: 0 };
        tracker.acc.push(event);
        touchLru(trackers, session.id, tracker, TRACKER_CACHE_LIMIT);
      }
    });
    ctx.on('session/disposed', session => {
      if (!session || typeof session.id !== 'string') return;
      trackers.delete(session.id);
      costCache.delete(session.id);
    });
  }

  /**
   * The Session's current model before its first call: the durable selection
   * projection, then the Host default. `undefined` when neither exists.
   */
  function selectionOf(session) {
    try {
      const projections = ctx.get('sessionProjections');
      if (projections && typeof projections.snapshot === 'function') {
        const state = projections.snapshot(session, ['modelSelection'])?.values?.modelSelection;
        const chosen = state === undefined || state === null ? undefined : (state.next || state.pending || state.lastUsed);
        if (chosen && typeof chosen.model === 'string' && chosen.model !== '') {
          return { provider: String(chosen.provider || ''), model: chosen.model };
        }
      }
    } catch (error) {
      // No projection registry: fall through to the Host default.
    }
    try {
      const defaults = ctx.get('agentDefaultModel');
      const value = defaults && typeof defaults.currentSelection === 'function'
        ? defaults.currentSelection()
        : undefined;
      if (value && typeof value.model === 'string' && value.model !== '') {
        return { provider: String(value.provider || ''), model: value.model };
      }
    } catch (error) {
      // This composition has no default selection.
    }
    return undefined;
  }

  /** Ensure the session's incremental accumulator is hydrated up to `session.seq`. */
  function trackerFor(sessionId, session) {
    let tracker = trackers.get(sessionId);
    if (tracker === undefined || tracker.session !== session) {
      tracker = { session, acc: createCostAccumulator(), lastSeq: -1 };
    }
    const targetSeq = (Number(session.seq) || 0) - 1;
    if (tracker.lastSeq < targetSeq && typeof session.snapshotEvents === 'function') {
      const fromSeq = tracker.lastSeq + 1;
      const slice = session.snapshotEvents(fromSeq, session.seq);
      if (Array.isArray(slice)) {
        const hasSeq = slice.length > 0 && typeof slice[0]?.seq === 'number';
        if (hasSeq) {
          for (const event of slice) {
            if (typeof event?.seq === 'number' && event.seq > tracker.lastSeq) {
              tracker.acc.push(event);
              tracker.lastSeq = event.seq;
            }
          }
        } else {
          const start = slice.length >= session.seq ? fromSeq : 0;
          for (let index = start; index < slice.length; index += 1) {
            tracker.acc.push(slice[index]);
          }
          tracker.lastSeq = targetSeq;
        }
      }
    }
    touchLru(trackers, sessionId, tracker, TRACKER_CACHE_LIMIT);
    return tracker;
  }

  /** Price one Session from its durable log, one logged model call at a time. */
  function costOf(sessionId) {
    if (pricing.table === undefined) {
      return { ok: false, reason: pricing.error === undefined ? 'price-pending' : 'price-failed' };
    }
    const sessions = ctx.get('sessions');
    const session = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined;
    if (session === undefined) return { ok: false, reason: 'not-live' };

    const cached = costCache.get(sessionId);
    if (
      cached !== undefined
      && cached.session === session
      && cached.seq === session.seq
      && cached.pricedAt === pricing.at
      && cached.value.models.length > 0
    ) {
      touchLru(costCache, sessionId, cached, COST_CACHE_LIMIT);
      return cached.value;
    }

    const tracker = trackerFor(sessionId, session);
    const folded = tracker.acc.finalize(pricing.table, pricing.toolPrices);
    const selection = folded.models.length === 0 ? selectionOf(session) : undefined;
    const value = {
      ok: true,
      currency: 'CNY',
      ...folded,
      selection: selection === undefined ? null : {
        ...selection,
        label: MODEL_LABELS[selection.model] !== undefined ? MODEL_LABELS[selection.model] : selection.model,
      },
      asOf: Date.now(),
    };
    if (folded.models.length > 0) {
      touchLru(costCache, sessionId, { session, seq: session.seq, pricedAt: pricing.at, value }, COST_CACHE_LIMIT);
    } else {
      costCache.delete(sessionId);
    }
    return value;
  }

  async function state(sessionId, { bypassFailureCache = false } = {}) {
    const balancePromise = balance({ bypassFailureCache });
    if (pricing.table === undefined) {
      // The first read must complete before a number can exist, so wait for it.
      await refreshPricing();
    } else {
      refreshPricing();
    }
    const balanceValue = await balancePromise;
    const costValue = sessionId ? costOf(sessionId) : { ok: false, reason: 'no-session' };
    return {
      balance: balanceValue,
      cost: costValue,
      pricing: {
        loaded: pricing.table !== undefined,
        at: pricing.at,
        error: pricing.error,
        url: DOCS_URL,
      },
      fetchedAt: Date.now(),
    };
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: CHANNEL_PATH,
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    fetch: async request => {
      const url = new URL(request.url);
      const bypassFailureCache = url.searchParams.get('refresh') === '1';
      return new Response(request.method === 'HEAD'
        ? null
        : JSON.stringify(await state(url.searchParams.get('session'), { bypassFailureCache })), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        },
      });
    },
  }), 'cost-overview: channel state route');
}

/** Fetch and parse the official pricing page; `undefined` when it is unusable. */
async function readPricingPage(lifecycleSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(DOCS_URL, {
      headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': USER_AGENT },
      redirect: 'follow',
      signal: AbortSignal.any([controller.signal, lifecycleSignal]),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parsePricing(await response.text());
  } finally {
    clearTimeout(timer);
  }
}
