export const BAR_WIDTH = 8
const BAR_CELL = '▬'
const TRACK_GRAY = 0x99
// Use explicit endpoints so the fractional cell blends between the same two
// inks the adjacent cells actually draw. Keep the percentage in its native color.
const BAR_RGB = {
  green: [0x46, 0xa7, 0x58],
  yellow: [0xf5, 0xd9, 0x0a],
  red: [0xe5, 0x48, 0x4d],
}

function barInk(color, fraction) {
  const channels = BAR_RGB[color].map(channel => {
    const value = Math.round(TRACK_GRAY + (channel - TRACK_GRAY) * fraction)
    return value.toString(16).padStart(2, '0')
  })
  return '#' + channels.join('')
}

export function barFor(percent, width = BAR_WIDTH) {
  const used = Math.min(100, Math.max(0, percent || 0)) * width
  return {
    filled: BAR_CELL.repeat(Math.floor(used / 100)),
    fraction: (used % 100) / 100,
    track: BAR_CELL.repeat(width - Math.ceil(used / 100)),
  }
}

// The window here is the auto-compact window, and compaction fires at
// `window - 13000` tokens (~98% of it): red from 90 leaves about 10% of the
// window (~78k tokens) to act, matching Claude Code's own context ring
// (warning at 75, critical at 90) and the status-line docs' example
// (<70 green, 70-90 yellow, >=90 red). Yellow at 50, as before, was half a
// window early and desensitised the colour.
export const YELLOW_AT = 70
export const RED_AT = 90

export function colorFor(percent) {
  if (!Number.isFinite(percent)) return undefined
  if (percent < YELLOW_AT) return 'green'
  if (percent < RED_AT) return 'yellow'
  return 'red'
}

export function percentLabel(percent) {
  if (!Number.isFinite(percent)) return ''
  return `${Math.round(percent)}%`
}

export function normalizeEffort(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value !== 'string') return undefined
  const level = value.trim()
  if (level === '' || level === 'auto' || level === 'unset') return undefined
  return level
}

export function savedEffortFrom(settings, model) {
  if (!settings || typeof settings !== 'object') return undefined
  if (typeof model === 'string' && model !== '') {
    const perModel = settings.modelSettings?.[model]?.effortLevel
    if (perModel !== undefined && perModel !== null) {
      return normalizeEffort(perModel)
    }
  }
  return normalizeEffort(settings.effortLevel)
}

// What a settings merge leaves the effort at: `CLAUDE_CODE_EFFORT_LEVEL`
// outranks every in-session pick, and a level a turn already ran at is in
// force until the next request, so a saved preference must not replace it.
export function mergedEffort({ env, saved, fromTurn, current }) {
  const fromEnv = normalizeEffort(env)
  if (fromEnv !== undefined) return fromEnv
  if (fromTurn) return current
  return normalizeEffort(saved)
}

// The /context percentage for the live window. `/context` divides the last
// response's input tokens by the compaction window (`rawMaxTokens`); before a
// response there is no such figure, and the caller passes the exact reading a
// `full` breakdown gave for this session, which is what /context would draw.
//
// `ignoreTokens` drops a live figure that predates a rewind: it describes a
// response the restored conversation no longer holds, so only the exact full
// reading (or, after a failed one, its estimate) may answer.
export function contextPercentFrom({ usage, exact, fallback, ignoreTokens = false }) {
  const context = ignoreTokens ? undefined : usage?.context
  if (context === undefined) {
    if (Number.isFinite(exact)) return exact
    return Number.isFinite(fallback) ? fallback : undefined
  }

  const tokens = context.tokens
  const breakdown = context.breakdown
  if (Number.isFinite(tokens)) {
    const rawMax = breakdown?.rawMaxTokens
    if (Number.isFinite(rawMax) && rawMax > 0) return (tokens / rawMax) * 100
    if (Number.isFinite(breakdown?.percentage)) return breakdown.percentage
  }
  if (Number.isFinite(exact)) return exact
  if (Number.isFinite(fallback)) return fallback
  if (Number.isFinite(context.percent)) return context.percent
  return undefined
}

// The last segment of the session's directory: `/work/project` shows
// as `project`, and the root as `/`.
export function dirName(path) {
  if (typeof path !== 'string' || path === '') return undefined
  const segments = path.split(/[\\/]+/).filter(Boolean)
  if (segments.length === 0) return path[0] || undefined
  return segments[segments.length - 1]
}

export function composeStatus({ dir, model, effort, percent, columns }) {
  const parts = []
  if (columns >= 50 && dir) parts.push({ kind: 'dir', text: dir })
  if (columns >= 50 && model) parts.push({ kind: 'model', text: model, color: 'claude' })
  if (columns >= 30 && effort) parts.push({ kind: 'effort', text: effort })

  // No reading yet (a fresh session, or one just cleared or compacted): draw
  // no context segment at all rather than a bare circle.
  if (Number.isFinite(percent)) {
    const displayed = Math.min(100, Math.max(0, Math.round(percent)))
    const label = percentLabel(displayed)
    // Reserve the same space for 0% and 100% so the bar stays still on redraw.
    const width = Math.max(0, Math.min(BAR_WIDTH, columns - 5))
    const { filled, fraction, track } = barFor(displayed, width)
    const color = colorFor(displayed)
    const runs = []
    if (filled) runs.push({ text: filled, color: barInk(color, 1), weight: 'bold' })
    if (fraction) runs.push({ text: BAR_CELL, color: barInk(color, fraction), weight: 'bold' })
    if (track) runs.push({ text: track, color: barInk(color, 0), weight: 'bold' })
    runs.push({ text: width ? ` ${label}` : label, color })
    parts.push({ kind: 'context', text: runs.map((run) => run.text).join(''), runs })
  }
  return parts
}
