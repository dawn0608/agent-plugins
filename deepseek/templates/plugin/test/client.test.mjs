import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function loadClient({ document, consoleObject = console } = {}) {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let entry;
  const window = {
    __ModuleLoader__: {
      load(value) {
        entry = value;
      },
    },
  };
  vm.runInNewContext(source, { window, console: consoleObject, document });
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

test('client bundle registers the package name as its loader id', () => {
  const entry = loadClient();
  assert.equal(entry.id, pkg.name);
  assert.equal(typeof entry.factory, 'function');
});

test('client factory exposes apply and the declared services', () => {
  const entry = loadClient();
  const mod = entry.factory(fakeRequire);
  assert.equal(typeof mod.apply, 'function');
  assert.deepEqual([...mod.inject].sort(), ['locale', 'slots']);
});

test('client skips duplicate slot registration and cleans up injected styles on dispose', () => {
  const tags = [];
  const document = {
    createElement: () => ({ dataset: {}, textContent: '', remove() { tags.splice(tags.indexOf(this), 1); } }),
    head: { appendChild: tag => { tags.push(tag); } },
  };
  const warnings = [];
  const mod = loadClient({ document, consoleObject: { ...console, warn: (...args) => warnings.push(args.join(' ')) } }).factory(fakeRequire);
  const registrations = [];
  const disposers = [];
  mod.apply({
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); },
    locale: { register: () => () => {}, bind: () => key => key, subscribe: () => () => {}, getSnapshot: () => ({ active: 'en', revision: 1 }) },
    slots: {
      inject: (_name, cb) => cb(),
      entries: () => [{ options: { id: 'example' } }],
      register: (options, component) => registrations.push({ options, component }),
    },
  });
  assert.equal(registrations.length, 0);
  assert.equal(warnings.length, 1);
  assert.equal(tags.length, 1);
  disposers.forEach(dispose => dispose());
  assert.equal(tags.length, 0);
});
