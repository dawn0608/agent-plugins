import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { createTranslator } from '../src/client/i18n.js';
import { createPrefsStore, STORAGE_KEY } from '../src/client/prefs.js';
import { createNotifyController } from '../src/client/notifier.js';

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

test('client bundle registers its package name as loader id and mounts into settings.general.group.notifications.item', () => {
  const { loaded, mod } = loadBuiltClient();
  assert.equal(loaded.id, pkg.name);
  assert.equal(typeof mod.apply, 'function');
  assert.deepEqual([...mod.inject], ['slots', 'locale']);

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
  assert.equal(registered[0].options.registrant, pkg.name);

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

test('prefsStore persists boolean updates safely and ignores malformed storage', () => {
  const storage = createMemoryStorage();
  storage.setItem(STORAGE_KEY, '{broken');
  const store = createPrefsStore(storage);
  assert.equal(store.getSnapshot().enabled, true);
  assert.equal(store.getSnapshot().onlyWhenBackground, true);

  let changes = 0;
  store.subscribe(() => { changes += 1; });
  store.update({ sound: false, onlyWhenBackground: false });
  assert.equal(changes, 1);
  assert.equal(store.getSnapshot().sound, false);
  assert.equal(store.getSnapshot().onlyWhenBackground, false);

  const reloaded = createPrefsStore(storage);
  assert.equal(reloaded.getSnapshot().sound, false);
  assert.equal(reloaded.getSnapshot().onlyWhenBackground, false);
});

test('notifyController delivers background replies, respects DND when viewing active session, handles pending questions, and navigates on click', async () => {
  const listStore = createSubscribable({
    byId: {
      'sess-a': { id: 'sess-a', title: 'API Cleanup', running: true, retainedBy: { mainView: 1 } },
      'sess-b': { id: 'sess-b', title: 'Background Task', running: true, retainedBy: {} },
    },
  });
  const pendingStore = createSubscribable(new Map());

  const openedSessions = [];
  let winFocused = 0;
  let visible = true;
  let focused = true;

  const doc = {
    get visibilityState() { return visible ? 'visible' : 'hidden'; },
    hasFocus: () => focused,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    focus: () => { winFocused += 1; },
    addEventListener: () => {},
    removeEventListener: () => {},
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

  let queuedResponses = [
    { ok: true, bootId: 'b1', cursor: 10, events: [], resolvedApprovals: [] },
    {
      ok: true,
      bootId: 'b1',
      cursor: 11,
      events: [{
        seq: 11,
        kind: 'completed',
        sessionId: 'sess-a',
        sessionTitle: 'API Cleanup',
        body: 'Finished active session.',
        tag: 'dsh:turn:sess-a:1',
      }],
      resolvedApprovals: [],
    },
    {
      ok: true,
      bootId: 'b1',
      cursor: 12,
      events: [{
        seq: 12,
        kind: 'completed',
        sessionId: 'sess-b',
        sessionTitle: 'Background Task',
        body: 'Finished background session.',
        tag: 'dsh:turn:sess-b:1',
      }],
      resolvedApprovals: [],
    },
    { ok: true, bootId: 'b1', cursor: 12, events: [], resolvedApprovals: [] },
  ];
  const fetchedUrls = [];
  const fetchImpl = async url => {
    fetchedUrls.push(url);
    const body = queuedResponses.shift() ?? { ok: true, bootId: 'b1', cursor: 12, events: [], resolvedApprovals: [] };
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
    doc,
    win,
  });

  controller.start();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(fetchedUrls[0], 'api/desktop-notify/events');
  assert.equal(notifications.length, 0);

  // Active viewed session finishes while window is visible + focused -> suppressed by DND.
  listStore.set({
    byId: {
      'sess-a': { id: 'sess-a', title: 'API Cleanup', running: false, retainedBy: { mainView: 1 } },
      'sess-b': { id: 'sess-b', title: 'Background Task', running: true, retainedBy: {} },
    },
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(notifications.length, 0);

  // Non-viewed session B finishes -> notification is delivered!
  listStore.set({
    byId: {
      'sess-a': { id: 'sess-a', title: 'API Cleanup', running: false, retainedBy: { mainView: 1 } },
      'sess-b': { id: 'sess-b', title: 'Background Task', running: false, retainedBy: {} },
    },
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, 'Background Task · 回复完成');
  assert.equal(notifications[0].options.body, 'Finished background session.');
  assert.equal(notifications[0].options.silent, false);

  // Clicking notification focuses window and opens sess-b.
  notifications[0].onclick();
  assert.equal(winFocused, 1);
  assert.deepEqual(openedSessions, ['sess-b']);
  assert.equal(notifications[0].closed, true);

  // Pending plan-review interaction on hidden window triggers client fallback notification.
  visible = false;
  pendingStore.set(new Map([['sess-a', { id: 'plan-1', kind: 'plan-review', title: 'Review migration plan' }]]));
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(notifications.length, 2);
  assert.equal(notifications[1].title, 'API Cleanup · 计划待确认');
  assert.equal(notifications[1].options.body, 'Review migration plan');

  // Test button bypasses DND even when active & visible.
  visible = true;
  focused = true;
  const testResult = await controller.sendTest();
  assert.deepEqual(testResult, { ok: true });
  assert.equal(notifications.length, 3);
  assert.match(notifications[2].title, /测试通知/);

  controller.stop();
});
