import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function loadClient({ consoleObject = console } = {}) {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let entry;
  const window = {
    __ModuleLoader__: {
      load(value) {
        entry = value;
      },
    },
  };
  vm.runInNewContext(source, { window, console: consoleObject });
  assert.ok(entry, 'client bundle did not call window.__ModuleLoader__.load');
  return entry;
}

function fakeRequire() {
  return {
    createElement: (type, props, children) => ({ type, props, children }),
    createPortal: () => null,
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
}

test('client bundle registers the package name and exposes compiled styles via meta().stylesheets', () => {
  const entry = loadClient();
  assert.equal(entry.id, pkg.name);
  assert.equal(typeof entry.factory, 'function');
  assert.equal(typeof entry.meta, 'function');
  const sheets = entry.meta().stylesheets;
  assert.ok(sheets && typeof sheets['client/style.css']?.text === 'function');
  assert.match(sheets['client/style.css'].text(), /\.dshex_anchor/);
});

test('client factory exposes name, apply, and declared services', () => {
  const entry = loadClient();
  const mod = entry.factory(fakeRequire);
  assert.equal(mod.name, 'example');
  assert.equal(typeof mod.apply, 'function');
  assert.deepEqual([...mod.inject].sort(), ['locale', 'slots']);
});

test('client registers locale-bound slot without registrant and skips duplicate registration', () => {
  const warnings = [];
  const mod = loadClient({ consoleObject: { ...console, warn: (...args) => warnings.push(args.join(' ')) } }).factory(fakeRequire);
  const registrations = [];
  let occupied = false;
  const ctx = {
    effect(fn) { fn(); },
    locale: { register: () => () => {}, bind: () => key => key, subscribe: () => () => {}, getSnapshot: () => ({ active: 'en', revision: 1 }) },
    slots: {
      inject: (_name, cb) => cb(),
      entries: () => (occupied ? [{ options: { id: 'example' } }] : []),
      register: (options, component) => registrations.push({ options, component }),
    },
  };

  mod.apply(ctx);
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].options.locale, 'example');
  assert.equal(registrations[0].options.registrant, undefined);

  occupied = true;
  mod.apply(ctx);
  assert.equal(registrations.length, 1);
  assert.equal(warnings.length, 1);
});
