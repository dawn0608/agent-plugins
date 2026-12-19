import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { isRecord, normalizeSkillPath } from './skill.js';

const MAX_PROVENANCE_BYTES = 1024 * 1024;
const CACHE_LIMIT = 16;

const manifestCache = new Map();

function statSignature(stats) {
  return `${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
}

async function readManifest(path) {
  const linkInfo = await lstat(path, { bigint: true });
  if (!linkInfo.isFile() || linkInfo.size > BigInt(MAX_PROVENANCE_BYTES)) return undefined;
  const signature = statSignature(linkInfo);
  const cached = manifestCache.get(path);
  if (cached !== undefined && cached.signature === signature) return cached.records;

  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  await using file = await open(path, flags);
  const stats = await file.stat({ bigint: true });
  if (!stats.isFile() || stats.size > BigInt(MAX_PROVENANCE_BYTES)) return undefined;

  const chunks = [];
  let total = 0;
  const chunkSize = Math.min(Math.max(Number(stats.size), 4096), 65536);
  const chunk = Buffer.allocUnsafe(chunkSize);
  for (;;) {
    const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > MAX_PROVENANCE_BYTES) return undefined;
    chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
  }
  const records = JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
  if (!isRecord(records)) return undefined;

  if (manifestCache.size >= CACHE_LIMIT) {
    const oldest = manifestCache.keys().next();
    if (!oldest.done) manifestCache.delete(oldest.value);
  }
  manifestCache.set(path, { signature: statSignature(stats), records });
  return records;
}

function repositoryUrl(value) {
  if (typeof value !== 'string' || !/^https:\/\/[^\s\\?#\p{Cc}]+$/iu.test(value)) return undefined;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return undefined;
  return url.href;
}

function safeManifestSegments(key) {
  if (typeof key !== 'string' || key === '' || key.includes('\\') || key.includes('\0')) return undefined;
  const segments = key.split('/');
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return undefined;
  return segments;
}

function toProvenanceEntry(record) {
  if (!isRecord(record) || (record.origin !== 'self' && record.origin !== 'third-party')) return undefined;
  const repository = repositoryUrl(record.repository);
  return repository ? { origin: record.origin, repository } : { origin: record.origin };
}

export async function readProvenance(agentsHome) {
  if (!agentsHome) return async () => undefined;
  let root;
  let records;
  try {
    root = await realpath(join(agentsHome, 'skills'));
    records = await readManifest(join(root, '.provenance.json'));
  } catch {
    return async () => undefined;
  }
  if (!isRecord(records)) return async () => undefined;

  const isWin = process.platform === 'win32';
  const normalizedRoot = normalizeSkillPath(root);
  const byKey = new Map();
  const validEntries = [];
  for (const [key, record] of Object.entries(records)) {
    const segments = safeManifestSegments(key);
    const entry = segments ? toProvenanceEntry(record) : undefined;
    if (!entry) continue;
    const lookupKey = isWin ? key.toLowerCase() : key;
    byKey.set(lookupKey, entry);
    validEntries.push({ segments, entry });
  }

  let realPathIndexPromise;
  function getRealPathIndex() {
    realPathIndexPromise ??= (async () => {
      const index = new Map();
      await Promise.all(validEntries.map(async ({ segments, entry }) => {
        const candidate = join(root, ...segments);
        try {
          const resolved = await realpath(candidate);
          index.set(normalizeSkillPath(resolved), entry);
        } catch {
          // Ignore missing or broken skill entries.
        }
      }));
      return index;
    })();
    return realPathIndexPromise;
  }

  return async skill => {
    if (skill.source !== 'user-agents' || typeof skill.path !== 'string' || !isAbsolute(skill.path)) return undefined;
    const normalizedSkillPath = normalizeSkillPath(skill.path);
    const rel = relative(normalizedRoot, normalizedSkillPath);
    if (rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) {
      const key = rel.split(sep).join('/');
      return byKey.get(isWin ? key.toLowerCase() : key);
    }
    // Symlinked skills inside ~/.agents/skills/ resolve outside `root`; match against resolved manifest entries only.
    const index = await getRealPathIndex();
    return index.get(normalizedSkillPath);
  };
}
