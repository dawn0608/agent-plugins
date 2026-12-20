import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator } from '../src/client/i18n.js';
import { createPrefsStore, DEFAULT_PREFS, STORAGE_KEY } from '../src/client/prefs.js';
import { createNotifyController } from '../src/client/notifier.js';
import { createSettingsComponent } from '../src/client/settings.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const clientBundle = readFileSync(join(root, 'lib/client.js'), 'utf8');
const require = createRequire(import.meta.url);

function loadBuiltClient() {
  let loaded;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(descriptor) {
          loaded = descriptor;
        },
      },
    },
    console,
  };
  vm.runInNewContext(clientBundle, sandbox, { filename: 'lib/client.js' });
  const mod = loaded.factory(id => require(id));
  return { loaded, mod };
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, val) => { map.set(key, String(val)); },
  };
}

function createSubscribable(initial) {
  let value = initial;
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

test('client bundle registers package name, exposes meta().stylesheets, mounts into notifications slot, and renders a single native Switch row', () => {
  const { loaded, mod } = loadBuiltClient();
  assert.equal(loaded.id, pkg.name);
  assert.equal(mod.name, 'desktop-notify');
  assert.equal(typeof mod.apply, 'function');
  assert.deepEqual([...mod.inject], ['slots', 'locale']);
  assert.equal(typeof loaded.meta, 'function');
  const sheets = loaded.meta().stylesheets;
  assert.deepEqual(Object.keys(sheets), [
    'shared/host-switch.css',
    'client/style.css',
  ]);
  assert.match(sheets['shared/host-switch.css'].text(), /\.dshui_switch_switch/);
  assert.match(sheets['client/style.css'].text(), /\.dshntf_row/);

  const registered = [];
  const ctx = {
    locale: {
      register: () => () => {},
      bind: () => key => key,
      getSnapshot: () => ({ active: 'zh', revision: 1 }),
      subscribe: () => () => {},
    },
    slots: {
      entries: () => registered,
      inject: (_name, cb) => cb(),
      register(options, component) {
        registered.push({ options, component });
        return () => {};
      },
    },
    get: () => undefined,
    effect: fn => fn() ?? (() => {}),
  };

  mod.apply(ctx);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].options.name, 'settings.general.group.notifications.item');
  assert.equal(registered[0].options.id, 'desktop-notify');
  assert.equal(registered[0].options.locale, 'desktop-notify');
  assert.equal(registered[0].options.registrant, undefined);

  // Settings component renders only the master Switch row without permission Tag, test Button, or extra rows.
  const prefsStore = createPrefsStore(createMemoryStorage());
  const translate = createTranslator(ctx);
  const controller = { ensurePermission: async () => 'granted' };
  const Settings = createSettingsComponent(ctx, { prefsStore, controller, translate });
  const html = renderToStaticMarkup(h(Settings));
  assert.equal((html.match(/role="switch"/g) || []).length, 1);
  assert.match(html, /dshui_switch_switch/);
  assert.doesNotMatch(html, /dshui_button_button/);
  assert.doesNotMatch(html, /dshui_tag_tag/);
  assert.match(html, />在回复完成、提问、计划审批或任务出错时自动发送系统通知</);
  assert.doesNotMatch(html, /已允许|发送测试通知|仅在后台|通知提示音/);

  // Duplicate registration is skipped cleanly.
  const warnings = [];
  const origWarn = console.warn;
  console.warn = msg => warnings.push(msg);
  try {
    mod.apply(ctx);
  } finally {
    console.warn = origWarn;
  }
  assert.equal(registered.length, 1);
  assert.equal(warnings.length, 1);
});

test('prefsStore only retains enabled without background, sound, or per-event keys', () => {
  assert.deepEqual(Object.keys(DEFAULT_PREFS), ['enabled']);
  const storage = createMemoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify({
    enabled: false,
    onlyWhenBackground: true,
    sound: false,
    onCompleted: false,
  }));
  const store = createPrefsStore(storage);
  assert.deepEqual(store.getSnapshot(), { enabled: false });
  assert.equal('onlyWhenBackground' in store.getSnapshot(), false);
  assert.equal('sound' in store.getSnapshot(), false);
  assert.equal('onCompleted' in store.getSnapshot(), false);
});

test('notifyController always notifies active and background sessions, plays shared sound without double-beeping, and respects master switch', async () => {
  const listStore = createSubscribable({
    byId: {
      'sess-a': { id: 'sess-a', title: 'API Cleanup', running: true, retainedBy: { mainView: 1 } },
      'sess-b': { id: 'sess-b', title: 'Background Task', running: true, retainedBy: {} },
    },
  });
  const pendingStore = createSubscribable(new Map());

  const openedSessions = [];
  let winFocused = 0;

  const win = {
    location: { protocol: 'dsh-app:', hostname: 'app' },
    focus: () => { winFocused += 1; },
  };

  const notifications = [];
  class FakeNotification {
    static permission = 'granted';
    static async requestPermission() { return 'granted'; }
    constructor(title, options) {
      this.title = title;
      this.options = options;
      this.closed = false;
      notifications.push(this);
    }
    close() {
      this.closed = true;
    }
  }

  let audioPlayCalls = 0;
  let audioShouldReject = false;
  class FakeAudio {
    constructor(src) {
      this.src = src;
    }
    async play() {
      audioPlayCalls += 1;
      if (audioShouldReject) throw new Error('NotAllowedError');
    }
  }

  const sharedSound = { available: true, streamable: true, hostPlayable: true };
  const noSound = { available: false, streamable: false, hostPlayable: false };
  let hostSoundFallbackCalls = 0;
  const queuedResponses = [
    { ok: true, bootId: 'b1', cursor: 10, sound: sharedSound, events: [] },
    {
      ok: true,
      bootId: 'b1',
      cursor: 11,
      sound: sharedSound,
      events: [{
        seq: 11,
        kind: 'completed',
        sessionId: 'sess-a',
        sessionTitle: 'API Cleanup',
        body: 'Finished active session.',
        tag: 'dsh:turn:sess-a:1',
      }],
    },
    {
      ok: true,
      bootId: 'b1',
      cursor: 12,
      sound: sharedSound,
      events: [{
        seq: 12,
        kind: 'completed',
        sessionId: 'sess-b',
        sessionTitle: 'Background Task',
        body: 'Finished background session.',
        tag: 'dsh:turn:sess-b:1',
      }],
    },
    { ok: true, bootId: 'b1', cursor: 12, sound: sharedSound, events: [] },
    {
      ok: true,
      bootId: 'b1',
      cursor: 13,
      sound: noSound,
      events: [{
        seq: 13,
        kind: 'completed',
        sessionId: 'sess-a',
        sessionTitle: 'API Cleanup',
        body: 'OS default sound turn.',
        tag: 'dsh:turn:sess-a:2',
      }],
    },
    {
      ok: true,
      bootId: 'b1',
      cursor: 14,
      sound: sharedSound,
      events: [{
        seq: 14,
        kind: 'completed',
        sessionId: 'sess-a',
        sessionTitle: 'API Cleanup',
        body: 'Disabled turn.',
        tag: 'dsh:turn:sess-a:3',
      }],
    },
  ];

  const fetchImpl = async (url, init) => {
    if (url === 'api/desktop-notify/sound/play' && init?.method === 'POST') {
      assert.equal(init?.headers?.['x-dsh-desktop-notify'], '1');
      hostSoundFallbackCalls += 1;
      return { ok: true, json: async () => ({ ok: true }) };
    }
    const body = queuedResponses.shift() ?? { ok: true, bootId: 'b1', cursor: 14, sound: sharedSound, events: [] };
    return { ok: true, json: async () => body };
  };

  const ctx = {
    locale: { getSnapshot: () => ({ active: 'zh', revision: 1 }) },
    get(name) {
      if (name === 'sessions') return { list: listStore };
      if (name === 'uiSession') return { pendingInteractions: pendingStore };
      if (name === 'uiWorkspace') return { openSession: id => openedSessions.push(id) };
      return undefined;
    },
  };

  const prefsStore = createPrefsStore(createMemoryStorage());
  const translate = createTranslator(ctx);
  const controller = createNotifyController({
    ctx,
    prefsStore,
    translate,
    fetchImpl,
    NotificationImpl: FakeNotification,
    AudioImpl: FakeAudio,
    win,
  });

  controller.start();
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(notifications.length, 0);

  // Active viewed session finishes in foreground -> ALWAYS notifies with shared sound and silent: true (no double-beep).
  listStore.set({
    byId: {
      'sess-a': { id: 'sess-a', title: 'API Cleanup', running: false, retainedBy: { mainView: 1 } },
      'sess-b': { id: 'sess-b', title: 'Background Task', running: true, retainedBy: {} },
    },
  });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, 'API Cleanup');
  assert.equal(notifications[0].options.body, 'Finished active session.');
  assert.equal(notifications[0].options.silent, true);
  assert.equal(audioPlayCalls, 1);
  assert.equal(hostSoundFallbackCalls, 0);

  // Background session finishes -> notifies and clicking opens sess-b.
  listStore.set({
    byId: {
      'sess-a': { id: 'sess-a', title: 'API Cleanup', running: false, retainedBy: { mainView: 1 } },
      'sess-b': { id: 'sess-b', title: 'Background Task', running: false, retainedBy: {} },
    },
  });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(notifications.length, 2);
  assert.equal(notifications[1].title, 'Background Task');
  assert.equal(notifications[1].options.body, 'Finished background session.');
  assert.equal(notifications[1].options.silent, true);
  assert.equal(audioPlayCalls, 2);

  notifications[1].onclick();
  assert.equal(winFocused, 1);
  assert.deepEqual(openedSessions, ['sess-b']);

  // Ordinary tool approval pendingInteraction is ignored.
  pendingStore.set(new Map([['sess-a', { id: 'appr-1', kind: 'approval', toolName: 'bash' }]]));
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(notifications.length, 2);

  // Plan review interaction when Audio.play() is blocked falls back to Host sound playback.
  audioShouldReject = true;
  pendingStore.set(new Map([['sess-a', { callId: 'plan-1', kind: 'plan-review' }]]));
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(notifications.length, 3);
  assert.equal(notifications[2].title, 'API Cleanup');
  assert.equal(notifications[2].options.body, '计划已就绪，需要批准。');
  assert.equal(notifications[2].options.silent, true);
  assert.equal(hostSoundFallbackCalls, 1);

  // When no custom sound is available, OS default sound is used (silent: false).
  await controller.pullHostEvents({ baseline: false });
  assert.equal(notifications.length, 4);
  assert.equal(notifications[3].options.body, 'OS default sound turn.');
  assert.equal(notifications[3].options.silent, false);

  // Disabling the master switch suppresses notifications completely.
  prefsStore.update({ enabled: false });
  await controller.pullHostEvents({ baseline: false });
  assert.equal(notifications.length, 4);

  controller.stop();
});
