/**
 * Local notification sound resolution and playback matching Antigravity CLI
 * and Claude Code desktop-notify:
 *   1. DESKTOP_NOTIFY_SOUND (if set and readable .wav/.caf/.aiff)
 *   2. /Applications/ChatGPT.app/Contents/Resources/codex-notification.wav on macOS
 *   3. Otherwise null (caller falls back to OS default notification sound).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { spawn } from 'node:child_process';

export const DEFAULT_LOCAL_SOUND = '/Applications/ChatGPT.app/Contents/Resources/codex-notification.wav';
export const MAX_SOUND_BYTES = 5 * 1024 * 1024;
const MIN_PLAY_GAP_MS = 250;

const SOUND_MIME = Object.assign(Object.create(null), {
  '.wav': 'audio/wav',
  '.caf': 'audio/x-caf',
  '.aiff': 'audio/aiff',
});

const STREAMABLE_EXTS = new Set(['.wav']);

function inspectSoundFile(filePath, { exists = existsSync, stat = statSync } = {}) {
  const full = resolve(filePath);
  const ext = extname(full).toLowerCase();
  if (!Object.hasOwn(SOUND_MIME, ext)) return null;
  try {
    if (!exists(full)) return null;
    const info = stat(full);
    if (!info.isFile() || info.size <= 0 || info.size > MAX_SOUND_BYTES) return null;
    return {
      file: full,
      ext,
      mime: SOUND_MIME[ext],
      streamable: STREAMABLE_EXTS.has(ext),
    };
  } catch {
    return null;
  }
}

export function resolveSound({
  configuredPath = '',
  env = process.env,
  platform = process.platform,
  exists = existsSync,
  stat = statSync,
} = {}) {
  const hostPlayable = platform === 'darwin';
  const configured = typeof configuredPath === 'string' ? configuredPath.trim() : '';
  if (configured !== '') {
    const found = inspectSoundFile(configured, { exists, stat });
    return found ? { ...found, hostPlayable } : null;
  }
  const explicit = typeof env?.DESKTOP_NOTIFY_SOUND === 'string' ? env.DESKTOP_NOTIFY_SOUND.trim() : '';
  if (explicit !== '') {
    const found = inspectSoundFile(explicit, { exists, stat });
    return found ? { ...found, hostPlayable } : null;
  }
  if (platform === 'darwin') {
    const found = inspectSoundFile(DEFAULT_LOCAL_SOUND, { exists, stat });
    return found ? { ...found, hostPlayable } : null;
  }
  return null;
}

export function soundMetadata(sound) {
  if (!sound) return { available: false, streamable: false, hostPlayable: false };
  return {
    available: true,
    streamable: Boolean(sound.streamable),
    hostPlayable: Boolean(sound.hostPlayable),
  };
}

export function readSoundBytes(sound, readFile = readFileSync) {
  if (!sound || !sound.streamable) return null;
  try {
    const data = readFile(sound.file);
    if (!Buffer.isBuffer(data) || data.length === 0 || data.length > MAX_SOUND_BYTES) return null;
    return data;
  } catch {
    return null;
  }
}

export function createSoundPlayer({
  resolveFn = resolveSound,
  spawnImpl = spawn,
  platform = process.platform,
  now = () => Date.now(),
} = {}) {
  let lastPlayedAt = 0;

  return function play() {
    if (platform !== 'darwin') return false;
    const sound = resolveFn();
    if (!sound) return false;
    const current = now();
    if (current - lastPlayedAt < MIN_PLAY_GAP_MS) return true;
    lastPlayedAt = current;
    try {
      const child = spawnImpl('/usr/bin/afplay', [sound.file], {
        detached: true,
        stdio: 'ignore',
      });
      child?.on?.('error', () => {});
      child?.unref?.();
      return true;
    } catch {
      return false;
    }
  };
}
