import { expect, mock, test } from 'claude-code/testing'

const SITE = {
  plugin: 'footer-status',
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
