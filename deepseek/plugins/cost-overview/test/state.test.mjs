import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { apply, Config, inject, name } from '../lib/index.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const pricingHtml = `<table>
  <tr><td>模型</td><td>deepseek-flash</td><td>deepseek-v4-pro</td></tr>
  <tr><td>价格</td><td>百万tokens输入（缓存命中）</td><td>空闲时段</td><td>0.02元</td><td>0.15元</td></tr>
  <tr><td>高峰时段</td><td>0.04元</td><td>0.30元</td></tr>
  <tr><td>百万tokens输入（缓存未命中）</td><td>空闲时段</td><td>1元</td><td>4.5元</td></tr>
  <tr><td>高峰时段</td><td>2元</td><td>9.0元</td></tr>
  <tr><td>百万tokens输出</td><td>空闲时段</td><td>4元</td><td>13.5元</td></tr>
  <tr><td>高峰时段</td><td>8元</td><td>27.0元</td></tr>
</table>`;

function createProjectionHarness({ modelSelection } = {}) {
  let registered;
  const states = new WeakMap();
  return {
    get definition() { return registered; },
    push(session, event) {
      assert.ok(registered, 'projection unit not registered');
      const current = states.get(session) ?? registered.init();
      states.set(session, registered.apply(current, event));
    },
    service: {
      async register(def) {
        registered = def;
        return {
          stateOf(session) {
            return states.get(session) ?? def.init();
          },
          readerFor(session) {
            return () => states.get(session) ?? def.init();
          },
          async dispose() {},
        };
      },
      getProjections(session, keys) {
        if (typeof modelSelection === 'function') {
          return modelSelection(session, keys);
        }
        return { asOfSeq: (session.seq ?? 0) - 1, values: {} };
      },
      snapshot() {
        assert.fail('must not call deprecated sessionProjections.snapshot');
      },
      stateOf() {
        assert.fail('must not call deprecated sessionProjections.stateOf');
      },
    },
  };
}

test('exposes standard Loader exports, registers Host-only projection, and serves GET/HEAD without leaking baseURL', async t => {
  const userAgents = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    userAgents.push(init?.headers?.['user-agent']);
    return new Response(null, { status: 503 });
  });
  const missingKey = `DSH_COST_OVERVIEW_TEST_${randomUUID()}`;
  const projections = createProjectionHarness();

  let channelRoute;
  await apply({
    get: serviceName => serviceName === 'settings' ? {
      describe: () => [{ ns: 'llm-deepseek', value: { apiKeyEnv: missingKey, baseURL: 'https://internal.proxy.local/v1' } }],
    } : undefined,
    effect: register => register(),
    webServer: { register: () => assert.fail('registered a route outside the connection') },
    connection: { fetch: { register: route => { channelRoute = route; } } },
    sessionProjections: projections.service,
  });

  assert.equal(name, 'cost-overview');
  assert.deepEqual(inject, ['connection', 'sessionProjections']);
  assert.equal(Reflect.get(Config, Symbol.for('schemastery')), true);
  assert.equal(projections.definition.key, 'costOverviewAccumulator');
  assert.equal(projections.definition.stateVersion, 1);
  assert.equal(projections.definition.wire, undefined);

  assert.equal(channelRoute.path, '/api/cost-overview/state');
  const url = new URL('api/cost-overview/state?session=session%20with%20spaces', 'http://localhost');
  const response = await channelRoute.fetch(new Request(url));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const state = await response.json();
  assert.deepEqual(state.balance, { ok: false, reason: 'missing-key', apiKeyEnv: missingKey });
  assert.equal('baseURL' in state.balance, false);
  assert.deepEqual(state.cost, { ok: false, reason: 'price-failed' });
  assert.equal(state.pricing.error, 'network');
  assert.equal(userAgents[0], `dsh-cost-overview/${pkg.version}`);

  const head = await channelRoute.fetch(new Request(url, { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('volatile Config.apiKeyEnv overrides settings and invalidates cached balance on update', async t => {
  const seenAuth = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).includes('api-docs.deepseek.com')) return new Response(pricingHtml, { status: 200 });
    seenAuth.push(init?.headers?.authorization);
    return Response.json({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: seenAuth.length === 1 ? '10.00' : '99.00', granted_balance: '0', topped_up_balance: '10.00' }],
    });
  });

  let apiKeyEnvValue = 'CUSTOM_ENV_A';
  const listeners = new Map();
  const emit = event => { for (const fn of listeners.get(event) ?? []) fn(); };
  let route;
  await apply({
    on(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      return () => {};
    },
    get: serviceName => {
      if (serviceName === 'settings') return { describe: () => [{ ns: 'llm-deepseek', value: { apiKeyEnv: 'SETTINGS_ENV' } }] };
      if (serviceName === 'credentials') {
        return {
          resolve: async envName => ({
            CUSTOM_ENV_A: { value: 'sk-a' },
            CUSTOM_ENV_B: { value: 'sk-b' },
            SETTINGS_ENV: { value: 'sk-settings' },
          }[envName]),
        };
      }
      return undefined;
    },
    effect: register => register(),
    connection: { fetch: { register: value => { route = value; } } },
    sessionProjections: createProjectionHarness().service,
  }, { apiKeyEnv: { get: () => apiKeyEnvValue } });

  const read = async () => (await route.fetch(new Request('http://localhost/api/cost-overview/state'))).json();
  let state = await read();
  assert.equal(state.balance.wallets[0].total, 10);
  assert.deepEqual(seenAuth, ['Bearer sk-a']);

  apiKeyEnvValue = 'CUSTOM_ENV_B';
  emit('loader/volatile-update');
  state = await read();
  assert.equal(state.balance.wallets[0].total, 99);
  assert.deepEqual(seenAuth, ['Bearer sk-a', 'Bearer sk-b']);
});

test('distinguishes pricing parse failures, invalid baseURL, non-JSON balance pages, and immediate key recovery', async t => {
  let apiKey;
  let baseURL = 'file:///etc/passwd';
  let balanceResponse = () => new Response('<html>oops</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  let balanceFetches = 0;

  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('api-docs.deepseek.com')) {
      return new Response('<html>not a price table</html>', { status: 200 });
    }
    balanceFetches += 1;
    return balanceResponse();
  });

  let route;
  await apply({
    get: serviceName => {
      if (serviceName === 'settings') return { describe: () => [{ ns: 'llm-deepseek', value: { apiKeyEnv: 'TEST_KEY', baseURL } }] };
      if (serviceName === 'credentials') return { resolve: async () => (apiKey ? { value: apiKey } : undefined) };
      return undefined;
    },
    effect: register => register(),
    connection: { fetch: { register: value => { route = value; } } },
    sessionProjections: createProjectionHarness().service,
  });

  const read = async (query = '') => (await route.fetch(new Request(`http://localhost/api/cost-overview/state${query}`))).json();

  let state = await read();
  assert.equal(state.balance.reason, 'missing-key');
  assert.equal(state.pricing.error, 'parse');
  assert.equal(balanceFetches, 0);

  apiKey = 'sk-test';
  state = await read();
  assert.equal(state.balance.reason, 'invalid-url');
  assert.equal(balanceFetches, 0);

  baseURL = 'https://api.deepseek.com/v1';
  state = await read('?refresh=1');
  assert.equal(state.balance.reason, 'invalid-response');
  assert.equal(balanceFetches, 1);

  balanceResponse = () => Response.json({
    is_available: true,
    balance_infos: [{ currency: 'CNY', total_balance: '12.50', granted_balance: '0', topped_up_balance: '12.50' }],
  });
  state = await read('?refresh=1');
  assert.equal(state.balance.ok, true);
  assert.equal(state.balance.wallets[0].total, 12.5);
  assert.equal(balanceFetches, 2);
});

test('reads session cost via registered projection handle and modelSelection via getProjections without snapshotEvents', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('api-docs.deepseek.com')) return new Response(pricingHtml, { status: 200 });
    return Response.json({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '50.00', granted_balance: '0', topped_up_balance: '50.00' }],
    });
  });

  const listeners = new Map();
  const emit = (event, ...args) => { for (const fn of listeners.get(event) ?? []) fn(...args); };
  let currentModel = 'deepseek-flash';
  const session = {
    id: 'live-1',
    seq: 0,
    snapshotEvents() {
      assert.fail('must not call session.snapshotEvents when projection handle is registered');
    },
  };
  const projections = createProjectionHarness({
    modelSelection(target, keys) {
      assert.equal(target, session);
      assert.deepEqual(keys, ['modelSelection']);
      return { asOfSeq: session.seq - 1, values: { modelSelection: { next: { provider: 'deepseek', model: currentModel }, lastUsed: null } } };
    },
  });

  let route;
  await apply({
    on(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      return () => {};
    },
    get: serviceName => {
      if (serviceName === 'credentials') return { resolve: async () => ({ value: 'sk-live' }) };
      if (serviceName === 'sessions') return { get: id => (id === 'live-1' ? session : undefined) };
      return undefined;
    },
    effect: register => register(),
    connection: { fetch: { register: value => { route = value; } } },
    sessionProjections: projections.service,
  });

  const read = async () => (await route.fetch(new Request('http://localhost/api/cost-overview/state?session=live-1'))).json();

  let state = await read();
  assert.equal(state.cost.ok, true);
  assert.equal(state.cost.selection.model, 'deepseek-flash');

  currentModel = 'deepseek-v4-pro';
  state = await read();
  assert.equal(state.cost.selection.model, 'deepseek-v4-pro');

  const ev0 = {
    seq: 0,
    type: 'assistant/message',
    time: Date.parse('2026-11-05T20:00:00+08:00'),
    data: {
      message: { source: { provider: 'deepseek', model: 'deepseek-flash' } },
      usage: { inputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
    },
  };
  session.seq = 1;
  projections.push(session, ev0);
  state = await read();
  assert.equal(state.cost.calls, 1);
  assert.equal(state.cost.total, 1);

  emit('session/disposed', session);
});

test('disposing the host cancels upstream price and balance reads', async t => {
  const signals = [];
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((_, reject) => {
    signals.push(signal);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const disposers = [];
  let route;
  await apply({
    get: serviceName => serviceName === 'credentials' ? { resolve: async () => ({ value: 'test-key' }) } : undefined,
    effect: register => { const dispose = register(); if (typeof dispose === 'function') disposers.push(dispose); },
    connection: { fetch: { register(value) { route = value; return () => {}; } } },
    sessionProjections: createProjectionHarness().service,
  });
  const pending = route.fetch(new Request('http://localhost/api/cost-overview/state'));
  t.after(() => pending);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(signals.length, 2);
  for (const dispose of disposers.reverse()) dispose();
  assert.ok(signals.every(signal => signal.aborted));
  await pending;
});
