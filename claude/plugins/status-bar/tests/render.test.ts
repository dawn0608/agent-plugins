import { expect, mock, test } from 'claude-code/testing'

const SITE = {
  plugin: 'status-bar',
  component: 'SessionMode',
  props: { modes: [] as string[] },
  surface: 'terminal' as const,
  viewport: { columns: 120, rows: 40 },
}

const MESSAGE = { role: 'user', text: 'summary', toolUses: [] }

function stubSession(on: any, percent: number | undefined, breakdownPercent = percent) {
  on('session.model', () => ({ value: 'claude-sonnet-5-5' }))
  const context: Record<string, unknown> = { window: 1000000 }
  if (percent !== undefined) context.percent = percent
  if (breakdownPercent !== undefined) context.breakdown = { percentage: breakdownPercent }
  on('session.usage', () => ({
    value: { startedAt: 0, context, rateLimits: [] },
  }))
}

function collectTexts(node: any): string[] {
  if (Array.isArray(node)) return node.flatMap(collectTexts)
  if (typeof node === 'string') return [node]
  if (!node || typeof node !== 'object') return []
  return (node.children ?? []).flatMap(collectTexts)
}

test('draws the model first and the colored context bar last', async ($, on) => {
  stubSession(on, 78)
  const ui = await $.ui.mount(SITE)

  expect(await ui.keepsBeneath()).toBe(true)
  const model = await ui.find({ type: 'Text', text: 'claude-sonnet-5-5' })
  expect(model).toBeDefined()
  expect(model?.props.color).toBe('claude')
  expect(model?.props.dimColor).toBe(undefined)
  const context = await ui.find({ type: 'Text', text: '78%' })
  expect(context).toBeDefined()
  expect(context?.props.color).toBe('yellow')
  const fill = await ui.find({ type: 'Text', text: /^▬{6}$/ })
  const singleCells = await ui.findAll({ type: 'Text', text: /^▬$/ })
  const track = singleCells.find(node => node.props.color === '#999999')
  expect(fill?.props.weight).toBe('bold')
  expect(track?.props.weight).toBe('bold')
  expect(context?.props.weight).toBe(undefined)
  expect(collectTexts(await ui.drawn())).toEqual([
    'claude-sonnet-5-5',
    ' ‧ ',
    '▬▬▬▬▬▬',
    '▬',
    '▬',
    ' 78%',
  ])
  await ui.unmount()
})

test('draws no context at all before the first reading', async ($, on) => {
  stubSession(on, undefined)
  const ui = await $.ui.mount(SITE)

  expect(await ui.find({ type: 'Text', text: /[▬╾━]/ })).toBe(undefined)
  expect(collectTexts(await ui.drawn())).toEqual(['claude-sonnet-5-5'])
  await ui.unmount()
})

test('uses the /context window, not the status-line percent', async ($, on) => {
  // The status line divides by the model's whole million-token window;
  // /context divides by the 100k compaction window and rounds differently.
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'm' }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {
        tokens: 17000,
        window: 1000000,
        percent: 2,
        breakdown: { rawMaxTokens: 100000, percentage: 17 },
      },
      rateLimits: [],
    },
  }))
  const ui = await $.ui.mount(SITE)

  const context = await ui.find({ type: 'Text', text: ' 17%' })
  expect(context).toBeDefined()
  expect(context?.props.color).toBe('green')
  expect(await ui.find({ type: 'Text', text: / 2%/ })).toBe(undefined)
  await ui.unmount()
})

test('draws the directory name dim at the left of the status', async ($, on) => {
  on('session.cwd', () => ({ value: '/work/project' }))
  stubSession(on, 20)
  const ui = await $.ui.mount(SITE)

  const dir = await ui.find({ type: 'Text', text: 'project' })
  expect(dir).toBeDefined()
  expect(dir?.props.dimColor).toBe(true)
  await ui.unmount()
})

test('separates directory, model, effort, and context with lower-set dots', async ($, on) => {
  on('session.start', () => ({ cwd: '/work/project' }))
  on('session.cwd', () => ({ value: '/work/project' }))
  mock.env(on, { CLAUDE_CODE_EFFORT_LEVEL: 'max' })
  stubSession(on, 78)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/project' })
  const ui = await $.ui.mount(SITE)
  expect(collectTexts(await ui.drawn())).toEqual([
    'project',
    ' ‧ ',
    'claude-sonnet-5-5',
    ' ‧ ',
    'max',
    ' ‧ ',
    '▬▬▬▬▬▬',
    '▬',
    '▬',
    ' 78%',
  ])
  await ui.unmount()
})

test('keeps effort but no context before the first reading', async ($, on) => {
  on('session.start', () => ({ cwd: '/work/project' }))
  on('session.cwd', () => ({ value: '/work/project' }))
  mock.env(on, { CLAUDE_CODE_EFFORT_LEVEL: 'max' })
  stubSession(on, undefined)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/project' })

  const ui = await $.ui.mount(SITE)
  expect(collectTexts(await ui.drawn())).toEqual([
    'project',
    ' ‧ ',
    'claude-sonnet-5-5',
    ' ‧ ',
    'max',
  ])
  await ui.unmount()
})

test('a live response divides its tokens by the /context window', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'claude-sonnet-5-5' }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {
        tokens: 23163,
        window: 1000000,
        percent: 2,
        breakdown: { rawMaxTokens: 786432, percentage: 9 },
      },
      rateLimits: [],
    },
  }))
  const ui = await $.ui.mount(SITE)

  const context = await ui.find({ type: 'Text', text: ' 3%' })
  expect(context).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 9%' })).toBe(undefined)
  await ui.unmount()
})

test('before a response the exact full breakdown fills the ring', async ($, on) => {
  let fullCalls = 0
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'claude-sonnet-5-5' }))
  on('session.usage', ($, e) => {
    if (e.breakdown === 'full') {
      fullCalls += 1
      return {
        value: {
          startedAt: 0,
          context: {
            window: 1000000,
            breakdown: { rawMaxTokens: 786432, percentage: 2, totalTokens: 18000 },
          },
          rateLimits: [],
        },
      }
    }
    return {
      value: {
        startedAt: 0,
        context: {
          window: 1000000,
          breakdown: { rawMaxTokens: 786432, percentage: 3 },
        },
        rateLimits: [],
      },
    }
  })

  const clock = mock.clock(on)
  const ui = await $.ui.mount(SITE)
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: ' 2%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 3%' })).toBe(undefined)
  expect(fullCalls).toBe(1)
  await ui.unmount()
})

test('keeps the summary estimate when the full breakdown is unavailable', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'm' }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {
        window: 1000000,
        breakdown: { rawMaxTokens: 786432, percentage: 3 },
      },
      rateLimits: [],
    },
  }))
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))

  const clock = mock.clock(on)
  const ui = await $.ui.mount(SITE)
  await clock.settle()

  expect(await ui.find({ type: 'Text', text: ' 3%' })).toBeDefined()
  await ui.unmount()
})

test('a clear drops the old figure and draws the new full one', async ($, on) => {
  let session = 'old'
  let tokens: number | undefined = 500000
  on('classic.SessionStart', () => ({ value: {} }))
  on('session.id', () => ({ value: session }))
  on('session.model', () => ({ value: 'm' }))
  on('session.usage', ($, e) => {
    if (e.breakdown === 'full') {
      return {
        value: {
          startedAt: 0,
          context: {
            window: 1000000,
            breakdown: { rawMaxTokens: 786432, percentage: 2, totalTokens: 18000 },
          },
          rateLimits: [],
        },
      }
    }
    if (tokens === undefined) {
      return {
        value: {
          startedAt: 0,
          context: {
            window: 1000000,
            breakdown: { rawMaxTokens: 786432, percentage: 3 },
          },
          rateLimits: [],
        },
      }
    }
    return {
      value: {
        startedAt: 0,
        context: {
          tokens,
          window: 1000000,
          percent: 50,
          breakdown: { rawMaxTokens: 786432, percentage: 64 },
        },
        rateLimits: [],
      },
    }
  })
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  const clock = mock.clock(on)

  const ui = await $.ui.mount(SITE)
  expect(await ui.find({ type: 'Text', text: /64%/ })).toBeDefined()

  session = 'new'
  tokens = undefined
  await $.classic.SessionStart({ source: 'clear' })
  await clock.settle()

  expect(await ui.find({ type: 'Text', text: /64%/ })).toBe(undefined)
  expect(await ui.find({ type: 'Text', text: ' 2%' })).toBeDefined()
  await ui.unmount()
})

test('a compaction in progress hides the old figure until it ends', async ($, on) => {
  let tokens: number | undefined = 500000
  let release: (() => void) | undefined
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'm' }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context:
        tokens === undefined
          ? { window: 1000000 }
          : {
              tokens,
              window: 1000000,
              percent: 50,
              breakdown: { rawMaxTokens: 786432, percentage: 64 },
            },
      rateLimits: [],
    },
  }))
  on('session.measure', () => ({ changed: ['context'] }))
  on('session.compact', async () => {
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return { messages: [MESSAGE] }
  })
  const clock = mock.clock(on)

  const ui = await $.ui.mount(SITE)
  expect(await ui.find({ type: 'Text', text: /64%/ })).toBeDefined()

  const running = $.session.compact({ trigger: 'manual', messages: [MESSAGE] })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /64%/ })).toBe(undefined)

  // The host can measure the old window while compaction is still running.
  await $.session.measure({ context: { window: 1000000, tokens }, rateLimits: [], changed: ['context'] })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /64%/ })).toBe(undefined)
  tokens = undefined
  release?.()
  await running
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /64%/ })).toBe(undefined)
  await ui.unmount()
})

test('keeps existing session mode labels in front of the status', async ($, on) => {
  stubSession(on, 20)
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['focus & memory paused'] }))
  const ui = await $.ui.mount({
    ...SITE,
    props: { modes: ['focus', 'memory paused'] },
  })

  expect(await ui.find({ type: 'Text', text: 'focus & memory paused' })).toBeDefined()
  await ui.unmount()
})

test('a failed full reading retries and replaces the estimate with the exact figure', async ($, on) => {
  let fullCalls = 0
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'm' }))
  on('session.usage', ($, e) => {
    if (e.breakdown === 'full') {
      fullCalls += 1
      if (fullCalls === 1) {
        return {
          value: {
            startedAt: 0,
            context: { window: 1000000, breakdown: { rawMaxTokens: 786432 } },
            rateLimits: [],
          },
        }
      }
      return {
        value: {
          startedAt: 0,
          context: {
            window: 1000000,
            breakdown: { rawMaxTokens: 786432, percentage: 2, totalTokens: 18000 },
          },
          rateLimits: [],
        },
      }
    }
    return {
      value: {
        startedAt: 0,
        context: {
          window: 1000000,
          breakdown: { rawMaxTokens: 786432, percentage: 3 },
        },
        rateLimits: [],
      },
    }
  })
  const clock = mock.clock(on)
  const ui = await $.ui.mount(SITE)
  await clock.settle()

  expect(fullCalls).toBe(1)
  expect(await ui.find({ type: 'Text', text: ' 3%' })).toBeDefined()

  await clock.advance(5000)
  await clock.settle()

  expect(fullCalls).toBe(2)
  expect(await ui.find({ type: 'Text', text: ' 2%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 3%' })).toBe(undefined)
  await ui.unmount()
})

test('a compaction retries the exact reading without waiting out a prior failure', async ($, on) => {
  let fullCalls = 0
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'm' }))
  on('session.usage', ($, e) => {
    if (e.breakdown === 'full') {
      fullCalls += 1
      if (fullCalls === 1) {
        return {
          value: {
            startedAt: 0,
            context: { window: 1000000, breakdown: { rawMaxTokens: 786432 } },
            rateLimits: [],
          },
        }
      }
      return {
        value: {
          startedAt: 0,
          context: {
            window: 1000000,
            breakdown: { rawMaxTokens: 786432, percentage: 2, totalTokens: 18000 },
          },
          rateLimits: [],
        },
      }
    }
    return {
      value: {
        startedAt: 0,
        context: {
          window: 1000000,
          breakdown: { rawMaxTokens: 786432, percentage: 3 },
        },
        rateLimits: [],
      },
    }
  })
  on('session.compact', () => ({ messages: [MESSAGE] }))
  const clock = mock.clock(on)
  const ui = await $.ui.mount(SITE)
  await clock.settle()
  expect(fullCalls).toBe(1)
  expect(await ui.find({ type: 'Text', text: ' 3%' })).toBeDefined()

  await $.session.compact({ trigger: 'manual', messages: [MESSAGE] })
  await clock.settle()

  expect(fullCalls).toBe(2)
  expect(await ui.find({ type: 'Text', text: ' 2%' })).toBeDefined()
  await ui.unmount()
})

test('a rewind drops the stale live figure and draws the exact one until a response', async ($, on) => {
  let turns = 3
  let fullCalls = 0
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'm' }))
  on('session.turns', () => ({ value: turns }))
  on('session.usage', ($, e) => {
    if (e.breakdown === 'full') {
      fullCalls += 1
      return {
        value: {
          startedAt: 0,
          context: {
            window: 1000000,
            breakdown: { rawMaxTokens: 786432, percentage: 10, totalTokens: 78643 },
          },
          rateLimits: [],
        },
      }
    }
    return {
      value: {
        startedAt: 0,
        context: {
          tokens: 500000,
          window: 1000000,
          percent: 50,
          breakdown: { rawMaxTokens: 786432, percentage: 64 },
        },
        rateLimits: [],
      },
    }
  })
  on('turn.complete', () => ({ text: '' }))
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  const clock = mock.clock(on)
  const ui = await $.ui.mount(SITE)

  expect(await ui.find({ type: 'Text', text: ' 64%' })).toBeDefined()

  await clock.advance(1000)
  await clock.settle()
  turns = 2
  await clock.advance(1000)
  await clock.settle()

  expect(fullCalls).toBe(1)
  expect(await ui.find({ type: 'Text', text: ' 10%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 64%' })).toBe(undefined)

  await $.turn.complete({ turnId: 't', answer: 'ok', durationMs: 1, isAborted: true, usage: null })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: ' 10%' })).toBeDefined()

  await $.turn.complete({ turnId: 't', answer: 'ok', durationMs: 1, isAborted: false, usage: null })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: ' 64%' })).toBeDefined()
  await ui.unmount()
})

test('a transient undefined model keeps the previous model and exact reading', async ($, on) => {
  let model: string | undefined = 'claude-sonnet-5-5'
  let fullCalls = 0
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: model }))
  on('session.usage', ($, e) => {
    if (e.breakdown === 'full') {
      fullCalls += 1
      return {
        value: {
          startedAt: 0,
          context: {
            window: 1000000,
            breakdown: { rawMaxTokens: 786432, percentage: 5, totalTokens: 39321 },
          },
          rateLimits: [],
        },
      }
    }
    return {
      value: {
        startedAt: 0,
        context: { window: 1000000, breakdown: { rawMaxTokens: 786432, percentage: 7 } },
        rateLimits: [],
      },
    }
  })
  on('classic.CwdChanged', () => ({ value: {} }))
  const clock = mock.clock(on)
  const ui = await $.ui.mount(SITE)
  await clock.settle()
  expect(fullCalls).toBe(1)
  expect(await ui.find({ type: 'Text', text: 'claude-sonnet-5-5' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 5%' })).toBeDefined()

  model = undefined
  await $.classic.CwdChanged({ old_cwd: '/a', new_cwd: '/b' })
  await clock.settle()
  expect(fullCalls).toBe(1)
  expect(await ui.find({ type: 'Text', text: 'claude-sonnet-5-5' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 5%' })).toBeDefined()
  await ui.unmount()
})
