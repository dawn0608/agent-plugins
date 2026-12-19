/**
 * Persistent preference store for desktop-notify (localStorage + external store API).
 */

export const STORAGE_KEY = 'dsh-desktop-notify:prefs:v1';

export const DEFAULT_PREFS = Object.freeze({
  enabled: true,
  onlyWhenBackground: true,
  sound: true,
  onCompleted: true,
  onInteraction: true,
  onError: true,
});

function sanitizePrefs(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  return Object.freeze({
    enabled: typeof input.enabled === 'boolean' ? input.enabled : DEFAULT_PREFS.enabled,
    onlyWhenBackground: typeof input.onlyWhenBackground === 'boolean'
      ? input.onlyWhenBackground
      : DEFAULT_PREFS.onlyWhenBackground,
    sound: typeof input.sound === 'boolean' ? input.sound : DEFAULT_PREFS.sound,
    onCompleted: typeof input.onCompleted === 'boolean' ? input.onCompleted : DEFAULT_PREFS.onCompleted,
    onInteraction: typeof input.onInteraction === 'boolean' ? input.onInteraction : DEFAULT_PREFS.onInteraction,
    onError: typeof input.onError === 'boolean' ? input.onError : DEFAULT_PREFS.onError,
  });
}

function readStored(storage) {
  if (!storage || typeof storage.getItem !== 'function') return DEFAULT_PREFS;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    return sanitizePrefs(JSON.parse(raw));
  } catch {
    return DEFAULT_PREFS;
  }
}

export function createPrefsStore(storage = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : undefined) {
  let current = readStored(storage);
  const listeners = new Set();

  function emit() {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  return {
    getSnapshot: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(patch) {
      const next = sanitizePrefs({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) });
      const changed = Object.keys(DEFAULT_PREFS).some(key => next[key] !== current[key]);
      if (!changed) return current;
      current = next;
      if (storage && typeof storage.setItem === 'function') {
        try {
          storage.setItem(STORAGE_KEY, JSON.stringify(current));
        } catch {
          // Ignore storage quota or private-mode errors.
        }
      }
      emit();
      return current;
    },
  };
}
