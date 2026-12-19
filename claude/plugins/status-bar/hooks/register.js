import {
  balanceCacheKey,
  composeBalance,
  isDeepSeekBaseUrl,
  isValidBalance,
  parseDeepSeekBalance,
  resolveDeepSeekConfig,
  sha256Hex,
} from './balance.js'
import {
  composeStatus,
  contextPercentFrom,
  dirName,
  displayWidth,
  mergedEffort,
  normalizeEffort,
  savedEffortFrom,
} from './status.js'

const POLL_MS = 1000
const TRANSITION_TIMEOUT_MS = 5000
const FULL_RETRY_MS = 5000
const FULL_RETRY_MAX_MS = 60000
const FULL_RETRY_ATTEMPTS = 5
const BALANCE_REFRESH_MS = 60000
const BALANCE_IDLE_THRESHOLD_MS = 300000
const BALANCE_IDLE_REFRESH_MS = 300000
const BALANCE_CACHE_TTL_MS = 60000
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
// Monotonic guard preventing an older in-flight `loadEffort` from overwriting
// a newer turn effort, settings merge, or model switch.
let effortEpoch = 0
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
let fullRetryAt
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
// DeepSeek account balance shown in the `SessionMode` status bar when
// `ANTHROPIC_BASE_URL` targets `api.deepseek.com`.
let currentBalance
let balanceInFlight
let balanceGeneration = 0
let balanceNextAt
let balanceLastSuccessAt
let balanceBackoffUntil
let balanceRetryDelay = BALANCE_INITIAL_RETRY_MS
let balanceTimer
let balancePendingAfterTurn = false
let balancePendingBypassCache = false
let balanceConfigUrl
let balanceConfigTokenHash
let lastActivityAt

async function clockNow($) {
  try {
    const now = await $.clock.now()
    if (Number.isFinite(now)) return now
  } catch {
    // Fall back to wall clock only when the host provides no clock noun.
  }
  return Date.now()
}

async function markActivity($) {
  const now = await clockNow($)
  if (lastActivityAt === undefined || now > lastActivityAt) {
    lastActivityAt = now
  }
  return now
}

function balanceRefreshInterval(now) {
  if (lastActivityAt === undefined) return BALANCE_REFRESH_MS
  return now - lastActivityAt >= BALANCE_IDLE_THRESHOLD_MS
    ? BALANCE_IDLE_REFRESH_MS
    : BALANCE_REFRESH_MS
}

async function readBalanceCache($, key, now) {
  try {
    const entry = await $.store.get(key)
    if (!entry || typeof entry !== 'object') return undefined
    const { balance, fetchedAt } = entry
    if (!Number.isFinite(fetchedAt) || fetchedAt > now) return undefined
    if (now - fetchedAt >= BALANCE_CACHE_TTL_MS) return undefined
    if (!isValidBalance(balance)) return undefined
    return { balance, fetchedAt }
  } catch {
    return undefined
  }
}

async function writeBalanceCache($, key, entry) {
  try {
    await $.store.set(key, entry)
  } catch {
    // Shared cache is best-effort; ignore missing or unwritable stores.
  }
}

async function readEffort($, settings, { model = currentModel, modelPromise } = {}) {
  const envPromise = $.env.get('CLAUDE_CODE_EFFORT_LEVEL')
  const activeModelPromise =
    modelPromise ??
    (model !== undefined ? Promise.resolve(model) : $.session.model().catch(() => undefined))
  const env = normalizeEffort(await envPromise)
  if (env !== undefined) {
    const activeModel = (await activeModelPromise) ?? model
    return { effort: env, model: activeModel }
  }
  const [resolved, activeModel] = await Promise.all([
    settings === undefined ? $.settings.read() : Promise.resolve(settings),
    activeModelPromise,
  ])
  const resolvedModel = activeModel ?? model
  return { effort: savedEffortFrom(resolved, resolvedModel), model: resolvedModel }
}

async function loadEffort($, { force = false, model = currentModel, modelPromise } = {}) {
  if (effortLoaded && !force && (effortFromTurn || (modelPromise === undefined && effortModel === model))) {
    return
  }
  const epoch = effortEpoch
  try {
    const result = await readEffort($, undefined, { model, modelPromise })
    if (epoch !== effortEpoch) return
    if (effortFromTurn && !force) return
    currentEffort = result.effort
    effortModel = result.model
    if (currentModel === undefined && result.model !== undefined) {
      currentModel = result.model
    }
    effortLoaded = true
  } catch {
    if (epoch === effortEpoch) effortLoaded = false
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
  if (!keepValue) {
    currentBalance = undefined
    balanceLastSuccessAt = undefined
  }
  balanceInFlight = undefined
  balanceGeneration += 1
  balanceNextAt = undefined
  balanceBackoffUntil = undefined
  balanceRetryDelay = currentBalance === undefined ? BALANCE_INITIAL_RETRY_MS : BALANCE_RETRY_MS
  balancePendingAfterTurn = false
  balancePendingBypassCache = false
  cancelBalanceTimer()
}

function sameBalanceConfig(config, tokenHash) {
  const nextUrl = config?.url
  const nextHash = config ? tokenHash : undefined
  return nextUrl === balanceConfigUrl && nextHash === balanceConfigTokenHash
}

function rememberBalanceConfig(config, tokenHash) {
  balanceConfigUrl = config?.url
  balanceConfigTokenHash = config ? tokenHash : undefined
}

function scheduleBalanceRefresh($, delay, now, { bypassCache = false } = {}) {
  cancelBalanceTimer()
  balanceNextAt = now + delay
  const generation = balanceGeneration
  try {
    balanceTimer = $.clock.after(delay, () => {
      balanceTimer = undefined
      if (generation !== balanceGeneration) return
      balanceNextAt = undefined
      balanceBackoffUntil = undefined
      requestBalanceRefresh($, { force: true, bypassCache })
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
  if (
    typeof envBaseUrl === 'string' &&
    envBaseUrl.trim() !== '' &&
    !isDeepSeekBaseUrl(envBaseUrl)
  ) {
    return null
  }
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

function requestBalanceRefresh($, { force = false, bypassCache = false, settings } = {}) {
  if (balanceInFlight) {
    if (force) {
      balancePendingAfterTurn = true
      if (bypassCache) balancePendingBypassCache = true
    }
    return
  }
  if (!force && balanceNextAt === Number.POSITIVE_INFINITY) return

  const generation = balanceGeneration
  const flight = { generation }
  balanceInFlight = flight
  balancePendingAfterTurn = false
  balancePendingBypassCache = false

  void (async () => {
    let enteredBackoff = false
    try {
      const now = await clockNow($)
      if (generation !== balanceGeneration) return
      if (lastActivityAt === undefined) lastActivityAt = now
      if (!force && balanceNextAt !== undefined && now < balanceNextAt) return

      const config = await readDeepSeekConfig($, settings)
      if (generation !== balanceGeneration) return
      if (!config) {
        rememberBalanceConfig(null, undefined)
        const hadBalance = currentBalance !== undefined
        currentBalance = undefined
        balanceLastSuccessAt = undefined
        balanceBackoffUntil = undefined
        cancelBalanceTimer()
        balanceNextAt = Number.POSITIVE_INFINITY
        if (hadBalance) $.ui.invalidate('ui.render')
        return
      }

      const tokenHash = await sha256Hex(config.token)
      if (generation !== balanceGeneration) return

      if (balanceConfigUrl !== undefined && !sameBalanceConfig(config, tokenHash)) {
        const hadBalance = currentBalance !== undefined
        currentBalance = undefined
        balanceLastSuccessAt = undefined
        balanceBackoffUntil = undefined
        balanceRetryDelay = BALANCE_INITIAL_RETRY_MS
        if (hadBalance) $.ui.invalidate('ui.render')
      }
      rememberBalanceConfig(config, tokenHash)

      const cacheKey = balanceCacheKey(config.url, tokenHash)
      if (!bypassCache) {
        const cached = await readBalanceCache($, cacheKey, now)
        if (generation !== balanceGeneration) return
        if (cached) {
          const changed = JSON.stringify(cached.balance) !== JSON.stringify(currentBalance)
          currentBalance = cached.balance
          balanceLastSuccessAt = cached.fetchedAt
          balanceBackoffUntil = undefined
          balanceRetryDelay = BALANCE_RETRY_MS
          const age = now - cached.fetchedAt
          const cadence = balanceRefreshInterval(now)
          scheduleBalanceRefresh($, Math.max(1, cadence - age), now)
          if (changed) $.ui.invalidate('ui.render')
          return
        }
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
        const failNow = await clockNow($)
        if (generation !== balanceGeneration) return
        const delay = balanceRetryDelay
        balanceRetryDelay = Math.min(BALANCE_RETRY_MAX_MS, balanceRetryDelay * 2)
        balanceBackoffUntil = failNow + delay
        enteredBackoff = true
        scheduleBalanceRefresh($, delay, failNow)
        return
      }

      if (generation !== balanceGeneration) return
      const afterNow = await clockNow($)
      if (generation !== balanceGeneration) return

      if (response?.status === 401 || response?.status === 403) {
        balanceRetryDelay = BALANCE_RETRY_MAX_MS
        balanceBackoffUntil = afterNow + BALANCE_RETRY_MAX_MS
        enteredBackoff = true
        scheduleBalanceRefresh($, BALANCE_RETRY_MAX_MS, afterNow)
        return
      }

      const parsed = response?.ok ? parseDeepSeekBalance(response.text) : undefined
      if (!parsed) {
        const delay = balanceRetryDelay
        balanceRetryDelay = Math.min(BALANCE_RETRY_MAX_MS, balanceRetryDelay * 2)
        balanceBackoffUntil = afterNow + delay
        enteredBackoff = true
        scheduleBalanceRefresh($, delay, afterNow)
        return
      }

      const changed = JSON.stringify(parsed) !== JSON.stringify(currentBalance)
      currentBalance = parsed
      balanceLastSuccessAt = afterNow
      balanceBackoffUntil = undefined
      balanceRetryDelay = BALANCE_RETRY_MS
      await writeBalanceCache($, cacheKey, { balance: parsed, fetchedAt: afterNow })
      if (generation !== balanceGeneration) return
      scheduleBalanceRefresh($, balanceRefreshInterval(afterNow), afterNow)
      if (changed) $.ui.invalidate('ui.render')
    } catch {
      // Never let background refresh errors propagate unhandled.
    } finally {
      if (balanceInFlight === flight) {
        balanceInFlight = undefined
        const shouldFollowUp =
          generation === balanceGeneration &&
          balancePendingAfterTurn &&
          !enteredBackoff &&
          balanceNextAt !== Number.POSITIVE_INFINITY
        const followUpBypassCache = balancePendingBypassCache
        balancePendingAfterTurn = false
        balancePendingBypassCache = false
        if (shouldFollowUp) {
          const now = await clockNow($)
          if (
            generation === balanceGeneration &&
            balanceNextAt !== Number.POSITIVE_INFINITY &&
            (balanceBackoffUntil === undefined || now >= balanceBackoffUntil)
          ) {
            scheduleBalanceRefresh($, BALANCE_TURN_COOLDOWN_MS, now, {
              bypassCache: followUpBypassCache,
            })
          }
        }
      }
    }
  })()
}

function triggerPostTurnBalance($, now) {
  if (balanceNextAt === Number.POSITIVE_INFINITY) return
  if (balanceBackoffUntil !== undefined && now < balanceBackoffUntil) return
  if (balanceInFlight) {
    balancePendingAfterTurn = true
    balancePendingBypassCache = true
    return
  }
  if (balanceLastSuccessAt === undefined) {
    requestBalanceRefresh($, { force: true, bypassCache: true })
    return
  }
  const elapsed = now - balanceLastSuccessAt
  if (elapsed >= BALANCE_TURN_COOLDOWN_MS) {
    requestBalanceRefresh($, { force: true, bypassCache: true })
  } else {
    scheduleBalanceRefresh($, BALANCE_TURN_COOLDOWN_MS - elapsed, now, { bypassCache: true })
  }
}

async function scheduleFullRetry($, generation) {
  if (fullRetryCount >= FULL_RETRY_ATTEMPTS) {
    fullRetryAt = Number.POSITIVE_INFINITY
    return
  }
  const now = await clockNow($)
  if (generation !== fullGeneration) return
  const delay = fullRetryDelay
  fullRetryDelay = Math.min(FULL_RETRY_MAX_MS, fullRetryDelay * 2)
  fullRetryCount += 1
  fullRetryAt = now + delay
  try {
    fullRetryTimer = $.clock.after(delay, () => {
      fullRetryTimer = undefined
      if (generation !== fullGeneration) return
      fullRetryAt = undefined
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
  fullRetryAt = undefined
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
  effortEpoch += 1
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
function requestFullReading($, sessionId, model, now) {
  if (transitioning || compacting) return
  if (sessionId === undefined || model === undefined) return
  if (fullReading?.sessionId === sessionId && fullReading?.model === model) return

  const key = `${sessionId}\u0000${model}`
  if (fullInFlight?.key === key) return
  if (fullFailedKey === key && fullRetryAt !== undefined && now < fullRetryAt) return

  const generation = fullGeneration
  const flight = { key, generation }
  fullInFlight = flight
  void $.session
    .usage({ breakdown: 'full' })
    .then(
      async (usage) => {
        if (generation !== fullGeneration) return
        const breakdown = usage?.context?.breakdown
        if (Number.isFinite(breakdown?.percentage)) {
          fullFailedKey = ''
          fullRetryAt = undefined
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
          await scheduleFullRetry($, generation)
          if (generation !== fullGeneration) return
          $.ui.invalidate('ui.render')
        }
      },
      async () => {
        if (generation !== fullGeneration) return
        fullFailedKey = key
        await scheduleFullRetry($, generation)
        if (generation !== fullGeneration) return
        $.ui.invalidate('ui.render')
      },
    )
    .finally(() => {
      if (fullInFlight === flight) fullInFlight = undefined
    })
}

function measurementKey({ context, rateLimits }) {
  const windows = (rateLimits ?? [])
    .map(({ kind, percentUsed, resetsAt }) =>
      JSON.stringify([kind, Math.round(percentUsed), resetsAt]),
    )
    .sort()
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
            effortEpoch += 1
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
    await markActivity($)
    effortEpoch += 1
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
      effortEpoch += 1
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
    await markActivity($)
    sessionStartSeq += 1
    pollGeneration += 1
    markSession(await $.session.id().catch(() => undefined))
    transitioning = false
    compacting = false
    cancelTransitionTimer()
    resetFullReading()
    // A compaction keeps the session's effort and window, but shrinks the
    // transcript so `knownTurns` must refresh to avoid a false rewind signal;
    // a clear, resume, fork, or fresh start resets effort and live state.
    if (e.source === 'compact') {
      knownTurns = await $.session.turns().catch(() => undefined)
    } else {
      effortEpoch += 1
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
    await markActivity($)
    $.ui.invalidate('ui.render')
    return next(e)
  })

  // /model, the picker, an SDK switch, an automatic fallback or a resume:
  // redraw at once; the poll is the fallback.
  on('classic.PostModelSwitch', async ($, e, next) => {
    await markActivity($)
    pollGeneration += 1
    resetFullReading()
    effortEpoch += 1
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
        const [envRaw, activeModel] = await Promise.all([
          $.env.get('CLAUDE_CODE_EFFORT_LEVEL'),
          currentModel !== undefined
            ? Promise.resolve(currentModel)
            : settings?.modelSettings
              ? $.session.model().catch(() => undefined)
              : Promise.resolve(undefined),
        ])
        const env = normalizeEffort(envRaw)
        effortEpoch += 1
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
        effortEpoch += 1
        effortLoaded = false
      }
      resetFullReading()
      const nextConfig = await readDeepSeekConfig($, settings)
      const nextTokenHash = nextConfig ? await sha256Hex(nextConfig.token) : undefined
      if (!sameBalanceConfig(nextConfig, nextTokenHash)) {
        rememberBalanceConfig(nextConfig, nextTokenHash)
        resetBalance({ keepValue: false })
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
      await markActivity($)
      compacting = false
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      await markActivity($)
      // The step's `effort` is the level the request runs at; the model is
      // left to `classic.PostModelSwitch` and the poll, so that the resolved
      // id a step names never replaces the name `/model` shows.
      const nextEffort = normalizeEffort(e.effort)
      effortEpoch += 1
      effortFromTurn = nextEffort !== undefined
      if (nextEffort !== currentEffort) {
        currentEffort = nextEffort
        effortLoaded = true
        $.ui.invalidate('ui.render')
      }
    }
    try {
      const result = yield* next(e)
      if (e.agentId === undefined && result?.usage != null) {
        liveTokensStale = false
      }
      return result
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
      await markActivity($)
      compacting = true
      $.ui.invalidate('ui.render')
    }
    try {
      const result = await next(e)
      if (main && result.skip === undefined && seq === sessionStartSeq) {
        resetFullReading()
        knownTurns = await $.session.turns().catch(() => undefined)
      }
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
      if ((!e.isAborted && e.reason !== 'error') || e.usage != null) {
        liveTokensStale = false
      }
      const now = await markActivity($)
      triggerPostTurnBalance($, now)
      $.ui.invalidate('ui.render')
    }
    return result
  })

  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const { Box, Text } = $.ui.resolve(e)
    const theirs = await next(e)
    startPolling($)
    requestBalanceRefresh($)

    const wasHidden = transitioning || compacting
    const modelPromise = $.session.model().catch(() => undefined)
    const needEffortPrefetch =
      !effortLoaded || (!effortFromTurn && effortModel !== currentModel)

    const [nextModel, id, rawCwd, initialUsage, now] = await Promise.all([
      modelPromise,
      $.session.id().catch(() => undefined),
      $.session.cwd().catch(() => undefined),
      wasHidden
        ? Promise.resolve(undefined)
        : $.session.usage({ breakdown: 'summary' }).catch(() => undefined),
      clockNow($),
      needEffortPrefetch ? loadEffort($, { modelPromise }) : Promise.resolve(),
    ])

    let model = currentModel
    if (nextModel !== undefined) {
      model = nextModel
      if (nextModel !== currentModel) {
        const switched = currentModel !== undefined
        currentModel = nextModel
        resetFullReading()
        if (switched && effortModel !== nextModel) {
          effortEpoch += 1
          effortFromTurn = false
          effortLoaded = false
        }
      }
    }

    let sessionId = knownSessionId
    markSession(id)
    if (id !== undefined) sessionId = id

    const dir = dirName(rawCwd)

    if (!effortLoaded || (!effortFromTurn && effortModel !== model)) {
      await loadEffort($, { model })
    }

    let percent
    if (!transitioning && !compacting) {
      const usage =
        wasHidden && initialUsage === undefined
          ? await $.session.usage({ breakdown: 'summary' }).catch(() => undefined)
          : initialUsage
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
        requestFullReading($, sessionId, model, now)
      }
    }

    const columns = e.viewport?.columns ?? 120
    const balanceRuns = composeBalance({
      balance: currentBalance,
      columns,
      showLabel: false,
    })
    const balanceText = balanceRuns.map((run) => run.text).join('')
    const reserved = balanceRuns.length > 0 ? displayWidth(balanceText) + 3 : 0

    const parts = composeStatus({
      dir,
      model,
      effort: currentEffort,
      percent,
      columns,
      reserved,
    })

    // The balance sits after the model and its effort, just before the context
    // ring: `model ‧ effort` keeps its pairing, the two numeric readings sit
    // together, and the ring stays the row's last word.
    if (balanceRuns.length > 0) {
      const at = parts.findIndex((part) => part.kind === 'context')
      parts.splice(at === -1 ? parts.length : at, 0, {
        kind: 'balance',
        text: balanceText,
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
          children.push(
            Text({
              color: run.color,
              dimColor: run.dimColor,
              weight: run.weight,
              children: [run.text],
            }),
          )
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
