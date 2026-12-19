import { expect, test } from 'claude-code/testing'
import {
  colorFor,
  percentLabel,
  normalizeEffort,
  savedEffortFrom,
  contextPercentFrom,
  dirName,
  displayWidth,
  mergedEffort,
  composeStatus,
} from '../hooks/status.js'

type StatusPart = ReturnType<typeof composeStatus>[number]

function contextAt(percent: number, columns = 120): StatusPart {
  return composeStatus({ percent, columns }).find((part: StatusPart) => part.kind === 'context')!
}

function rowWidth(parts: StatusPart[]): number {
  return (
    parts.reduce((sum, part) => sum + displayWidth(part.text), 0) +
    Math.max(0, parts.length - 1) * 3
  )
}

test('70% has five full cells, one 60% tinted cell and two track cells of equal height', () => {
  expect(contextAt(70).runs).toEqual([
    { text: '▬'.repeat(5), color: '#f5d90a', weight: 'bold' },
    { text: '▬', color: '#d0bf43', weight: 'bold' },
    { text: '▬▬', color: '#999999', weight: 'bold' },
    { text: ' 70%', color: 'yellow' },
  ])
  expect(contextAt(0).runs).toEqual([
    { text: '▬'.repeat(8), color: '#999999', weight: 'bold' },
    { text: ' 0%', color: 'green' },
  ])
  expect(contextAt(100).runs).toEqual([
    { text: '▬'.repeat(8), color: '#e5484d', weight: 'bold' },
    { text: ' 100%', color: 'red' },
  ])
})

test('the bar, label and threshold agree after rounding and clamping', () => {
  expect(contextAt(69.6).runs).toEqual(contextAt(70).runs)
  expect(contextAt(69.6).runs?.[0]?.color).toBe('#f5d90a')
  expect(contextAt(89.5).runs).toEqual(contextAt(90).runs)
  expect(contextAt(89.5).runs?.[0]?.color).toBe('#e5484d')
  expect(contextAt(-0.9).runs).toEqual(contextAt(0).runs)
  expect(contextAt(103).runs).toEqual(contextAt(100).runs)
})

test('every percent uses a continuous bar with at most one proportionally tinted cell', () => {
  for (const columns of [6, 12, 29, 269]) {
    const width = Math.min(8, columns - 5)
    for (let percent = 0; percent <= 100; percent++) {
      const runs = (contextAt(percent, columns).runs ?? []).slice(0, -1)
      expect(runs.map((run: { text: string }) => run.text).join('')).toBe('▬'.repeat(width))
      const full = percent < 70 ? '#46a758' : percent < 90 ? '#f5d90a' : '#e5484d'
      const units = width * percent
      let fullCells = 0
      let transitionCells = 0
      let trackCells = 0
      for (const run of runs) {
        if (run.color === full) fullCells += run.text.length
        else if (run.color === '#999999') trackCells += run.text.length
        else {
          transitionCells += run.text.length
          const rgb = [1, 3, 5].map((i) => parseInt((run.color ?? '').slice(i, i + 2), 16))
          const ink = [1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16))
          for (let i = 0; i < 3; i++) {
            const expected = 153 + ((ink[i] ?? 0) - 153) * ((units % 100) / 100)
            expect(Math.abs((rgb[i] ?? 0) - expected) <= 0.501).toBe(true)
          }
        }
      }
      expect(fullCells).toBe(Math.floor(units / 100))
      expect(transitionCells).toBe(units % 100 === 0 ? 0 : 1)
      expect(trackCells).toBe(width - Math.ceil(units / 100))
    }
  }
})

test('a very narrow viewport keeps the percentage on one line', () => {
  expect(contextAt(100, 12).text).toBe('▬▬▬▬▬▬▬ 100%')
  expect(contextAt(100, 5).text).toBe('100%')
})

test('colorFor uses green below 70, yellow through 89, red from 90', () => {
  expect(colorFor(undefined)).toBe(undefined)
  expect(colorFor(0)).toBe('green')
  expect(colorFor(50)).toBe('green')
  expect(colorFor(69)).toBe('green')
  expect(colorFor(70)).toBe('yellow')
  expect(colorFor(80)).toBe('yellow')
  expect(colorFor(89)).toBe('yellow')
  expect(colorFor(90)).toBe('red')
  expect(colorFor(100)).toBe('red')
})

test('percentLabel rounds to a whole percent', () => {
  expect(percentLabel(undefined)).toBe('')
  expect(percentLabel(78)).toBe('78%')
  expect(percentLabel(78.6)).toBe('79%')
})

test('normalizeEffort drops unset markers and keeps levels', () => {
  expect(normalizeEffort(undefined)).toBe(undefined)
  expect(normalizeEffort('')).toBe(undefined)
  expect(normalizeEffort('auto')).toBe(undefined)
  expect(normalizeEffort('unset')).toBe(undefined)
  expect(normalizeEffort('max')).toBe('max')
  expect(normalizeEffort(4096)).toBe('4096')
})

test('savedEffortFrom prefers per-model effortLevel over global effortLevel', () => {
  const settings = {
    effortLevel: 'high',
    modelSettings: {
      'model-low': { effortLevel: 'low' },
      'model-auto': { effortLevel: 'auto' },
    },
  }
  expect(savedEffortFrom(settings, 'model-low')).toBe('low')
  expect(savedEffortFrom(settings, 'model-auto')).toBe(undefined)
  expect(savedEffortFrom(settings, 'model-other')).toBe('high')
  expect(savedEffortFrom(settings, undefined)).toBe('high')
  expect(savedEffortFrom(undefined, 'model-low')).toBe(undefined)
})

test('mergedEffort lets the env outrank and keeps a running effort', () => {
  expect(mergedEffort({ env: 'max', saved: 'medium', fromTurn: true, current: 'high' })).toBe('max')
  expect(mergedEffort({ env: undefined, saved: 'medium', fromTurn: true, current: 'high' })).toBe(
    'high',
  )
  expect(mergedEffort({ env: undefined, saved: 'medium', fromTurn: false, current: 'high' })).toBe(
    'medium',
  )
  expect(
    mergedEffort({ env: undefined, saved: undefined, fromTurn: false, current: 'high' }),
  ).toBe(undefined)
})

test('contextPercentFrom divides the response tokens by the /context window', () => {
  // /context shows 23.1k / 786.4k as 3%, while the status line's whole 1M
  // window would be 2%. The compaction window is the /context figure.
  const percent = contextPercentFrom({
    usage: {
      context: {
        tokens: 23163,
        window: 1000000,
        percent: 2,
        breakdown: { rawMaxTokens: 786432, percentage: 3 },
      },
    },
  })
  expect(Math.round(percent as number)).toBe(3)
})

test('contextPercentFrom uses the exact full reading before a response', () => {
  expect(
    contextPercentFrom({
      usage: { context: { window: 1000000 } },
      exact: 2,
    }),
  ).toBe(2)
})

test('contextPercentFrom keeps the estimate only when the exact figure is unavailable', () => {
  const usage = { context: { window: 1000000 } }
  expect(contextPercentFrom({ usage, fallback: 3 })).toBe(3)
  expect(contextPercentFrom({ usage, exact: 2, fallback: 3 })).toBe(2)
})

test('contextPercentFrom ignores live tokens that predate a rewind', () => {
  const usage = {
    context: {
      tokens: 500000,
      window: 1000000,
      percent: 64,
      breakdown: { rawMaxTokens: 786432 },
    },
  }
  expect(contextPercentFrom({ usage, exact: 10, ignoreTokens: true })).toBe(10)
  expect(contextPercentFrom({ usage, fallback: 9, ignoreTokens: true })).toBe(9)
  expect(contextPercentFrom({ usage, ignoreTokens: true })).toBe(undefined)
})

test('contextPercentFrom falls back to the status line without a breakdown', () => {
  expect(
    contextPercentFrom({ usage: { context: { tokens: 10, percent: 7, window: 100 } } }),
  ).toBe(7)
  expect(contextPercentFrom({ usage: undefined, exact: 4 })).toBe(4)
  expect(contextPercentFrom({ usage: undefined })).toBe(undefined)
})

test('dirName keeps the last path segment and the root across POSIX and Windows paths', () => {
  expect(dirName(undefined)).toBe(undefined)
  expect(dirName('')).toBe(undefined)
  expect(dirName('/work/project')).toBe('project')
  expect(dirName('/work/project/')).toBe('project')
  expect(dirName('relative/foo')).toBe('foo')
  expect(dirName('/')).toBe('/')
  expect(dirName('C:\\work\\project')).toBe('project')
  expect(dirName('C:\\work\\project\\')).toBe('project')
  expect(dirName('C:/work/project')).toBe('project')
  expect(dirName('C:\\')).toBe('C:')
})

test('composeStatus orders dir, model, effort, then context', () => {
  const parts = composeStatus({
    dir: 'project',
    model: 'claude-sonnet-5-5',
    effort: 'max',
    percent: 78,
    columns: 120,
  })
  expect(parts.map((part: StatusPart) => part.text)).toEqual([
    'project',
    'claude-sonnet-5-5',
    'max',
    '▬▬▬▬▬▬▬▬ 78%',
  ])
  expect(parts.map((part: StatusPart) => part.kind)).toEqual([
    'dir',
    'model',
    'effort',
    'context',
  ])
  expect(parts[0]?.color).toBe(undefined)
  expect(parts[1]?.color).toBe('claude')
  expect(parts[3]?.runs?.[0]?.color).toBe('#f5d90a')
})

test('composeStatus drops the dir and model when narrow and the effort when narrower', () => {
  const modelDropped = composeStatus({
    dir: 'project',
    model: 'm',
    effort: 'max',
    percent: 20,
    columns: 49,
  })
  expect(modelDropped.map((part: StatusPart) => part.text)).toEqual(['max', '▬▬▬▬▬▬▬▬ 20%'])

  const effortDropped = composeStatus({
    dir: 'project',
    model: 'm',
    effort: 'max',
    percent: 20,
    columns: 29,
  })
  expect(effortDropped.map((part: StatusPart) => part.text)).toEqual(['▬▬▬▬▬▬▬▬ 20%'])
})

test('composeStatus truncates long dir and model names to fit narrow viewports', () => {
  const parts = composeStatus({
    dir: 'my-very-long-monorepo-workspace-name',
    model: 'claude-opus-4-6-enterprise[1m]',
    effort: 'high',
    percent: 78,
    columns: 55,
  })
  expect(rowWidth(parts)).toBeLessThanOrEqual(55)
  const dirPart = parts.find((part: StatusPart) => part.kind === 'dir')
  const modelPart = parts.find((part: StatusPart) => part.kind === 'model')
  expect(dirPart?.text.endsWith('…')).toBe(true)
  expect(modelPart?.text.endsWith('…')).toBe(true)

  // With a large reserved balance width on a 50-col viewport, dir drops before model.
  const tight = composeStatus({
    dir: 'very-long-directory-name',
    model: 'deepseek-flash[1m]',
    effort: 'max',
    percent: 78,
    columns: 50,
    reserved: 18,
  })
  expect(rowWidth(tight) + 18).toBeLessThanOrEqual(50)
  expect(tight.find((part: StatusPart) => part.kind === 'dir')).toBe(undefined)
  expect(tight.find((part: StatusPart) => part.kind === 'model')).toBeDefined()
})

test('composeStatus draws no context segment without a reading', () => {
  const parts = composeStatus({
    dir: 'project',
    model: 'm',
    effort: undefined,
    percent: undefined,
    columns: 120,
  })
  expect(parts.map((part: StatusPart) => part.text)).toEqual(['project', 'm'])
  expect(parts.map((part: StatusPart) => part.kind)).toEqual(['dir', 'model'])
})

test('composeStatus omits the dir when it is unknown', () => {
  const parts = composeStatus({ model: 'm', effort: 'max', percent: 42, columns: 120 })
  expect(parts.map((part: StatusPart) => part.text)).toEqual(['m', 'max', '▬▬▬▬▬▬▬▬ 42%'])
})

test('composeStatus keeps model and effort, then adds context once read', () => {
  const before = composeStatus({ model: 'm', effort: 'max', percent: undefined, columns: 120 })
  expect(before.map((part: StatusPart) => part.text)).toEqual(['m', 'max'])

  const after = composeStatus({ model: 'm', effort: 'max', percent: 42, columns: 120 })
  expect(after.map((part: StatusPart) => part.text)).toEqual(['m', 'max', '▬▬▬▬▬▬▬▬ 42%'])
})
