import { expect, mock, test } from 'claude-code/testing'

const SITE = {
  plugin: 'status-bar',
  component: 'SessionMode' as const,
  props: { modes: [] as string[] },
  surface: 'terminal' as const,
  viewport: { columns: 120, rows: 40 },
}

function stubTurnStep(on: any) {
  on('turn.step', async function* () {
    return {
      turnId: 't',
      index: 0,
      answer: 'ok',
      toolUses: [],
      stopReason: 'end_turn',
      usage: null,
    }
  })
}

async function drain(stream: AsyncGenerator<unknown>) {
  while (!(await stream.next()).done) {}
}

function countInvalidations(on: any) {
  let count = 0
  on('ui.invalidate', () => {
    count += 1
    return { value: undefined }
  })
  return {
    count: () => count,
    reset: () => {
      count = 0
    },
  }
}

const MESSAGE = { role: 'user' as const, text: 'summary', toolUses: [] }

test('session.compact hides the old figure as it starts and redraws when it ends', async ($, on) => {
  on('session.compact', () => ({ messages: [MESSAGE] }))
  const calls = countInvalidations(on)

  await $.session.compact({ trigger: 'manual', messages: [MESSAGE] })
  expect(calls.count()).toBe(2)
})

test('session.compact ignores precompute and subagent compactions', async ($, on) => {
  on('session.compact', () => ({ messages: [MESSAGE] }))
  const calls = countInvalidations(on)

  await $.session.compact({ trigger: 'precompute', messages: [MESSAGE] })
  await $.session.compact({ trigger: 'manual', messages: [MESSAGE], agentId: 'sub-1' })
  expect(calls.count()).toBe(0)
})

test('a skipped main compaction hides and then restores the figure', async ($, on) => {
  on('session.compact', () => ({ skip: 'off' }))
  const calls = countInvalidations(on)

  await $.session.compact({ trigger: 'manual', messages: [MESSAGE] })
  expect(calls.count()).toBe(2)
})

test('session.end clear hides at once and redraws for the conversation that follows', async ($, on) => {
  on('session.end', () => ({ sessionId: 'old' }))
  on('session.id', () => ({ value: 'old' }))
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  mock.clock(on)
  const calls = countInvalidations(on)

  await $.session.end({ reason: 'clear', sessionId: 'old', resume: { id: 'old' } })
  expect(calls.count()).toBe(2)
})

test('session.end exit leaves the figure alone', async ($, on) => {
  on('session.end', () => ({ sessionId: 'old' }))
  const calls = countInvalidations(on)

  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'old', resume: { id: 'old' } })
  expect(calls.count()).toBe(0)
})

test('session.measure invalidates when the context fill moved', async ($, on) => {
  on('session.measure', () => ({ changed: ['context'] }))
  const calls = countInvalidations(on)

  await $.session.measure({
    context: { percent: 5, window: 1000000 },
    rateLimits: [],
    changed: ['context'],
  })
  expect(calls.count()).toBe(1)
})

test('session.measure redraws the native footer on a rate-limit-only change', async ($, on) => {
  on('session.measure', () => ({ changed: ['rateLimits'] }))
  const calls = countInvalidations(on)

  await $.session.measure({
    context: { percent: 5, window: 1000000 },
    rateLimits: [],
    changed: ['rateLimits'],
  })
  expect(calls.count()).toBe(1)
})

test('session.measure coalesces context and quota changes from the same event', async ($, on) => {
  on('session.measure', () => ({ changed: ['context', 'rateLimits'] }))
  const calls = countInvalidations(on)
  await $.session.measure({
    context: { percent: 5, window: 1000000 },
    rateLimits: [],
    changed: ['context', 'rateLimits'],
  })
  expect(calls.count()).toBe(1)
})

test('turn.complete invalidates after a main-loop reply', async ($, on) => {
  on('turn.complete', () => ({ text: '' }))
  const calls = countInvalidations(on)

  await $.turn.complete({
    turnId: 't',
    answer: 'ok',
    durationMs: 1,
    isAborted: false,
    reason: 'answer',
    usage: undefined,
  })
  expect(calls.count()).toBe(1)
})

test('each main-loop step redraws after its response for the fresh context', async ($, on) => {
  stubTurnStep(on)
  const calls = countInvalidations(on)

  await drain(
    $.turn.step({
      turnId: 't',
      index: 0,
      model: 'model-a',
      effort: 'high',
      messageCount: 1,
    }),
  )
  calls.reset()

  await drain(
    $.turn.step({
      turnId: 't',
      index: 0,
      model: 'model-a',
      effort: 'high',
      messageCount: 1,
    }),
  )
  expect(calls.count()).toBe(1)

  calls.reset()
  await drain(
    $.turn.step({
      turnId: 't',
      index: 0,
      model: 'model-b',
      effort: 'high',
      messageCount: 1,
    }),
  )
  expect(calls.count()).toBe(1)
})

test('a subagent step never redraws the footer', async ($, on) => {
  stubTurnStep(on)
  const calls = countInvalidations(on)

  await drain(
    $.turn.step({
      turnId: 't',
      index: 0,
      model: 'm',
      effort: 'high',
      messageCount: 1,
      agentId: 'sub-1',
    }),
  )
  expect(calls.count()).toBe(0)
})

test('classic.PostModelSwitch invalidates the footer at once', async ($, on) => {
  on('classic.PostModelSwitch', () => ({}))
  const calls = countInvalidations(on)

  await $.classic.PostModelSwitch({
    from_model: 'model-a',
    to_model: 'model-b',
    requested_model: 'model-b',
    source: 'command',
    context_tokens: 0,
    prompt_cache_warm: false,
    cache_ttl: '5m',
    estimated_cache_write_usd: 0,
    pricing: 'catalog',
  })
  expect(calls.count()).toBe(1)
})

test('a changed model is picked up while the footer is drawn', async ($, on) => {
  const clock = mock.clock(on)
  let model = 'model-a'
  on('session.model', () => ({ value: model }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] },
  }))
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  const calls = countInvalidations(on)

  const ui = await $.ui.mount(SITE)
  model = 'model-b'
  await clock.advance(1000)
  expect(calls.count()).toBe(1)
  await ui.unmount()
})

test('a changed directory is picked up while the footer is drawn', async ($, on) => {
  const clock = mock.clock(on)
  let cwd = '/work/one'
  on('session.cwd', () => ({ value: cwd }))
  on('session.model', () => ({ value: 'm' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] },
  }))
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  const calls = countInvalidations(on)

  const ui = await $.ui.mount(SITE)
  await clock.advance(1000)
  calls.reset()

  cwd = '/work/two'
  await clock.advance(1000)
  expect(calls.count()).toBe(1)
  await ui.unmount()
})

test('quota signals redraw once and polling recovers a missed window update', async ($, on) => {
  const clock = mock.clock(on)
  const context = { window: 1000000 }
  const rateLimits = [{ kind: 'five_hour', percentUsed: 10 }]
  on('session.id', () => ({ value: 's' }))
  on('session.model', () => ({ value: 'm' }))
  on('session.usage', () => ({ value: { startedAt: 0, context, rateLimits } }))
  on('session.measure', () => ({ changed: ['rateLimits'] }))
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  const calls = countInvalidations(on)
  const ui = await $.ui.mount(SITE)
  await clock.advance(1000)
  calls.reset()

  rateLimits[0]!.percentUsed = 12
  await $.session.measure({ context, rateLimits, changed: ['rateLimits'] })
  expect(calls.count()).toBe(1)
  await clock.advance(1000)
  expect(calls.count()).toBe(1)

  rateLimits[0]!.percentUsed = 32
  await clock.advance(1000)
  expect(calls.count()).toBe(2)
  await ui.unmount()
})

test('classic.CwdChanged invalidates the footer at once', async ($, on) => {
  on('classic.CwdChanged', () => ({}))
  const calls = countInvalidations(on)

  await $.classic.CwdChanged({ old_cwd: '/one', new_cwd: '/two' })
  expect(calls.count()).toBe(1)
})
