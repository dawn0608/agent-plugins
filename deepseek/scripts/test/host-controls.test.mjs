import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button, Input, Tag } from '../../src/client/host-controls.js';

test('native controls preserve input attributes and do not create a nested button', () => {
  const html = renderToStaticMarkup(h(Input, { placeholder: 'Search', 'aria-label': 'Skills', value: 'test', onChange() {} }));
  assert.match(html, /<span[^>]*><input[^>]*placeholder="Search"/);
  assert.match(html, /aria-label="Skills"/);
  assert.match(html, /value="test"/);
  const button = renderToStaticMarkup(h(Button, { disabled: true }, 'Retry'));
  assert.equal((button.match(/<button/g) || []).length, 1);
  assert.match(button, /disabled=""/);
  assert.match(renderToStaticMarkup(h(Tag, { tone: 'warning' }, 'Read only')), /data-tone="warning"/);
});
