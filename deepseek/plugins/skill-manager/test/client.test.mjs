import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { createRoot } from 'react-dom/client';
import * as jsxRuntime from 'react/jsx-runtime';
import { JSDOM } from 'jsdom';
import { DICTS, NS, translateFrom } from '../src/client/i18n.js';

function loadScript(relPath, { document, DOMParser, consoleObject = console, fetchImpl = globalThis.fetch }) {
  const source = readFileSync(new URL(relPath, import.meta.url), 'utf8');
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

function makeRequire(loadChunk) {
  const req = id => {
    if (id === 'react/jsx-runtime') return jsxRuntime;
    if (id === 'react-dom') return ReactDOM;
    assert.equal(id, 'react');
    return React;
  };
  req.async = async specifier => {
    assert.equal(specifier, './client.page.js');
    return loadChunk(req);
  };
  return req;
}

test('the built client keeps startup lightweight, exposes meta().stylesheets, and lazy-loads client.page.js on panel mount', async t => {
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

  // Startup entry stays tiny (< 12 KiB); heavy page lives in lib/client.page.js.
  const entryBytes = statSync(new URL('../lib/client.js', import.meta.url)).size;
  assert.ok(entryBytes < 12 * 1024, `expected startup lib/client.js < 12 KiB, got ${entryBytes} bytes`);

  const entry = loadScript('../lib/client.js', { document: dom.window.document, DOMParser: dom.window.DOMParser, fetchImpl });
  assert.equal(entry.id, '@dawn0608/dsh-skill-manager');
  assert.equal(entry.chunk, undefined);
  assert.equal(typeof entry.meta, 'function');
  const entrySheets = entry.meta().stylesheets;
  assert.deepEqual(Object.keys(entrySheets), ['client/emblem.css']);
  assert.match(entrySheets['client/emblem.css'].text(), /\.dshskill_emblem/);
  assert.doesNotMatch(entrySheets['client/emblem.css'].text(), /KaTeX/);

  let chunkLoads = 0;
  let chunkDescriptor;
  const req = makeRequire(requireFn => {
    chunkLoads += 1;
    chunkDescriptor = loadScript('../lib/client.page.js', { document: dom.window.document, DOMParser: dom.window.DOMParser, fetchImpl });
    assert.equal(chunkDescriptor.id, '@dawn0608/dsh-skill-manager');
    assert.equal(chunkDescriptor.chunk, 'client.page.js');
    return chunkDescriptor.factory(requireFn);
  });

  const client = entry.factory(req);
  assert.equal(client.name, 'skill-manager');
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

  // Chunk is not loaded until the user opens the Skills panel, and no manual <style> is injected into document.head.
  assert.equal(chunkLoads, 0);
  assert.equal(dom.window.document.head.querySelectorAll('style').length, 0);

  await React.act(async () => {
    root.render(React.createElement(main.Component));
    await new Promise(resolve => setTimeout(resolve, 20));
  });
  assert.equal(chunkLoads, 1);
  assert.equal(typeof chunkDescriptor.meta, 'function');
  const pageSheets = chunkDescriptor.meta().stylesheets;
  assert.deepEqual(Object.keys(pageSheets), [
    'shared/host-controls.css',
    'shared/host-document.css',
    'node_modules/katex/dist/katex.min.css',
    'client/style.css',
  ]);
  assert.match(pageSheets['node_modules/katex/dist/katex.min.css'].text(), /KaTeX/);
  assert.match(dom.window.document.body.textContent, /技能/);

  effects.forEach(dispose => dispose());
  assert.equal(dictionaries, undefined);
});

test('skips duplicate slot registrations when sidebar or main already hosts skill-manager', () => {
  const dom = new JSDOM('<!doctype html>');
  const warnings = [];
  const entry = loadScript('../lib/client.js', {
    document: dom.window.document,
    DOMParser: dom.window.DOMParser,
    consoleObject: { ...console, warn: (...args) => warnings.push(args.join(' ')) },
  });
  const client = entry.factory(makeRequire(() => { throw new Error('should not load chunk'); }));
  const registrations = [];
  const effects = [];
  client.apply({
    effect(op) { effects.push(op()); },
    slots: {
      inject(_slot, cb) { cb(); },
      entries(slotName) {
        return slotName === 'sidebar.panellist'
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
  const files = readdirSync(new URL('../lib', import.meta.url)).filter(file => /\.(?:js|map)$/.test(file));
  assert.ok(files.includes('index.js'));
  assert.ok(files.includes('client.js'));
  assert.ok(files.includes('client.page.js'));
  for (const file of files) {
    const source = readFileSync(new URL(`../lib/${file}`, import.meta.url), 'utf8');
    const forbidden = /disabledSkills|setEnabled|skill-manager-local-policy|dshskill_toggle|dshui_switch|policy-registration/;
    assert.equal(forbidden.exec(source)?.[0] ?? null, null, file);
  }
});
