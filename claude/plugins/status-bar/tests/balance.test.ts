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

const PROMPT_HINT = {
  plugin: 'status-bar',
  component: 'PromptHint',
  props: { isDraft: false, isWorking: false, hint: '(shift+tab to cycle)' },
  surface: 'terminal' as const,
  viewport: { columns: 120, rows: 40 },
}

// The engine draws `tail` itself; the test host keeps the props handed to it
// and draws the line's text so `ui.find` can see what the tail adds.
function watchPromptTail(on: any) {
  const seen: Array<Record<string, any>> = []
  on('ui.render', ($: any, e: any) => {
    seen.push(e.props)
    return {
      type: 'Text',
      props: { dimColor: true },
      children: [`${e.props.hint ?? ''}${e.props.tail ?? ''}`],
    }
  })
  return seen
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
  expect(composeBalance({ balance, columns: 29 })).toEqual([])
})

test('PromptHint appends the DeepSeek balance to the hint line when configured', async ($, on) => {
  const requests: Array<{ url: string; auth?: string }> = []
  mock.env(on, {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: 'test-token',
  })
  on('http.fetch', ($, e) => {
    requests.push({ url: e.url, auth: e.init?.headers?.Authorization })
    return balanceResponse('42.50')
  })
  const rendered = watchPromptTail(on)

  const clock = mock.clock(on)
  const ui = await $.ui.mount(PROMPT_HINT)
  await clock.settle()

  expect(requests).toEqual([{ url: DEEPSEEK_BALANCE_URL, auth: 'Bearer test-token' }])
  expect(rendered.at(-1)?.tail).toBe('  DeepSeek ¥42.50')
  expect(await ui.find({ type: 'Text', text: '(shift+tab to cycle)  DeepSeek ¥42.50' })).toBeDefined()
  await ui.unmount()
})

test('PromptHint stays untouched and skips fetch for non-DeepSeek providers', async ($, on) => {
  let fetchCalls = 0
  mock.env(on, {
    ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
    ANTHROPIC_AUTH_TOKEN: 'other-token',
  })
  on('http.fetch', () => {
    fetchCalls += 1
    return balanceResponse('10.00')
  })
  const rendered = watchPromptTail(on)

  const clock = mock.clock(on)
  const ui = await $.ui.mount(PROMPT_HINT)
  await clock.settle()

  expect(fetchCalls).toBe(0)
  expect(rendered.every((props) => props.tail === undefined)).toBe(true)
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
  const rendered = watchPromptTail(on)

  const clock = mock.clock(on)
  const ui = await $.ui.mount(PROMPT_HINT)
  await clock.settle()
  expect(rendered.at(-1)?.tail).toBe('  DeepSeek ¥42.50')

  // Periodic refresh fails transiently -> keep previous balance and schedule retry in 30s.
  await clock.advance(60000)
  await clock.settle()
  expect(step).toBe(2)
  expect(rendered.at(-1)?.tail).toBe('  DeepSeek ¥42.50')

  // Retry succeeds -> updates the tail.
  await clock.advance(30000)
  await clock.settle()
  expect(step).toBe(3)
  expect(rendered.at(-1)?.tail).toBe('  DeepSeek ¥12.30')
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
  const rendered = watchPromptTail(on)

  const clock = mock.clock(on)
  const ui = await $.ui.mount(PROMPT_HINT)
  await clock.settle()
  expect(rendered.at(-1)?.tail).toBe('  DeepSeek ¥25.00')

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
  expect(rendered.at(-1)?.tail).toBe('  DeepSeek ¥3.50')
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
  const rendered = watchPromptTail(on)

  const clock = mock.clock(on)
  const ui = await $.ui.mount(PROMPT_HINT)
  await clock.settle()
  expect(attempts).toBe(1)
  expect(rendered.every((props) => props.tail === undefined)).toBe(true)

  await clock.advance(3000)
  await clock.settle()
  expect(attempts).toBe(2)
  expect(rendered.at(-1)?.tail).toBe('  DeepSeek ¥88.00')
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
  const rendered = watchPromptTail(on)

  const clock = mock.clock(on)
  const ui = await $.ui.mount(PROMPT_HINT)
  await clock.settle()
  expect(fetches).toBe(1)
  expect(rendered.at(-1)?.tail).toBe('  DeepSeek ¥66.00')

  // Periodic refresh returns 401 -> keeps prior value and backs off for 5 minutes.
  await clock.advance(60000)
  await clock.settle()
  expect(fetches).toBe(2)
  expect(rendered.at(-1)?.tail).toBe('  DeepSeek ¥66.00')

  await clock.advance(60000)
  await clock.settle()
  expect(fetches).toBe(2)

  // After 5 minutes total backoff, switching away from DeepSeek clears the tail without fetching.
  settingsValue = { env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } }
  await clock.advance(240000)
  await clock.settle()
  expect(fetches).toBe(2)
  expect(rendered.at(-1)?.tail).toBe(undefined)
  await ui.unmount()
})
