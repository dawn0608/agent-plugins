import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { Button, Input, Tag } from '../../src/client/host-controls.js';
import { Switch } from '../../src/client/host-switch.js';
import { Tooltip } from '../../src/client/host-tooltip.js';

test('native controls preserve input attributes and do not create a nested button', () => {
  const html = renderToStaticMarkup(h(Input, { placeholder: 'Search', 'aria-label': 'Skills', value: 'test', onChange() {} }));
  assert.match(html, /<span[^>]*><input[^>]*placeholder="Search"/);
  assert.match(html, /aria-label="Skills"/);
  assert.match(html, /value="test"/);
  const button = renderToStaticMarkup(h(Button, { disabled: true }, 'Retry'));
  assert.equal((button.match(/<button/g) || []).length, 1);
  assert.match(button, /disabled=""/);
  assert.match(renderToStaticMarkup(h(Tag, { tone: 'warning' }, 'Read only')), /data-tone="warning"/);
  assert.match(renderToStaticMarkup(h(Tag, { tone: 'success' }, 'Allowed')), /data-tone="success"/);
  const sw = renderToStaticMarkup(h(Switch, { checked: true, label: 'Enable notifications', onChange() {} }));
  assert.match(sw, /role="switch"/);
  assert.match(sw, /aria-checked="true"/);
  assert.match(sw, /aria-label="Enable notifications"/);
  assert.match(sw, /dshui_switch_switch/);
  assert.match(sw, /dshui_switch_thumb/);
});

test('tooltip resets pointerFocus after pointerleave or pointercancel without focus', async t => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.com' });
  const values = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const descriptors = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const root = createRoot(document.getElementById('root'));
  t.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  await act(() => root.render(h(Tooltip, { label: 'Copy code' }, h('button', { type: 'button' }, 'Copy'))));
  const button = document.querySelector('button');
  const dispatch = type => button.dispatchEvent(Object.assign(new dom.window.Event(type, { bubbles: true }), { pointerType: 'mouse' }));

  // Pointer press dragged off without focusing must not suppress the next keyboard focus tooltip.
  await act(() => dispatch('pointerdown'));
  await act(() => dispatch('pointerout'));
  await act(() => button.focus());
  assert.equal(document.querySelector('[role="tooltip"]')?.textContent, 'Copy code');
  await act(() => button.blur());
  assert.equal(document.querySelector('[role="tooltip"]'), null);

  // Pointer cancel without focusing must also clear pointerFocus.
  await act(() => dispatch('pointerdown'));
  await act(() => dispatch('pointercancel'));
  await act(() => button.focus());
  assert.equal(document.querySelector('[role="tooltip"]')?.textContent, 'Copy code');
  await act(() => button.blur());

  // Pointer down directly followed by focus suppresses tooltip once, then next keyboard focus works.
  await act(() => dispatch('pointerdown'));
  await act(() => button.focus());
  assert.equal(document.querySelector('[role="tooltip"]'), null);
  await act(() => button.blur());
  await act(() => button.focus());
  assert.equal(document.querySelector('[role="tooltip"]')?.textContent, 'Copy code');
});
