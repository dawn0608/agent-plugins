import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { isRecord, ManagerError, skillId } from './skill.js';
import { createShippedLookup } from './host-shipped.js';
import { readProvenance } from './host-provenance.js';

export const ROUTE = '/api/skill-manager';
const MAX_REQUEST_BYTES = 16 * 1024;
const ACTION_FIELDS = new Map([
  ['list', []], ['detail', ['id']],
]);

export function resolveAgentsHome(raw, home = homedir()) {
  const configured = typeof raw === 'string' ? raw.trim() : '';
  if (!configured) return join(home, '.agents');
  if (configured === '~') return resolve(home);
  if (/^~[/\\]/.test(configured)) return resolve(join(home, configured.slice(2)));
  return resolve(configured);
}

// `runtime` skills are contributed by plugins mounted in the Host, such as the
// official computer-use rules offered with CUA tools.
async function skillProvenance(skill, provenance, shipped) {
  if (skill.source === 'bundled' || skill.source === 'runtime' || (await shipped(skill))) {
    return { origin: 'builtin' };
  }
  return provenance(skill);
}

export function createSkillManager({ agentsHome, skills, agentPresets }) {
  const shipped = createShippedLookup();
  const currentAgentsHome = () => (typeof agentsHome === 'function' ? agentsHome() : agentsHome);
  async function scoped(signal, operation) {
    let lease;
    try { lease = await agentPresets.acquireScope(); }
    catch { throw new ManagerError('unavailable'); }
    try {
      if (signal?.aborted) throw new ManagerError('unavailable');
      return await operation({ signal, scope: lease.key });
    } finally { await lease[Symbol.asyncDispose](); }
  }

  async function snapshot(options) {
    try { return await skills.snapshot(options); }
    catch { throw new ManagerError('unavailable'); }
  }

  async function readSkill(name, options) {
    try { return await skills.get(name, options); }
    catch { throw new ManagerError('unavailable'); }
  }

  return async (payload, signal) => {
    if (!isRecord(payload)) throw new ManagerError('invalid');
    const fields = ACTION_FIELDS.get(payload.action);
    if (!fields || Object.keys(payload).some(key => key !== 'action' && !fields.includes(key))) {
      throw new ManagerError('invalid');
    }
    if (payload.action !== 'list' && (typeof payload.id !== 'string' || !/^[a-f0-9]{64}$/.test(payload.id))) {
      throw new ManagerError('invalid');
    }
    return scoped(signal, async options => {
      const { skills: entries, complete } = await snapshot(options);
      if (signal?.aborted) throw new ManagerError('unavailable');
      if (payload.action === 'list') {
        const provenance = await readProvenance(currentAgentsHome());
        return {
          skills: await Promise.all(entries.map(async skill => ({
            id: skillId(skill), name: skill.name, description: skill.description,
            source: skill.source, ...await skillProvenance(skill, provenance, shipped),
          }))),
          complete,
        };
      }
      const entry = entries.find(skill => skillId(skill) === payload.id);
      if (!entry) throw new ManagerError(complete ? 'not-found' : 'incomplete');
      const actual = await readSkill(entry.name, options);
      if (signal?.aborted) throw new ManagerError('unavailable');
      if (!actual || skillId(actual) !== payload.id) throw new ManagerError('conflict');
      return { body: actual.content, ...await skillProvenance(actual, await readProvenance(currentAgentsHome()), shipped) };
    });
  };
}

async function readJson(request) {
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) > MAX_REQUEST_BYTES) throw new ManagerError('too-large');
  if (!request.body) throw new ManagerError('invalid');
  const reader = request.body.getReader();
  let body = Buffer.alloc(0);
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const needed = size + value.byteLength;
      if (needed > MAX_REQUEST_BYTES) throw new ManagerError('too-large');
      if (needed > body.length) {
        const grown = Buffer.allocUnsafe(Math.min(MAX_REQUEST_BYTES, Math.max(4096, body.length * 2, needed)));
        body.copy(grown, 0, 0, size);
        body = grown;
      }
      body.set(value, size);
      size = needed;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(0, size)));
  } catch (error) {
    if (error instanceof ManagerError) throw error;
    throw new ManagerError('invalid');
  } finally {
    // The Harness carrier closes the connection for an unread streaming body.
    // Cancelling its reader here would destroy the socket before the reply.
    reader.releaseLock();
  }
}

function response(status, envelope) {
  return Response.json(envelope, { status, headers: { 'cache-control': 'no-store' } });
}

const STATUS = new Map([
  ['invalid', 400], ['forbidden', 403], ['not-found', 404], ['conflict', 409],
  ['too-large', 413], ['unavailable', 503], ['incomplete', 503],
]);

export function createFetchHandler(manager) {
  return async request => {
    if (new URL(request.url).pathname !== ROUTE) return response(404, { ok: false, code: 'not-found' });
    if (request.method !== 'POST') return response(405, { ok: false, code: 'forbidden' });
    if (request.headers.get('x-dsh-skill-manager') !== '1') return response(403, { ok: false, code: 'forbidden' });
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return response(415, { ok: false, code: 'invalid' });
    }
    try {
      const payload = await readJson(request);
      return response(200, { ok: true, value: await manager(payload, request.signal) });
    } catch (error) {
      const code = error instanceof ManagerError ? error.code : 'internal';
      return response(STATUS.get(code) ?? 500, { ok: false, code });
    }
  };
}
