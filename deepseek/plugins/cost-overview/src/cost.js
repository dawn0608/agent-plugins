/**
 * Pure cost fold for the cost-overview plugin.
 *
 * The host folds the durable Session log one logged model call at a time:
 * provider-reported tokens × the official unit price of that call's model and
 * price window. Keeping the fold free of Cordis state makes it directly
 * testable and keeps the price table owned by `apply()`.
 */

/** Explicit aliases for price rows published by DeepSeek. */
const MODEL_IDS = new Map([
  ['deepseek-flash', 'deepseek-flash'],
  ['deepseek-v4.1-flash', 'deepseek-flash'],
  ['deepseek-v4-flash', 'deepseek-flash'],
  ['deepseek-v4-flash-vision-exp', 'deepseek-flash'],
  ['deepseek-v4-pro', 'deepseek-v4-pro'],
]);

export function resolveModel(modelId, table) {
  const raw = String(modelId || '');
  const id = raw.toLowerCase().replace(/^deepseek\//, '');
  const key = MODEL_IDS.get(id);
  const row = key && table?.[key];
  const valid = row && ['hit', 'miss', 'output'].every(metric =>
    Array.isArray(row[metric]) && row[metric].length === 2 && row[metric].every(value => Number.isFinite(value) && value >= 0));
  if (!valid) return { key: raw || 'unknown', label: raw, hit: null, miss: null, output: null, unknown: true };
  return { key, label: row.label, hit: row.hit, miss: row.miss, output: row.output, unknown: false };
}

/**
 * Peak window: Beijing time, Monday–Friday, 09:00–12:00 and 14:00–18:00.
 * Statutory holidays cannot be detected offline, so their weekday hours are
 * priced at the peak rate — an overestimate against the bill, never an undercount.
 *
 * @param timeMs - the logged event time.
 * @returns whether the call is priced at the peak rate.
 */
export function isPeak(timeMs) {
  const shifted = new Date((Number(timeMs) || 0) + 8 * 60 * 60 * 1000);
  const day = shifted.getUTCDay();
  if (day === 0 || day === 6) return false;
  const minutes = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  return (minutes >= 540 && minutes < 720) || (minutes >= 840 && minutes < 1080);
}

/**
 * The provider usage reported by a recorded stream, when present.
 *
 * @param stream - the compact recorded attempt stream.
 * @returns the last usage chunk's usage object, or undefined.
 */
export function streamUsage(stream) {
  if (!Array.isArray(stream)) return undefined;
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index];
    if (record !== null && typeof record === 'object' && record.type === 'chunk'
      && record.chunk !== null && typeof record.chunk === 'object' && record.chunk.type === 'usage') {
      return record.chunk.usage;
    }
  }
  return undefined;
}

/**
 * Billable Search requests of one web tool call.
 *
 * `dsh-tool-web` validates and de-duplicates `queries` before issuing one
 * Search request per unique query, so the unit count must follow that set.
 * One web_fetch is one Fetch request; a malformed argument string still bills
 * one request.
 *
 * @param name - the tool name.
 * @param args - the JSON argument string recorded with the call.
 * @returns the number of billable requests.
 */
export function searchUnits(name, args) {
  if (name !== 'web_search') return 1;
  try {
    const parsed = JSON.parse(args);
    if (parsed && Array.isArray(parsed.queries) && parsed.queries.length > 0) {
      return new Set(parsed.queries).size;
    }
  } catch (error) {
    // A malformed argument string still bills one request.
  }
  return 1;
}

function emptyTokens() {
  return { uncached: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
}

function nonNegativeNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`cost-overview: invalid ${label}`);
  }
  return value;
}

function nonNegativeInteger(value, label) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new TypeError(`cost-overview: invalid ${label}`);
  }
  return value;
}

function parseTokens(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`cost-overview: invalid ${label}`);
  }
  return {
    uncached: nonNegativeNumber(value.uncached, `${label}.uncached`),
    cacheRead: nonNegativeNumber(value.cacheRead, `${label}.cacheRead`),
    cacheWrite: nonNegativeNumber(value.cacheWrite, `${label}.cacheWrite`),
    output: nonNegativeNumber(value.output, `${label}.output`),
  };
}

/** Initial plain-JSON projection state for an empty Session log. */
export function initCostState() {
  return {
    models: {},
    pendingCalls: {},
    toolCounts: { search: 0, fetch: 0 },
    route: null,
  };
}

/** Validate a persisted checkpoint row before seeding the fold. */
export function parseCostState(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('cost-overview: projection state must be an object');
  }
  if (value.models === null || typeof value.models !== 'object' || Array.isArray(value.models)) {
    throw new TypeError('cost-overview: invalid models map');
  }
  const models = {};
  for (const [key, entry] of Object.entries(value.models)) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry) || !Array.isArray(entry.buckets) || entry.buckets.length !== 2) {
      throw new TypeError(`cost-overview: invalid model entry ${key}`);
    }
    models[key] = {
      modelId: typeof entry.modelId === 'string' ? entry.modelId : key,
      calls: nonNegativeInteger(entry.calls, `models.${key}.calls`),
      buckets: [
        parseTokens(entry.buckets[0], `models.${key}.buckets[0]`),
        parseTokens(entry.buckets[1], `models.${key}.buckets[1]`),
      ],
    };
  }
  if (value.pendingCalls === null || typeof value.pendingCalls !== 'object' || Array.isArray(value.pendingCalls)) {
    throw new TypeError('cost-overview: invalid pendingCalls map');
  }
  const pendingCalls = {};
  for (const [callId, call] of Object.entries(value.pendingCalls)) {
    if (call === null || typeof call !== 'object' || Array.isArray(call)) {
      throw new TypeError(`cost-overview: invalid pending call ${callId}`);
    }
    if (call.name !== 'web_search' && call.name !== 'web_fetch') {
      throw new TypeError(`cost-overview: invalid pending call tool ${callId}`);
    }
    pendingCalls[callId] = {
      name: call.name,
      units: nonNegativeInteger(call.units, `pendingCalls.${callId}.units`),
    };
  }
  if (value.toolCounts === null || typeof value.toolCounts !== 'object' || Array.isArray(value.toolCounts)) {
    throw new TypeError('cost-overview: invalid toolCounts');
  }
  const toolCounts = {
    search: nonNegativeInteger(value.toolCounts.search, 'toolCounts.search'),
    fetch: nonNegativeInteger(value.toolCounts.fetch, 'toolCounts.fetch'),
  };
  let route = null;
  if (value.route !== null && value.route !== undefined) {
    if (typeof value.route !== 'object' || Array.isArray(value.route) || typeof value.route.model !== 'string' || value.route.model === '') {
      throw new TypeError('cost-overview: invalid route');
    }
    route = {
      provider: typeof value.route.provider === 'string' ? value.route.provider : '',
      model: value.route.model,
    };
  }
  return { models, pendingCalls, toolCounts, route };
}

function recordUsage(state, modelId, usage, time, nextRoute = state.route) {
  if (usage === null || typeof usage !== 'object') {
    if (nextRoute === state.route) return state;
    return { ...state, route: nextRoute };
  }
  const rawKey = String(modelId || '');
  const index = isPeak(time) ? 1 : 0;
  const previous = state.models[rawKey];
  const prevBuckets = previous ? previous.buckets : [emptyTokens(), emptyTokens()];
  const prevBucket = prevBuckets[index];
  const nextBucket = {
    uncached: prevBucket.uncached + count(usage.inputTokens),
    cacheRead: prevBucket.cacheRead + count(usage.cacheReadTokens),
    cacheWrite: prevBucket.cacheWrite + count(usage.cacheWriteTokens),
    output: prevBucket.output + count(usage.outputTokens),
  };
  const nextBuckets = index === 0 ? [nextBucket, prevBuckets[1]] : [prevBuckets[0], nextBucket];
  return {
    ...state,
    route: nextRoute,
    models: {
      ...state.models,
      [rawKey]: {
        modelId: rawKey,
        calls: (previous ? previous.calls : 0) + 1,
        buckets: nextBuckets,
      },
    },
  };
}

/**
 * Pure, synchronous projection transition: returns the exact same state
 * reference for uninteresting events so `Object.is` skips downstream work.
 */
export function applyCostEvent(state, event) {
  if (event === null || typeof event !== 'object') return state;

  if (event.type === 'request/header') {
    const config = event.data && event.data.header && event.data.header.config;
    if (config && typeof config.model === 'string' && config.model !== '') {
      const provider = String(config.provider || '');
      if (state.route !== null && state.route.provider === provider && state.route.model === config.model) {
        return state;
      }
      return { ...state, route: { provider, model: config.model } };
    }
    return state;
  }

  if (event.type === 'tool/call') {
    const data = event.data || {};
    const name = data.name;
    if (name !== 'web_search' && name !== 'web_fetch') return state;
    if (typeof data.callId !== 'string' || data.callId === '') return state;
    const units = searchUnits(name, data.arguments);
    return {
      ...state,
      pendingCalls: {
        ...state.pendingCalls,
        [data.callId]: { name, units },
      },
    };
  }

  if (event.type === 'tool/result') {
    const message = (event.data && event.data.message) || {};
    const callId = message.toolCallId;
    if (typeof callId !== 'string' || callId === '') return state;
    if (!Object.hasOwn(state.pendingCalls, callId)) return state;
    const call = state.pendingCalls[callId];
    const nextPending = { ...state.pendingCalls };
    delete nextPending[callId];
    if (message.isError === true || event.data?.error) {
      return { ...state, pendingCalls: nextPending };
    }
    const nextCounts = call.name === 'web_fetch'
      ? { search: state.toolCounts.search, fetch: state.toolCounts.fetch + call.units }
      : { search: state.toolCounts.search + call.units, fetch: state.toolCounts.fetch };
    return { ...state, pendingCalls: nextPending, toolCounts: nextCounts };
  }

  // A retired attempt (retry, failure, interruption) is billed too, and its
  // usage lives in the recorded stream rather than in a settled message.
  if (event.type === 'assistant/attempt') {
    const usage = streamUsage(event.data && event.data.stream);
    if (usage === undefined) return state;
    return recordUsage(state, state.route === null ? undefined : state.route.model, usage, event.time);
  }

  // Compaction is a separate model call; its summary carries its own usage.
  if (event.type === 'compaction/summary') {
    const data = event.data || {};
    if (data.usage === undefined) return state;
    const model = typeof data.model === 'string' && data.model !== '' ? data.model : undefined;
    return recordUsage(state, model, data.usage, event.time);
  }

  if (event.type !== 'assistant/message') return state;

  const data = event.data || {};
  const source = (data.message && data.message.source) || {};
  const sourceModel = typeof source.model === 'string' && source.model !== '' ? source.model : undefined;
  const nextRoute = sourceModel !== undefined
    ? { provider: String(source.provider || ''), model: sourceModel }
    : state.route;
  const usage = data.usage !== undefined ? data.usage : streamUsage(data.stream);
  return recordUsage(
    state,
    sourceModel !== undefined ? sourceModel : (state.route === null ? undefined : state.route.model),
    usage,
    event.time,
    nextRoute,
  );
}

/** Price a folded cost projection state against the latest official price table. */
export function priceCostState(state, table, toolPrices) {
  if (table === null || typeof table !== 'object') {
    throw new TypeError('cost-overview: a parsed price table is required');
  }
  const prices = toolPrices === null || typeof toolPrices !== 'object' ? {} : toolPrices;
  const priceOf = name => {
    const value = name === 'web_fetch' ? prices.fetch : prices.search;
    return Number.isFinite(value) ? value : 0;
  };

  const models = new Map();
  const unknownModels = new Set();
  let modelCost = 0;
  let calls = 0;
  let pricedCalls = 0;

  for (const rawEntry of Object.values(state.models)) {
    const resolved = resolveModel(rawEntry.modelId, table);
    if (resolved.unknown) unknownModels.add(rawEntry.modelId);

    const off = rawEntry.buckets[0];
    const peak = rawEntry.buckets[1];
    const offpeakAmount = resolved.unknown ? null : (
      off.uncached * resolved.miss[0]
      + off.cacheRead * resolved.hit[0]
      + off.cacheWrite * resolved.miss[0]
      + off.output * resolved.output[0]
    ) / 1e6;
    const peakAmount = resolved.unknown ? null : (
      peak.uncached * resolved.miss[1]
      + peak.cacheRead * resolved.hit[1]
      + peak.cacheWrite * resolved.miss[1]
      + peak.output * resolved.output[1]
    ) / 1e6;
    const amount = resolved.unknown ? null : offpeakAmount + peakAmount;

    if (amount !== null) {
      modelCost += amount;
      pricedCalls += rawEntry.calls;
    }
    calls += rawEntry.calls;

    const entry = models.get(resolved.key) || {
      key: resolved.key,
      label: resolved.label,
      prices: resolved.unknown ? null : { hit: resolved.hit, miss: resolved.miss, output: resolved.output },
      calls: 0,
      cost: resolved.unknown ? null : 0,
      peakCost: resolved.unknown ? null : 0,
      offpeakCost: resolved.unknown ? null : 0,
      tokens: emptyTokens(),
    };
    entry.calls += rawEntry.calls;
    if (amount !== null) {
      entry.cost += amount;
      entry.offpeakCost += offpeakAmount;
      entry.peakCost += peakAmount;
    }
    entry.tokens.uncached += off.uncached + peak.uncached;
    entry.tokens.cacheRead += off.cacheRead + peak.cacheRead;
    entry.tokens.cacheWrite += off.cacheWrite + peak.cacheWrite;
    entry.tokens.output += off.output + peak.output;
    models.set(resolved.key, entry);
  }

  const toolRequests = state.toolCounts.search + state.toolCounts.fetch;
  const toolCost = state.toolCounts.search * priceOf('web_search') + state.toolCounts.fetch * priceOf('web_fetch');

  return {
    pricingStatus: unknownModels.size === 0 ? 'complete' : pricedCalls > 0 || toolRequests > 0 ? 'partial' : 'unpriced',
    total: unknownModels.size === 0 ? modelCost + toolCost : null,
    knownSubtotal: modelCost + toolCost,
    modelCost: unknownModels.size === 0 ? modelCost : null,
    toolCost,
    toolRequests,
    calls,
    models: [...models.values()],
    unknownModels: [...unknownModels],
  };
}

/** Host-only DSH Session Projection definition registered on `ctx.sessionProjections`. */
export const costProjectionDefinition = {
  key: 'costOverviewAccumulator',
  stateVersion: 1,
  stateSchema: { parse: parseCostState },
  init: () => initCostState(),
  apply: applyCostEvent,
};

/** Stateful accumulator wrapper around the pure projection fold. */
export function createCostAccumulator() {
  let state = initCostState();
  return {
    push(event) {
      state = applyCostEvent(state, event);
    },
    finalize(table, toolPrices) {
      return priceCostState(state, table, toolPrices);
    },
  };
}

/**
 * Price one Session from its durable log, one logged model call at a time.
 *
 * @param events - the Session's durable events, in order.
 * @param table - the parsed official price table.
 * @param toolPrices - Search and Fetch unit prices in CNY per request.
 * @returns the Session's cost totals and per-model rows.
 */
export function foldCost(events, table, toolPrices) {
  if (table === null || typeof table !== 'object') {
    throw new TypeError('cost-overview: a parsed price table is required');
  }
  let state = initCostState();
  for (const event of events) state = applyCostEvent(state, event);
  return priceCostState(state, table, toolPrices);
}

function count(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}
