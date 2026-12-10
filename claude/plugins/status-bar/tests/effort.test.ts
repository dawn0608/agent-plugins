import { expect, mock, test } from 'claude-code/testing'

const SITE = {
  plugin: 'status-bar',
  component: 'SessionMode',
  props: { modes: [] as string[] },
  surface: 'terminal' as const,
  viewport: { columns: 120, rows: 40 },
}

function stubRender(on: any) {
  on('session.model', () => ({ value: 'm' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { percent: 10, window: 100 }, rateLimits: [] },
  }))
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

test('session.start seeds effort from CLAUDE_CODE_EFFORT_LEVEL', async ($, on) => {
  on('session.start', () => ({ cwd: '/work' }))
  mock.env(on, { CLAUDE_CODE_EFFORT_LEVEL: 'max' })
  stubRender(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const ui = await $.ui.mount(SITE)
  const effort = await ui.find({ type: 'Text', text: 'max' })
  expect(effort).toBeDefined()
  expect(effort?.props.dimColor).toBe(true)
  await ui.unmount()
})

test('session.start falls back to the effortLevel setting', async ($, on) => {
  on('session.start', () => ({ cwd: '/work' }))
  mock.env(on, {})
  on('settings.read', () => ({ value: { effortLevel: 'high' } }))
  stubRender(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const ui = await $.ui.mount(SITE)
  expect(await ui.find({ type: 'Text', text: 'high' })).toBeDefined()
  await ui.unmount()
})

test('a main-loop turn.step updates the shown effort', async ($, on) => {
  stubTurnStep(on)
  stubRender(on)

  await drain($.turn.step({
    turnId: 't',
    index: 0,
    model: 'm',
    effort: 'low',
    messageCount: 1,
  }))
  const ui = await $.ui.mount(SITE)
  expect(await ui.find({ type: 'Text', text: 'low' })).toBeDefined()
  await ui.unmount()
})

test('a subagent turn.step does not change the footer effort', async ($, on) => {
  stubTurnStep(on)
  stubRender(on)

  await drain($.turn.step({
    turnId: 't',
    index: 0,
    model: 'm',
    effort: 'low',
    messageCount: 1,
    agentId: 'sub-1',
  }))
  const ui = await $.ui.mount(SITE)
  expect(await ui.find({ type: 'Text', text: 'low' })).toBe(undefined)
  await ui.unmount()
})

test('turn.complete passes through for the main loop', async ($, on) => {
  on('turn.complete', () => ({ text: '' }))

  const result = await $.turn.complete({
    turnId: 't',
    answer: 'ok',
    durationMs: 1,
    isAborted: false,
    usage: null,
  })
  expect(result.text).toBe('')
})

test('per-model effortLevel updates across PostModelSwitch', async ($, on) => {
  let model = 'model-a'
  on('session.start', () => ({ cwd: '/work' }))
  on('session.model', () => ({ value: model }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { percent: 10, window: 100 }, rateLimits: [] },
  }))
  on('classic.PostModelSwitch', () => ({ value: {} }))
  mock.env(on, {})
  on('settings.read', () => ({
    value: {
      effortLevel: 'medium',
      modelSettings: {
        'model-a': { effortLevel: 'high' },
        'model-b': { effortLevel: 'low' },
      },
    },
  }))
  stubTurnStep(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const ui = await $.ui.mount(SITE)
  expect(await ui.find({ type: 'Text', text: 'high' })).toBeDefined()

  await drain($.turn.step({
    turnId: 't',
    index: 0,
    model: 'model-a',
    effort: 'max',
    messageCount: 1,
  }))
  expect(await ui.find({ type: 'Text', text: 'max' })).toBeDefined()

  model = 'model-b'
  await $.classic.PostModelSwitch({
    from_model: 'model-a',
    to_model: 'model-b',
    requested_model: 'model-b',
    source: 'command',
    context_tokens: 0,
    prompt_cache_warm: false,
    cache_ttl: '5m',
    estimated_cache_write_usd: 0,
  })
  expect(await ui.find({ type: 'Text', text: 'low' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'max' })).toBe(undefined)
  await ui.unmount()
})
