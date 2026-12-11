import { expect, mock, test } from 'claude-code/testing'
import {
  DEEPSEEK_BALANCE_URL,
  balanceColorFor,
  composeBalance,
  formatWallet,
  isDeepSeekBaseUrl,
  parseDeepSeekBalance,
  resolveDeepSeekConfig,
} from '../hooks/balance.js'

const SESSION_MODE = {
  plugin: 'status-bar',
  component: 'SessionMode',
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

test('parseDeepSeekBalance and formatting handle CNY, USD, multi-wallet and BOM', () => {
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
  expect(formatWallet({ currency: 'CNY', total: 42.5 })).toBe('¥42.50')
  expect(formatWallet({ currency: 'USD', total: 3.2 })).toBe('$3.20')
  expect(formatWallet({ currency: 'EUR', total: 1 })).toBe('EUR 1.00')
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
    usage: null,
  })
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
