import {
  composeStatus,
  contextPercentFrom,
  dirName,
  mergedEffort,
  normalizeEffort,
  savedEffortFrom,
} from './status.js'
import {
  composeBalance,
  parseDeepSeekBalance,
  resolveDeepSeekConfig,
} from './balance.js'

const POLL_MS = 1000
const TRANSITION_TIMEOUT_MS = 5000
const FULL_RETRY_MS = 5000
const FULL_RETRY_MAX_MS = 60000
const FULL_RETRY_ATTEMPTS = 5
const BALANCE_REFRESH_MS = 60000
const BALANCE_TURN_COOLDOWN_MS = 10000
const BALANCE_INITIAL_RETRY_MS = 3000
const BALANCE_RETRY_MS = 30000
const BALANCE_RETRY_MAX_MS = 300000

let currentEffort
let currentModel
let effortModel
let effortLoaded = false
// The effort a main-loop turn ran at: in force until the next request, so a
// settings merge must not replace it with a saved preference.
let effortFromTurn = false
let knownSessionId
// The transcript's user-turn count as last polled: a decrease within one
// session is a rewind, which leaves the live token figure describing a
// response the conversation no longer holds.
let knownTurns
// Draw the exact full reading instead of the live figure until a main-loop
// turn answers again after such a rewind.
let liveTokensStale = false
// The exact /context reading for a window that has no API response yet (a fresh
// session, or one just cleared or compacted): what a `full` breakdown answered,
// kept until the session, model, or window changes.
let fullReading
let fullInFlight
let fullGeneration = 0
// A failed full reading retries on a timer, backing off, instead of waiting
// for the next event: a quiet session would otherwise keep the less exact
// summary figure indefinitely.
let fullFailedKey = ''
let fullRetryTimer
let fullRetryAt = 0
let fullRetryDelay = FULL_RETRY_MS
let fullRetryCount = 0
// A clear/resume has begun and the next session is not ready to draw yet, or a
// main-thread compaction is rewriting the window: draw no context figure rather
// than the one that belonged to the state being replaced.
let transitioning = false
let compacting = false
let transitionTimer
let pollTimer
let pollInFlight = false
let pollGeneration = 0
let pollKey
let lastMeasurement
// Counts the classic SessionStart hooks seen: a compaction raises one before
// its own `next(e)` returns, so the post-compaction reset runs only if it did
// not already happen.
let sessionStartSeq = 0
// DeepSeek account balance shown in the bottom-left footer (`PromptHint`) when
// `ANTHROPIC_BASE_URL` targets `api.deepseek.com`.
let currentBalance
let balanceInFlight
let balanceGeneration = 0
let balanceNextAt = 0
let balanceLastSuccessAt = 0
let balanceRetryDelay = BALANCE_INITIAL_RETRY_MS
let balanceTimer
let balancePendingAfterTurn = false
let balanceConfigUrl
let balanceConfigToken

async function readEffort($, settings, model = currentModel) {
  const env = normalizeEffort(await $.env.get('CLAUDE_CODE_EFFORT_LEVEL'))
  if (env !== undefined) return env
  const resolved = settings === undefined ? await $.settings.read() : settings
  const activeModel =
    model ??
    (resolved?.modelSettings ? await $.session.model().catch(() => undefined) : undefined)
  return savedEffortFrom(resolved, activeModel)
}

async function loadEffort($, { force = false } = {}) {
  if (effortLoaded && !force && (effortFromTurn || effortModel === currentModel)) return
  try {
    const targetModel = currentModel
    currentEffort = await readEffort($, undefined, targetModel)
    effortModel = targetModel
    effortLoaded = true
  } catch {
    effortLoaded = false
  }
}

function cancelTransitionTimer() {
  if (transitionTimer) {
    transitionTimer.cancel()
    transitionTimer = undefined
  }
}

function cancelFullRetry() {
  if (fullRetryTimer) {
    fullRetryTimer.cancel()
    fullRetryTimer = undefined
  }
}

function cancelBalanceTimer() {
  if (balanceTimer) {
    balanceTimer.cancel()
    balanceTimer = undefined
  }
}

function resetBalance({ keepValue = false } = {}) {
  if (!keepValue) currentBalance = undefined
  balanceInFlight = undefined
  balanceGeneration += 1
  balanceNextAt = 0
  balanceRetryDelay = currentBalance === undefined ? BALANCE_INITIAL_RETRY_MS : BALANCE_RETRY_MS
  balancePendingAfterTurn = false
  cancelBalanceTimer()
}

function sameBalanceConfig(config) {
  const nextUrl = config?.url
  const nextToken = config?.token
  return nextUrl === balanceConfigUrl && nextToken === balanceConfigToken
}

function rememberBalanceConfig(config) {
  balanceConfigUrl = config?.url
  balanceConfigToken = config?.token
}

function scheduleBalanceRefresh($, delay) {
  cancelBalanceTimer()
  balanceNextAt = Date.now() + delay
  const generation = balanceGeneration
  try {
    balanceTimer = $.clock.after(delay, () => {
      balanceTimer = undefined
      if (generation !== balanceGeneration) return
      balanceNextAt = 0
      requestBalanceRefresh($, { force: true })
    })
  } catch {
    balanceTimer = undefined
  }
}

async function readDeepSeekConfig($, settings) {
  const [envBaseUrl, envToken, envApiKey, envDeepSeekKey] = await Promise.all([
    $.env.get('ANTHROPIC_BASE_URL').catch(() => undefined),
    $.env.get('ANTHROPIC_AUTH_TOKEN').catch(() => undefined),
    $.env.get('ANTHROPIC_API_KEY').catch(() => undefined),
    $.env.get('DEEPSEEK_API_KEY').catch(() => undefined),
  ])
  const quick = resolveDeepSeekConfig({ envBaseUrl, envToken, envApiKey, envDeepSeekKey })
  if (quick) return quick
  if (typeof envBaseUrl === 'string' && envBaseUrl.trim() !== '') return null
  const resolved =
    settings === undefined ? await $.settings.read().catch(() => undefined) : settings
  const env = resolved?.env && typeof resolved.env === 'object' ? resolved.env : undefined
  return resolveDeepSeekConfig({
    envBaseUrl,
    settingsBaseUrl: env?.ANTHROPIC_BASE_URL,
    envToken,
    settingsToken: env?.ANTHROPIC_AUTH_TOKEN,
    envApiKey,
    settingsApiKey: env?.ANTHROPIC_API_KEY,
    envDeepSeekKey,
    settingsDeepSeekKey: env?.DEEPSEEK_API_KEY,
  })
}

function requestBalanceRefresh($, { force = false, settings } = {}) {
  if (balanceInFlight) {
    if (force) balancePendingAfterTurn = true
    return
  }
  if (!force && balanceNextAt > 0 && Date.now() < balanceNextAt) return

  const generation = balanceGeneration
  const flight = { generation }
  balanceInFlight = flight
  balancePendingAfterTurn = false

  void (async () => {
    const config = await readDeepSeekConfig($, settings)
    if (generation !== balanceGeneration) return
    rememberBalanceConfig(config)
    if (!config) {
      const hadBalance = currentBalance !== undefined
      currentBalance = undefined
      cancelBalanceTimer()
      balanceNextAt = Number.POSITIVE_INFINITY
      if (hadBalance) $.ui.invalidate('ui.render')
      return
    }

    let response
    try {
      response = await $.http.fetch(config.url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${config.token}`,
          Accept: 'application/json',
        },
      })
    } catch {
      if (generation !== balanceGeneration) return
      const delay = balanceRetryDelay
      balanceRetryDelay = Math.min(BALANCE_RETRY_MAX_MS, balanceRetryDelay * 2)
      scheduleBalanceRefresh($, delay)
      return
    }

    if (generation !== balanceGeneration) return

    if (response?.status === 401 || response?.status === 403) {
      balanceRetryDelay = BALANCE_RETRY_MAX_MS
      scheduleBalanceRefresh($, BALANCE_RETRY_MAX_MS)
      return
    }

    const parsed = response?.ok ? parseDeepSeekBalance(response.text) : undefined
    if (!parsed) {
      const delay = balanceRetryDelay
      balanceRetryDelay = Math.min(BALANCE_RETRY_MAX_MS, balanceRetryDelay * 2)
      scheduleBalanceRefresh($, delay)
      return
    }

    const changed = JSON.stringify(parsed) !== JSON.stringify(currentBalance)
    currentBalance = parsed
    balanceLastSuccessAt = Date.now()
    balanceRetryDelay = BALANCE_RETRY_MS
    scheduleBalanceRefresh($, BALANCE_REFRESH_MS)
    if (changed) $.ui.invalidate('ui.render')
  })()
    .catch(() => {})
    .finally(() => {
      if (balanceInFlight === flight) {
        balanceInFlight = undefined
        if (generation === balanceGeneration && balancePendingAfterTurn) {
          balancePendingAfterTurn = false
          scheduleBalanceRefresh($, BALANCE_TURN_COOLDOWN_MS)
        }
      }
    })
}

function triggerPostTurnBalance($) {
  if (balanceNextAt === Number.POSITIVE_INFINITY) return
  if (balanceInFlight) {
    balancePendingAfterTurn = true
    return
  }
  const elapsed = Date.now() - balanceLastSuccessAt
  if (balanceLastSuccessAt === 0 || elapsed >= BALANCE_TURN_COOLDOWN_MS) {
    requestBalanceRefresh($, { force: true })
  } else {
    scheduleBalanceRefresh($, BALANCE_TURN_COOLDOWN_MS - elapsed)
  }
}

function scheduleFullRetry($) {
  if (fullRetryCount >= FULL_RETRY_ATTEMPTS) {
    fullRetryAt = Number.POSITIVE_INFINITY
    return
  }
  const delay = fullRetryDelay
  fullRetryDelay = Math.min(FULL_RETRY_MAX_MS, fullRetryDelay * 2)
  fullRetryCount += 1
  fullRetryAt = Date.now() + delay
  const generation = fullGeneration
  try {
    fullRetryTimer = $.clock.after(delay, () => {
      fullRetryTimer = undefined
      if (generation !== fullGeneration) return
      fullRetryAt = 0
      $.ui.invalidate('ui.render')
    })
  } catch {
    fullRetryTimer = undefined
  }
}

function resetFullReading() {
  fullReading = undefined
  fullInFlight = undefined
  fullGeneration += 1
  fullFailedKey = ''
  fullRetryAt = 0
  fullRetryDelay = FULL_RETRY_MS
  fullRetryCount = 0
  cancelFullRetry()
}

function markSession(id) {
  if (id === undefined || id === knownSessionId) return false
  const switched = knownSessionId !== undefined
  knownSessionId = id
  pollGeneration += 1
  lastMeasurement = undefined
  knownTurns = undefined
  liveTokensStale = false
  resetFullReading()
  effortLoaded = false
  if (switched) effortFromTurn = false
  transitioning = false
  compacting = false
  cancelTransitionTimer()
  return true
}

// The /context figure for a window without a response costs one token-count
// request per tool and memory file, so it is read once per session state, in the
// background, and redrawn when it lands. A failure backs off instead of asking
// again on every draw.
function requestFullReading($, sessionId, model) {
  if (transitioning || compacting) return
  if (sessionId === undefined || model === undefined) return
  if (fullReading?.sessionId === sessionId && fullReading?.model === model) return

  const key = `${sessionId}\u0000${model}`
  if (fullInFlight?.key === key) return
  if (fullFailedKey === key && Date.now() < fullRetryAt) return

  const generation = fullGeneration
  const flight = { key, generation }
  fullInFlight = flight
  void $.session.usage({ breakdown: 'full' }).then(
    (usage) => {
      if (generation !== fullGeneration) return
      const breakdown = usage?.context?.breakdown
      if (Number.isFinite(breakdown?.percentage)) {
        fullFailedKey = ''
        fullRetryAt = 0
        fullRetryDelay = FULL_RETRY_MS
        fullRetryCount = 0
        cancelFullRetry()
        fullReading = {
          sessionId,
          model,
          percent: breakdown.percentage,
        }
        $.ui.invalidate('ui.render')
      } else {
        fullFailedKey = key
        scheduleFullRetry($)
        $.ui.invalidate('ui.render')
      }
    },
    () => {
      if (generation !== fullGeneration) return
      fullFailedKey = key
      scheduleFullRetry($)
      $.ui.invalidate('ui.render')
    },
  ).finally(() => {
    if (fullInFlight === flight) fullInFlight = undefined
  })
}

function measurementKey({ context, rateLimits }) {
  const windows = (rateLimits ?? []).map(({ kind, percentUsed, resetsAt }) =>
    JSON.stringify([kind, Math.round(percentUsed), resetsAt]),
  ).sort()
  return JSON.stringify([context?.percent, context?.tokens, context?.window, windows])
}

function startPolling($) {
  if (pollTimer) return
  try {
    pollTimer = $.clock.every(POLL_MS, async () => {
      if (pollInFlight) return
      pollInFlight = true
      const generation = pollGeneration
      try {
        const [id, model, cwd, turns, usage] = await Promise.all([
          $.session.id().catch(() => undefined),
          $.session.model().catch(() => undefined),
          $.session.cwd().catch(() => undefined),
          $.session.turns().catch(() => undefined),
          $.session.usage().catch(() => undefined),
        ])
        // A slow read from the previous session/model must not reset the new window.
        if (generation !== pollGeneration) return
        const key = JSON.stringify([id, model, cwd, turns, usage?.startedAt])
        const sessionChanged = markSession(id)
        let redraw = sessionChanged
        if (usage) {
          const measured = measurementKey(usage)
          if (measured !== lastMeasurement) redraw = true
          lastMeasurement = measured
        }
        if (model !== undefined && model !== currentModel) {
          const switched = currentModel !== undefined
          currentModel = model
          resetFullReading()
          if (switched) {
            effortFromTurn = false
            effortLoaded = false
          }
          redraw = true
        }
        // A rewind removes turns from the transcript; the live figure then
        // describes the response it dropped, so read the restored window anew.
        if (id !== undefined && turns !== undefined) {
          if (!sessionChanged && knownTurns !== undefined && turns < knownTurns) {
            liveTokensStale = true
            resetFullReading()
            redraw = true
          }
          knownTurns = turns
        }
        if (key !== pollKey) {
          pollKey = key
          redraw = true
        }
        if (redraw) $.ui.invalidate('ui.render')
      } finally {
        pollInFlight = false
      }
    })
  } catch {
    // A host with no clock still draws on the events above.
    pollTimer = undefined
  }
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    effortLoaded = false
    effortFromTurn = false
    await loadEffort($, { force: true })
    startPolling($)
    requestBalanceRefresh($)
    $.ui.invalidate('ui.render')
    return next(e)
  })

  // A clear or resume ends this session and the process goes on under another
  // one, without a session.start. Hide the old figure at once; the classic
  // SessionStart that follows the new session's bind is the reliable redraw,
  // and the poll catches a host that raises neither.
  on('session.end', async ($, e, next) => {
    pollGeneration += 1
    if (e.reason === 'clear' || e.reason === 'resume') {
      transitioning = true
      compacting = false
      knownTurns = undefined
      liveTokensStale = false
      resetFullReading()
      effortLoaded = false
      effortFromTurn = false
      $.ui.invalidate('ui.render')
      cancelTransitionTimer()
      try {
        transitionTimer = $.clock.after(TRANSITION_TIMEOUT_MS, () => {
          transitionTimer = undefined
          transitioning = false
          $.ui.invalidate('ui.render')
        })
      } catch {
        transitionTimer = undefined
      }
    }
    if (e.reason !== 'clear' && e.reason !== 'resume') {
      pollTimer?.cancel()
      pollTimer = undefined
      cancelTransitionTimer()
      resetFullReading()
      resetBalance({ keepValue: true })
    }
    const result = await next(e)
    if (e.reason === 'clear' || e.reason === 'resume') {
      $.ui.invalidate('ui.render')
    }
    return result
  })

  // Runs once per session, including after a /clear (source `clear`), a resume,
  // and a compaction (source `compact`), when the new state is bound and can be
  // read. This is the redraw that makes /clear reset immediately.
  on('classic.SessionStart', async ($, e, next) => {
    sessionStartSeq += 1
    pollGeneration += 1
    markSession(await $.session.id().catch(() => undefined))
    transitioning = false
    compacting = false
    cancelTransitionTimer()
    resetFullReading()
    // A compaction keeps the session's effort and window; a clear, resume,
    // fork, or fresh start takes the setting and a fresh live figure again.
    if (e.source !== 'compact') {
      effortLoaded = false
      effortFromTurn = false
      knownTurns = undefined
      liveTokensStale = false
    }
    $.ui.invalidate('ui.render')
    return next(e)
  })

  // /cd and a host's directory change redraw at once; the poll is the fallback.
  on('classic.CwdChanged', async ($, e, next) => {
    $.ui.invalidate('ui.render')
    return next(e)
  })

  // /model, the picker, an SDK switch, an automatic fallback or a resume:
  // redraw at once; the poll is the fallback.
  on('classic.PostModelSwitch', async ($, e, next) => {
    pollGeneration += 1
    resetFullReading()
    effortFromTurn = false
    effortLoaded = false
    $.ui.invalidate('ui.render')
    return next(e)
  })

  // The engine merges settings again when they, or the loaded plugins, change:
  // a saved effort or model shows now rather than at the next request. A read
  // of one source is skipped: only the merged object has the effective value.
  on('settings.read', async ($, e, next) => {
    const settings = await next(e)
    if (next.origin.plugin === 'engine' && e.source === undefined) {
      try {
        const env = normalizeEffort(await $.env.get('CLAUDE_CODE_EFFORT_LEVEL'))
        const activeModel =
          currentModel ??
          (settings?.modelSettings ? await $.session.model().catch(() => undefined) : undefined)
        currentEffort = mergedEffort({
          env,
          saved: savedEffortFrom(settings, activeModel),
          fromTurn: effortFromTurn,
          current: currentEffort,
        })
        if (env !== undefined || !effortFromTurn) effortFromTurn = false
        effortModel = activeModel
        effortLoaded = true
      } catch {
        effortLoaded = false
      }
      resetFullReading()
      const nextConfig = await readDeepSeekConfig($, settings)
      if (!sameBalanceConfig(nextConfig)) {
        rememberBalanceConfig(nextConfig)
        resetBalance({ keepValue: Boolean(nextConfig) })
        if (nextConfig) {
          requestBalanceRefresh($, { force: true, settings })
        } else {
          balanceNextAt = Number.POSITIVE_INFINITY
        }
      }
      $.ui.invalidate('ui.render')
    }
    return settings
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      compacting = false
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      // The step's `effort` is the level the request runs at; the model is
      // left to `classic.PostModelSwitch` and the poll, so that the resolved
      // id a step names never replaces the name `/model` shows.
      const nextEffort = normalizeEffort(e.effort)
      effortFromTurn = nextEffort !== undefined
      if (nextEffort !== currentEffort) {
        currentEffort = nextEffort
        effortLoaded = true
        $.ui.invalidate('ui.render')
      }
    }
    try {
      return yield* next(e)
    } finally {
      // Each response settles the window's fill; redraw once it is consumed
      // rather than waiting for the next poll tick.
      if (e.agentId === undefined) $.ui.invalidate('ui.render')
    }
  })

  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    if (e.changed.includes('context') || e.changed.includes('rateLimits')) {
      // The next local poll should not draw the same measurement twice.
      lastMeasurement = measurementKey(e)
      $.ui.invalidate('ui.render')
    }
    return result
  })

  // Compaction rewrites the window over many seconds; the old figure is wrong
  // as soon as it starts, and the exact one is read when `next(e)` returns.
  on('session.compact', async ($, e, next) => {
    const main = e.agentId === undefined && e.trigger !== 'precompute'
    const seq = sessionStartSeq
    if (main) {
      compacting = true
      $.ui.invalidate('ui.render')
    }
    try {
      const result = await next(e)
      if (main && result.skip === undefined && seq === sessionStartSeq) resetFullReading()
      return result
    } finally {
      if (main) {
        compacting = false
        $.ui.invalidate('ui.render')
      }
    }
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      compacting = false
      // The turn's last response is the live figure again; until one lands, a
      // rewound conversation keeps drawing its exact full reading.
      if (!e.isAborted) liveTokensStale = false
      triggerPostTurnBalance($)
      $.ui.invalidate('ui.render')
    }
    return result
  })

  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const { Box, Text } = $.ui.resolve(e)
    const theirs = await next(e)
    startPolling($)
    requestBalanceRefresh($)

    let model = currentModel
    try {
      const nextModel = await $.session.model()
      if (nextModel !== undefined) {
        model = nextModel
        if (nextModel !== currentModel) {
          const switched = currentModel !== undefined
          currentModel = nextModel
          resetFullReading()
          if (switched) {
            effortFromTurn = false
            effortLoaded = false
          }
        }
      }
    } catch {
      // Between a clear and the new session's bind; draw what was last read.
    }

    let sessionId = knownSessionId
    try {
      const id = await $.session.id()
      markSession(id)
      if (id !== undefined) sessionId = id
    } catch {
      // Same window between sessions; the poll and SessionStart catch it too.
    }

    let dir
    try {
      dir = dirName(await $.session.cwd())
    } catch {
      // Between sessions the directory is unreadable; draw the rest.
    }

    await loadEffort($)

    let percent
    if (!transitioning && !compacting) {
      let usage
      try {
        usage = await $.session.usage({ breakdown: 'summary' })
      } catch {
        usage = undefined
      }
      // Both can be undefined between sessions; `?.` would then match and read
      // the missing reading's percent.
      const exact =
        fullReading !== undefined &&
        fullReading.sessionId === sessionId &&
        fullReading.model === model
          ? fullReading.percent
          : undefined
      const live = Number.isFinite(usage?.context?.tokens) && !liveTokensStale
      // Should the full breakdown be unavailable (an older build, a gateway
      // without token counting), the summary estimate stands in until a retry
      // lands or a live response replaces it.
      const key = `${sessionId}\u0000${model}`
      const failed = fullFailedKey === key
      const fallback =
        !live && exact === undefined && failed
          ? usage?.context?.breakdown?.percentage
          : undefined
      percent = contextPercentFrom({ usage, exact, fallback, ignoreTokens: liveTokensStale })
      if (!live && exact === undefined) {
        // /context divides the last response's input by the compaction window;
        // without a response (or after a rewind) only its full breakdown knows
        // the figure.
        requestFullReading($, sessionId, model)
      }
    }

    const parts = composeStatus({
      dir,
      model,
      effort: currentEffort,
      percent,
      columns: e.viewport?.columns ?? 120,
    })

    // The balance sits after the model and its effort, just before the context
    // ring: `model ‧ effort` keeps its pairing, the two numeric readings sit
    // together, and the ring stays the row's last word.
    const balanceRuns = composeBalance({
      balance: currentBalance,
      columns: e.viewport?.columns ?? 120,
      showLabel: false,
    })
    if (balanceRuns.length > 0) {
      const at = parts.findIndex((part) => part.kind === 'context')
      parts.splice(at === -1 ? parts.length : at, 0, {
        kind: 'balance',
        text: balanceRuns.map((run) => run.text).join(''),
        runs: balanceRuns,
      })
    }

    const children = [theirs]
    if (e.props.modes.length > 0) {
      children.push(Text({ dimColor: true, children: ['  '] }))
    }

    parts.forEach((part, index) => {
      if (index > 0) {
        children.push(Text({ dimColor: true, children: [' ‧ '] }))
      }
      if (part.runs) {
        for (const run of part.runs) {
          children.push(Text({ color: run.color, weight: run.weight, children: [run.text] }))
        }
      } else {
        children.push(
          part.color
            ? Text({ color: part.color, children: [part.text] })
            : Text({ dimColor: true, children: [part.text] }),
        )
      }
    })

    return Box({ flexDirection: 'row', children })
  })
}
