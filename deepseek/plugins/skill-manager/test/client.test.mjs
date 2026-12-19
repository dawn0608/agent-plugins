import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { createRoot } from 'react-dom/client';
import * as jsxRuntime from 'react/jsx-runtime';
import { JSDOM } from 'jsdom';
import { DICTS, NS, translateFrom } from '../src/client/i18n.js';

function loadBundle({ document, DOMParser, consoleObject = console, fetchImpl = globalThis.fetch }) {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let entry;
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load: value => { entry = value; } } },
    document,
    DOMParser,
    console: consoleObject,
    AbortController,
    AbortSignal,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    fetch: fetchImpl,
  });
  return entry;
}

function makeRequire() {
  return id => {
    if (id === 'react/jsx-runtime') return jsxRuntime;
    if (id === 'react-dom') return ReactDOM;
    assert.equal(id, 'react');
    return React;
  };
}

test('the built client contributes sidebar/main entries, lazy-injects page CSS on mount, and cleans up on dispose', async t => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://example.com' });
  const values = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const descriptors = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const root = createRoot(document.getElementById('root'));
  t.after(async () => {
    await React.act(() => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const fetchImpl = async () => Response.json({ ok: true, value: { skills: [], complete: true } });

  const entry = loadBundle({ document: dom.window.document, DOMParser: dom.window.DOMParser, fetchImpl });
  assert.equal(entry.id, '@dawn0608/dsh-skill-manager');
  const client = entry.factory(makeRequire());
  assert.deepEqual([...client.inject].sort(), ['locale', 'slots']);

  const effects = [];
  const registrations = [];
  let owner;
  let language = 'en';
  let dictionaries;
  client.apply({
    effect(operation) { effects.push(operation()); },
    slots: {
      inject(slot, callback) {
        owner = slot;
        try { callback(); } finally { owner = null; }
      },
      register(options, Component) {
        assert.equal(owner, options.name);
        registrations.push({ options, Component });
      },
    },
    locale: {
      register(namespace, dict) {
        assert.equal(namespace, NS);
        dictionaries = dict;
        return () => { dictionaries = undefined; };
      },
      bind(namespace) {
        assert.equal(namespace, NS);
        return (key, params) => translateFrom(dictionaries[language], key, params);
      },
      getSnapshot: () => ({ active: language, revision: 1 }),
      subscribe: () => () => {},
    },
  });

  assert.equal(registrations.length, 2);
  const [sidebar, main] = registrations;
  assert.equal(sidebar.options.name, 'sidebar.panellist');
  assert.equal(sidebar.options.id, 'skill-manager');
  assert.equal(sidebar.options.order, 5);
  assert.equal(sidebar.options.label(), DICTS.en.title);
  language = 'zh';
  assert.equal(sidebar.options.label(), DICTS.zh.title);
  assert.equal(main.options.name, 'main');
  assert.equal(main.options.key, sidebar.options.id);
  assert.equal(typeof sidebar.Component, 'function');
  assert.equal(typeof main.Component, 'function');

  // Only minimal emblem CSS is injected on apply(); heavy document/KaTeX CSS waits for page mount.
  let styles = [...dom.window.document.head.querySelectorAll('style')];
  assert.equal(styles.length, 1);
  assert.equal(styles[0].dataset.plugin, entry.id);
  assert.match(styles[0].textContent, /\.dshskill_emblem/);
  assert.doesNotMatch(styles[0].textContent, /KaTeX/);

  await React.act(() => root.render(React.createElement(main.Component)));
  styles = [...dom.window.document.head.querySelectorAll('style')];
  assert.equal(styles.length, 2);
  assert.match(styles[1].textContent, /KaTeX/);

  effects.forEach(dispose => dispose());
  assert.equal(dom.window.document.head.querySelectorAll('style').length, 0);
  assert.equal(dictionaries, undefined);
});

test('skips duplicate slot registrations when sidebar or main already hosts skill-manager', () => {
  const dom = new JSDOM('<!doctype html>');
  const warnings = [];
  const entry = loadBundle({
    document: dom.window.document,
    DOMParser: dom.window.DOMParser,
    consoleObject: { ...console, warn: (...args) => warnings.push(args.join(' ')) },
  });
  const client = entry.factory(makeRequire());
  const registrations = [];
  const effects = [];
  client.apply({
    effect(op) { effects.push(op()); },
    slots: {
      inject(_slot, cb) { cb(); },
      entries(name) {
        return name === 'sidebar.panellist'
          ? [{ options: { id: 'skill-manager' } }]
          : [{ options: { key: 'skill-manager' } }];
      },
      register(options, Component) { registrations.push({ options, Component }); },
    },
    locale: {
      register: () => () => {},
      bind: () => key => key,
      getSnapshot: () => ({ active: 'en', revision: 1 }),
      subscribe: () => () => {},
    },
  });
  assert.equal(registrations.length, 0);
  assert.equal(warnings.length, 2);
  effects.forEach(dispose => dispose());
  dom.window.close();
});

test('the client dictionaries cover the same UI keys in both languages', () => {
  assert.deepEqual(Object.keys(DICTS.zh).sort(), Object.keys(DICTS.en).sort());
});

test('published runtime artifacts contain no skill controls or policy implementation', () => {
  const files = readdirSync(new URL('../lib', import.meta.url)).filter(name => /\.(?:js|map)$/.test(name));
  assert.ok(files.includes('index.js'));
  assert.ok(files.includes('client.js'));
  for (const file of files) {
    const source = readFileSync(new URL(`../lib/${file}`, import.meta.url), 'utf8');
    const forbidden = /disabledSkills|setEnabled|skill-manager-local-policy|dshskill_toggle|dshui_switch|policy-registration/;
    assert.equal(forbidden.exec(source)?.[0] ?? null, null, file);
  }
});
