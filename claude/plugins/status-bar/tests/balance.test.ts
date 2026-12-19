import { expect, mock, test } from 'claude-code/testing'
import {
  DEEPSEEK_BALANCE_URL,
  balanceCacheKey,
  balanceColorFor,
  composeBalance,
  formatWallet,
  isDeepSeekBaseUrl,
  parseDeepSeekBalance,
  resolveDeepSeekConfig,
  sha256Hex,
} from '../hooks/balance.js'

const SESSION_MODE = {
  plugin: 'status-bar',
  component: 'SessionMode' as const,
  props: { modes: [] as string[] },
  surface: 'terminal' as const,
  viewport: { columns: 120, rows: 40 },
}

function stubSession(on: any, percent: number) {
  on('session.model', () => ({ value: 'deepseek-flash[1m]' }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {
        tokens: (percent / 100) * 400000,
        window: 1000000,
        breakdown: { rawMaxTokens: 400000, percentage: percent },
      },
      rateLimits: [],
    },
  }))
}

function collectTexts(node: any): string[] {
  if (Array.isArray(node)) return node.flatMap(collectTexts)
  if (typeof node === 'string') return [node]
  if (!node || typeof node !== 'object') return []
  return (node.children ?? []).flatMap(collectTexts)
}

function balanceResponse(total: string, currency = 'CNY', available = true) {
  return {
    value: {
      status: 200,
      ok: true,
      headers: { 'content-type': 'application/json' },
      text: JSON.stringify({
        is_available: available,
        balance_infos: [
          {
            currency,
            total_balance: total,
            granted_balance: '0.00',
            topped_up_balance: total,
          },
        ],
      }),
    },
  }
}

test('isDeepSeekBaseUrl only accepts official https://api.deepseek.com origins', () => {
  expect(isDeepSeekBaseUrl('https://api.deepseek.com')).toBe(true)
  expect(isDeepSeekBaseUrl('https://api.deepseek.com/anthropic')).toBe(true)
  expect(isDeepSeekBaseUrl('https://api.deepseek.com/v1')).toBe(true)
  expect(isDeepSeekBaseUrl('https://API.DEEPSEEK.COM:443/anthropic')).toBe(true)
  expect(isDeepSeekBaseUrl('http://api.deepseek.com/anthropic')).toBe(false)
  expect(isDeepSeekBaseUrl('https://api.deepseek.com.example.com/anthropic')).toBe(false)
  expect(isDeepSeekBaseUrl('https://api.anthropic.com')).toBe(false)
  expect(isDeepSeekBaseUrl('')).toBe(false)
  expect(isDeepSeekBaseUrl(undefined)).toBe(false)
})

test('resolveDeepSeekConfig checks base URL and resolves token precedence', () => {
  expect(
    resolveDeepSeekConfig({
      envBaseUrl: 'https://api.deepseek.com/anthropic',
      envToken: 'tok-auth',
      envApiKey: 'tok-api',
      envDeepSeekKey: 'tok-ds',
    }),
  ).toEqual({ url: DEEPSEEK_BALANCE_URL, token: 'tok-auth' })

  expect(
    resolveDeepSeekConfig({
      settingsBaseUrl: 'https://api.deepseek.com/anthropic',
      settingsApiKey: 'tok-settings-api',
    }),
  ).toEqual({ url: DEEPSEEK_BALANCE_URL, token: 'tok-settings-api' })

  expect(
    resolveDeepSeekConfig({
      envBaseUrl: 'https://api.deepseek.com/anthropic',
      envDeepSeekKey: 'tok-ds',
    }),
  ).toEqual({ url: DEEPSEEK_BALANCE_URL, token: 'tok-ds' })

  expect(
    resolveDeepSeekConfig({
      envBaseUrl: 'https://openrouter.ai/api',
      envToken: 'tok-other',
      envDeepSeekKey: 'tok-ds',
    }),
  ).toBe(null)

  expect(
    resolveDeepSeekConfig({
      envBaseUrl: 'https://api.deepseek.com/anthropic',
    }),
  ).toBe(null)
})

test('parseDeepSeekBalance and formatting handle CNY, USD, negative values, strict numbers and BOM', () => {
  const parsed = parseDeepSeekBalance(
    '\uFEFF' +
      JSON.stringify({
        is_available: true,
        balance_infos: [
          { currency: 'CNY', total_balance: '42.50' },
          { currency: 'USD', total_balance: '0.00' },
        ],
      }),
  )
  expect(parsed).toEqual({
    available: true,
    wallets: [
      { currency: 'CNY', total: 42.5 },
      { currency: 'USD', total: 0 },
    ],
  })

  expect(
    parseDeepSeekBalance(
      JSON.stringify({
        is_available: false,
        balance_infos: [{ currency: 'CNY', total_balance: '-1.50' }],
      }),
    ),
  ).toEqual({
    available: false,
    wallets: [{ currency: 'CNY', total: -1.5 }],
  })

  // Strict numeric parsing rejects trailing junk, empty strings, hex, booleans, and non-finite values.
  for (const invalid of ['12.3abc', '', '   ', '0x10', 'NaN', 'Infinity', '12.3.4', null, true]) {
    expect(
      parseDeepSeekBalance(
        JSON.stringify({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: invalid }],
        }),
      ),
    ).toBe(undefined)
  }

  expect(formatWallet({ currency: 'CNY', total: 42.5 })).toBe('¥42.50')
  expect(formatWallet({ currency: 'USD', total: 3.2 })).toBe('$3.20')
  expect(formatWallet({ currency: 'EUR', total: 1 })).toBe('EUR 1.00')
  expect(formatWallet({ currency: 'CNY', total: -1.5 })).toBe('-¥1.50')
  expect(formatWallet({ currency: 'USD', total: -1.5 })).toBe('-$1.50')
  expect(formatWallet({ currency: 'EUR', total: -1.5 })).toBe('-EUR 1.50')
  expect(formatWallet({ currency: 'CNY', total: -0.001 })).toBe('¥0.00')
  expect(parseDeepSeekBalance('not-json')).toBe(undefined)
  expect(parseDeepSeekBalance(JSON.stringify({ is_available: true, balance_infos: [] }))).toBe(
    undefined,
  )
})

test('balanceColorFor and composeBalance apply thresholds and viewport widths', () => {
  expect(balanceColorFor({ available: true, wallets: [{ currency: 'CNY', total: 50 }] })).toBe(
    'green',
  )
  expect(balanceColorFor({ available: true, wallets: [{ currency: 'CNY', total: 15 }] })).toBe(
    'yellow',
  )
  expect(balanceColorFor({ available: true, wallets: [{ currency: 'CNY', total: 4.99 }] })).toBe(
    'red',
  )
  expect(balanceColorFor({ available: false, wallets: [{ currency: 'CNY', total: 100 }] })).toBe(
    'red',
  )
  expect(balanceColorFor({ available: true, wallets: [{ currency: 'USD', total: 5 }] })).toBe(
    'green',
  )
  expect(balanceColorFor({ available: true, wallets: [{ currency: 'USD', total: 2.5 }] })).toBe(
    'yellow',
  )
  expect(balanceColorFor({ available: true, wallets: [{ currency: 'USD', total: 0.5 }] })).toBe(
    'red',
  )

  const balance = { available: true, wallets: [{ currency: 'CNY', total: 42.5 }] }
  expect(composeBalance({ balance, columns: 120 })).toEqual([
    { text: 'DeepSeek ', dimColor: true },
    { text: '¥42.50', color: 'green' },
  ])
  expect(composeBalance({ balance, columns: 40 })).toEqual([{ text: '¥42.50', color: 'green' }])
  expect(composeBalance({ balance, columns: 120, showLabel: false })).toEqual([
    { text: '¥42.50', color: 'green' },
  ])
  expect(composeBalance({ balance, columns: 29 })).toEqual([])
})

test('SessionMode draws the balance after the effort and before the context ring', async ($, on) => {
  const requests: Array<{ url: string; auth?: string }> = []
  mock.env(on, {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: 'test-token',
    CLAUDE_CODE_EFFORT_LEVEL: 'max',
  })
  on('http.fetch', ($, e) => {
    requests.push({ url: e.url, auth: e.init?.headers?.Authorization })
    return balanceResponse('42.50')
  })
  stubSession(on, 13)

  const clock = mock.clock(on)
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()

  expect(requests).toEqual([{ url: DEEPSEEK_BALANCE_URL, auth: 'Bearer test-token' }])
  const amount = await ui.find({ type: 'Text', text: '¥42.50' })
  expect(amount?.props.color).toBe('green')
  // The model name sits beside it, so the amount carries no `DeepSeek ` label.
  expect(await ui.find({ type: 'Text', text: /DeepSeek/ })).toBe(undefined)
  const texts = collectTexts(await ui.drawn())
  const amountAt = texts.indexOf('¥42.50')
  expect(amountAt).toBeGreaterThan(texts.indexOf('max'))
  expect(texts.filter((text) => text.trim().endsWith('%')).at(-1)).toBe(' 13%')
  expect(texts.findIndex((text) => text.trim().endsWith('13%'))).toBeGreaterThan(amountAt)
  await ui.unmount()
})

test('env DeepSeek ANTHROPIC_BASE_URL resolves token from settings.env', async ($, on) => {
  const requests: Array<{ url: string; auth?: string }> = []
  mock.env(on, {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
  })
  on('settings.read', () => ({
    value: {
      env: {
        ANTHROPIC_AUTH_TOKEN: 'token-from-settings',
      },
    },
  }))
  on('http.fetch', ($, e) => {
    requests.push({ url: e.url, auth: e.init?.headers?.Authorization })
    return balanceResponse('31.40')
  })

  const clock = mock.clock(on)
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()

  expect(requests).toEqual([{ url: DEEPSEEK_BALANCE_URL, auth: 'Bearer token-from-settings' }])
  expect(await ui.find({ type: 'Text', text: '¥31.40' })).toBeDefined()
  await ui.unmount()
})

test('SessionMode stays untouched and skips fetch for non-DeepSeek providers', async ($, on) => {
  let fetchCalls = 0
  mock.env(on, {
    ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
    ANTHROPIC_AUTH_TOKEN: 'other-token',
  })
  on('http.fetch', () => {
    fetchCalls += 1
    return balanceResponse('10.00')
  })

  const clock = mock.clock(on)
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()

  expect(fetchCalls).toBe(0)
  expect(await ui.find({ type: 'Text', text: /DeepSeek|¥|\$/ })).toBe(undefined)
  await ui.unmount()
})

test('balance refreshes periodically, keeps last value on transient errors, and retries', async ($, on) => {
  let step = 0
  mock.env(on, {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: 'test-token',
  })
  on('http.fetch', () => {
    step += 1
    if (step === 1) return balanceResponse('42.50')
    if (step === 2) return { value: { status: 503, ok: false, headers: {}, text: 'unavailable' } }
    return balanceResponse('12.30')
  })

  const clock = mock.clock(on)
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: '¥42.50' })).toBeDefined()

  // Periodic refresh fails transiently -> keep previous balance and schedule retry in 30s.
  await clock.advance(60000)
  await clock.settle()
  expect(step).toBe(2)
  expect(await ui.find({ type: 'Text', text: '¥42.50' })).toBeDefined()

  // Retry succeeds -> updates the shown amount and color.
  await clock.advance(30000)
  await clock.settle()
  expect(step).toBe(3)
  const updated = await ui.find({ type: 'Text', text: '¥12.30' })
  expect(updated).toBeDefined()
  expect(updated?.props.color).toBe('yellow')
  await ui.unmount()
})

test('balance reads DeepSeek config from settings.env and updates after turn.complete', async ($, on) => {
  let fetches = 0
  mock.env(on, {})
  on('settings.read', () => ({
    value: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
        ANTHROPIC_AUTH_TOKEN: 'settings-token',
      },
    },
  }))
  on('turn.complete', () => ({ text: '' }))
  on('http.fetch', () => {
    fetches += 1
    return balanceResponse(fetches === 1 ? '25.00' : '3.50')
  })

  const clock = mock.clock(on)
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: '¥25.00' })).toBeDefined()

  await $.turn.complete({
    turnId: 't1',
    answer: 'done',
    durationMs: 100,
    isAborted: false,
    reason: 'answer',
    usage: undefined,
  })
  // Cooldown has not elapsed yet at virtual time 0 -> still 1 fetch.
  expect(fetches).toBe(1)
  await clock.advance(10000)
  await clock.settle()
  expect(fetches).toBe(2)
  const low = await ui.find({ type: 'Text', text: '¥3.50' })
  expect(low).toBeDefined()
  expect(low?.props.color).toBe('red')
  await ui.unmount()
})

test('initial fetch failure retries quickly in 3s instead of waiting 30s', async ($, on) => {
  let attempts = 0
  mock.env(on, {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: 'test-token',
  })
  on('http.fetch', () => {
    attempts += 1
    if (attempts === 1) throw new Error('transient network error')
    return balanceResponse('88.00')
  })

  const clock = mock.clock(on)
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()
  expect(attempts).toBe(1)
  expect(await ui.find({ type: 'Text', text: /¥/ })).toBe(undefined)

  await clock.advance(3000)
  await clock.settle()
  expect(attempts).toBe(2)
  expect(await ui.find({ type: 'Text', text: '¥88.00' })).toBeDefined()
  await ui.unmount()
})

test('401/403 5-minute backoff is not bypassed by turn.complete or in-flight finally', async ($, on) => {
  let fetches = 0
  let releaseSecondFetch: (() => void) | undefined
  mock.env(on, {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: 'bad-token',
  })
  on('turn.complete', () => ({ text: '' }))
  on('http.fetch', async () => {
    fetches += 1
    if (fetches === 1) {
      return { value: { status: 401, ok: false, headers: {}, text: 'unauthorized' } }
    }
    await new Promise<void>((resolve) => {
      releaseSecondFetch = resolve
    })
    return { value: { status: 403, ok: false, headers: {}, text: 'forbidden' } }
  })

  const clock = mock.clock(on, { now: 1_700_000_000_000 })
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()
  expect(fetches).toBe(1)

  // turn.complete during 401 backoff must NOT trigger a fetch or shorten backoff.
  await $.turn.complete({
    turnId: 't1',
    answer: 'done',
    durationMs: 100,
    isAborted: false,
    reason: 'answer',
    usage: undefined,
  })
  await clock.advance(10000)
  await clock.settle()
  expect(fetches).toBe(1)

  await clock.advance(60000)
  await clock.settle()
  expect(fetches).toBe(1)

  // Reach full 300s backoff -> triggers second fetch, which stays in-flight.
  await clock.advance(230000)
  await clock.settle()
  expect(fetches).toBe(2)

  // A turn completes WHILE the 403 fetch is in-flight -> sets balancePendingAfterTurn.
  await $.turn.complete({
    turnId: 't2',
    answer: 'done',
    durationMs: 100,
    isAborted: false,
    reason: 'answer',
    usage: undefined,
  })
  releaseSecondFetch?.()
  await clock.settle()

  // finally() must NOT schedule a 10s cooldown retry because the fetch failed into 403 backoff.
  await clock.advance(10000)
  await clock.settle()
  expect(fetches).toBe(2)

  await clock.advance(60000)
  await clock.settle()
  expect(fetches).toBe(2)
  await ui.unmount()
})

test('token switch clears stale balance immediately and retries in 3s on failure', async ($, on) => {
  let settingsValue: Record<string, unknown> = {
    env: {
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'token-account-a',
    },
  }
  const seenTokens: string[] = []
  let accountBAttempts = 0
  mock.env(on, {})
  on('settings.read', () => ({ value: settingsValue }))
  on('turn.complete', () => ({ text: '' }))
  on('http.fetch', ($, e) => {
    const auth = e.init?.headers?.Authorization ?? ''
    seenTokens.push(auth)
    if (auth === 'Bearer token-account-a') return balanceResponse('50.00')
    accountBAttempts += 1
    if (accountBAttempts === 1) throw new Error('transient error for account B')
    return balanceResponse('12.00')
  })

  const clock = mock.clock(on)
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: '¥50.00' })).toBeDefined()

  // Switch to account B -> next refresh clears account A's stale balance immediately,
  // fails on attempt 1, and uses the fast 3s initial retry interval instead of 30s.
  settingsValue = {
    env: {
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'token-account-b',
    },
  }
  await clock.advance(10000)
  await $.turn.complete({
    turnId: 't-switch',
    answer: 'ok',
    durationMs: 50,
    isAborted: false,
    reason: 'answer',
    usage: undefined,
  })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: '¥50.00' })).toBe(undefined)
  expect(accountBAttempts).toBe(1)

  await clock.advance(3000)
  await clock.settle()
  expect(accountBAttempts).toBe(2)
  expect(await ui.find({ type: 'Text', text: '¥12.00' })).toBeDefined()
  expect(seenTokens).toEqual([
    'Bearer token-account-a',
    'Bearer token-account-b',
    'Bearer token-account-b',
  ])
  await ui.unmount()
})

test('idle-aware cadence backs off from 60s to 300s after 5m idle and resumes on turn.complete', async ($, on) => {
  let fetches = 0
  mock.env(on, {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: 'idle-token',
  })
  on('turn.complete', () => ({ text: '' }))
  on('http.fetch', () => {
    fetches += 1
    return balanceResponse(`${100 - fetches}.00`)
  })

  const clock = mock.clock(on, { now: 1_000_000 })
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()
  expect(fetches).toBe(1)

  // Active refreshes every 60s for 5 minutes (at +60s, +120s, +180s, +240s, +300s).
  for (let i = 2; i <= 6; i += 1) {
    await clock.advance(60000)
    await clock.settle()
    expect(fetches).toBe(i)
  }

  // At +300s the session has been idle for 5 minutes -> next refresh backs off to 300s.
  await clock.advance(60000)
  await clock.settle()
  expect(fetches).toBe(6)

  await clock.advance(239000)
  await clock.settle()
  expect(fetches).toBe(6)

  await clock.advance(1000)
  await clock.settle()
  expect(fetches).toBe(7)

  // Completing a turn immediately wakes the cadence back to active (cooldown > 10s elapsed).
  await clock.advance(15000)
  await $.turn.complete({
    turnId: 't-wake',
    answer: 'done',
    durationMs: 100,
    isAborted: false,
    reason: 'answer',
    usage: undefined,
  })
  await clock.settle()
  expect(fetches).toBe(8)

  // Back to 60s active cadence.
  await clock.advance(60000)
  await clock.settle()
  expect(fetches).toBe(9)
  await ui.unmount()
})

test('$.store shared balance cache avoids redundant fetch while fresh and never stores plaintext token', async ($, on) => {
  const secretToken = 'sk-super-secret-plaintext-token-987654321'
  const tokenHash = await sha256Hex(secretToken)
  const cacheKey = balanceCacheKey(DEEPSEEK_BALANCE_URL, tokenHash)
  const storeEntries = new Map<string, unknown>([
    [
      cacheKey,
      {
        balance: { available: true, wallets: [{ currency: 'CNY', total: 77.77 }] },
        fetchedAt: 10_000,
      },
    ],
  ])
  let fetches = 0

  mock.env(on, {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: secretToken,
  })
  on('store.get', ($, e) => ({ value: storeEntries.get(e.key) }))
  on('store.set', ($, e) => {
    storeEntries.set(e.key, e.value)
    return { value: undefined }
  })
  on('http.fetch', () => {
    fetches += 1
    return balanceResponse('55.55')
  })

  // At now=30_000, cached entry from 10_000 is 20s old (< 60s TTL) -> cache hit, 0 fetches.
  const clock = mock.clock(on, { now: 30_000 })
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()
  expect(fetches).toBe(0)
  expect(await ui.find({ type: 'Text', text: '¥77.77' })).toBeDefined()

  // Advance remaining 40s to reach 60s TTL -> refreshes from API and writes back to $.store.
  await clock.advance(40_000)
  await clock.settle()
  expect(fetches).toBe(1)
  expect(await ui.find({ type: 'Text', text: '¥55.55' })).toBeDefined()

  // Verify $.store holds the updated balance and NEVER stores the plaintext token in keys or values.
  const keys = Array.from(storeEntries.keys())
  expect(keys).toEqual([cacheKey])
  for (const [key, stored] of storeEntries.entries()) {
    expect(key.includes(secretToken)).toBe(false)
    expect(JSON.stringify(stored).includes(secretToken)).toBe(false)
    expect(stored).toEqual({
      balance: { available: true, wallets: [{ currency: 'CNY', total: 55.55 }] },
      fetchedAt: 70_000,
    })
  }
  await ui.unmount()
})

test('mock.store works seamlessly for cross-session cache hits', async ($, on) => {
  const token = 'sk-mock-store-token'
  const cacheKey = balanceCacheKey(DEEPSEEK_BALANCE_URL, await sha256Hex(token))
  let fetches = 0

  mock.env(on, {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: token,
  })
  mock.store(on, {
    [cacheKey]: {
      balance: { available: true, wallets: [{ currency: 'CNY', total: 91.25 }] },
      fetchedAt: 50_000,
    },
  })
  on('http.fetch', () => {
    fetches += 1
    return balanceResponse('90.00')
  })

  const clock = mock.clock(on, { now: 60_000 })
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()
  expect(fetches).toBe(0)
  expect(await ui.find({ type: 'Text', text: '¥91.25' })).toBeDefined()
  await ui.unmount()
})

test('switching away from DeepSeek clears balance and 401 backs off to 5 minutes', async ($, on) => {
  let fetches = 0
  let settingsValue: Record<string, unknown> = {
    env: {
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'settings-token',
    },
  }
  mock.env(on, {})
  on('settings.read', () => ({ value: settingsValue }))
  on('http.fetch', () => {
    fetches += 1
    if (fetches === 1) return balanceResponse('66.00')
    return { value: { status: 401, ok: false, headers: {}, text: 'unauthorized' } }
  })

  const clock = mock.clock(on)
  const ui = await $.ui.mount(SESSION_MODE)
  await clock.settle()
  expect(fetches).toBe(1)
  expect(await ui.find({ type: 'Text', text: '¥66.00' })).toBeDefined()

  // Periodic refresh returns 401 -> keeps prior value and backs off for 5 minutes.
  await clock.advance(60000)
  await clock.settle()
  expect(fetches).toBe(2)
  expect(await ui.find({ type: 'Text', text: '¥66.00' })).toBeDefined()

  await clock.advance(60000)
  await clock.settle()
  expect(fetches).toBe(2)

  // After 5 minutes total backoff, switching away from DeepSeek clears it without fetching.
  settingsValue = { env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } }
  await clock.advance(240000)
  await clock.settle()
  expect(fetches).toBe(2)
  expect(await ui.find({ type: 'Text', text: /¥66\.00/ })).toBe(undefined)
  await ui.unmount()
})
