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

/**
 * Create an incremental, price-independent cost accumulator for one Session.
 *
 * Raw token buckets (off-peak vs peak) and web tool counts are folded once per
 * event; `finalize(table, toolPrices)` prices those buckets against the latest
 * official price table in O(distinct models) without re-scanning the log.
 */
export function createCostAccumulator() {
  const rawModels = new Map();
  const pendingCalls = new Map();
  const toolCounts = { search: 0, fetch: 0 };
  // The model a request series runs on: logged headers carry it, and a
  // settled message refreshes it. Retired attempts have no route of their own.
  let route;

  const record = (modelId, usage, time) => {
    if (usage === null || typeof usage !== 'object') return;
    const rawKey = String(modelId || '');
    const index = isPeak(time) ? 1 : 0;
    let entry = rawModels.get(rawKey);
    if (entry === undefined) {
      entry = { modelId: rawKey, calls: 0, buckets: [emptyTokens(), emptyTokens()] };
      rawModels.set(rawKey, entry);
    }
    entry.calls += 1;
    const bucket = entry.buckets[index];
    bucket.uncached += count(usage.inputTokens);
    bucket.cacheRead += count(usage.cacheReadTokens);
    bucket.cacheWrite += count(usage.cacheWriteTokens);
    bucket.output += count(usage.outputTokens);
  };

  function push(event) {
    if (event === null || typeof event !== 'object') return;

    if (event.type === 'request/header') {
      const config = event.data && event.data.header && event.data.header.config;
      if (config && typeof config.model === 'string' && config.model !== '') {
        route = { provider: String(config.provider || ''), model: config.model };
      }
      return;
    }

    if (event.type === 'tool/call') {
      const data = event.data || {};
      const name = data.name;
      if (name !== 'web_search' && name !== 'web_fetch') return;
      if (typeof data.callId !== 'string' || data.callId === '') return;
      pendingCalls.set(data.callId, { name, units: searchUnits(name, data.arguments) });
      return;
    }

    if (event.type === 'tool/result') {
      const message = (event.data && event.data.message) || {};
      if (typeof message.toolCallId !== 'string' || message.toolCallId === '') return;
      const call = pendingCalls.get(message.toolCallId);
      if (call === undefined) return;
      pendingCalls.delete(message.toolCallId);
      if (message.isError === true || event.data?.error) return;
      if (call.name === 'web_fetch') toolCounts.fetch += call.units;
      else toolCounts.search += call.units;
      return;
    }

    // A retired attempt (retry, failure, interruption) is billed too, and its
    // usage lives in the recorded stream rather than in a settled message.
    if (event.type === 'assistant/attempt') {
      const usage = streamUsage(event.data && event.data.stream);
      if (usage !== undefined) record(route === undefined ? undefined : route.model, usage, event.time);
      return;
    }

    // Compaction is a separate model call; its summary carries its own usage.
    if (event.type === 'compaction/summary') {
      const data = event.data || {};
      if (data.usage !== undefined) {
        const model = typeof data.model === 'string' && data.model !== '' ? data.model : undefined;
        record(model, data.usage, event.time);
      }
      return;
    }

    if (event.type !== 'assistant/message') return;

    const data = event.data || {};
    const source = (data.message && data.message.source) || {};
    const sourceModel = typeof source.model === 'string' && source.model !== '' ? source.model : undefined;
    if (sourceModel !== undefined) {
      route = { provider: String(source.provider || ''), model: sourceModel };
    }
    record(sourceModel !== undefined ? sourceModel : (route === undefined ? undefined : route.model), data.usage, event.time);
  }

  function finalize(table, toolPrices) {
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

    for (const rawEntry of rawModels.values()) {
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

    const toolRequests = toolCounts.search + toolCounts.fetch;
    const toolCost = toolCounts.search * priceOf('web_search') + toolCounts.fetch * priceOf('web_fetch');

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

  return { push, finalize };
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
  const accumulator = createCostAccumulator();
  for (const event of events) accumulator.push(event);
  return accumulator.finalize(table, toolPrices);
}

function count(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}
