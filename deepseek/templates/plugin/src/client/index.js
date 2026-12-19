/** Client half: compose the UI and register it on a slot. */
import * as React from 'react';
import { createTranslator, NS, registerLocale } from './i18n.js';
import './style.css';

const h = React.createElement;
const PLUGIN_ID = '@dawn0608/dsh-example';

function createEntry(fallbackTranslate) {
  function ExampleEntry(props) {
    const t = typeof props?.t === 'function' ? props.t : fallbackTranslate;
    return h('span', { className: 'dshex_anchor', title: t('title') }, t('pill', { count: 1 }));
  }
  ExampleEntry.displayName = 'ExampleEntry';
  return ExampleEntry;
}

function slotOccupied(ctx, name, id) {
  try {
    const entries = typeof ctx.slots.entries === 'function' ? ctx.slots.entries(name) : [];
    return Array.isArray(entries) && entries.some(entry => entry?.options?.id === id);
  } catch {
    return false;
  }
}

export const name = 'example';
export const inject = ['slots', 'locale'];

export function apply(ctx) {
  registerLocale(ctx);

  const fallbackTranslate = createTranslator(ctx);
  const Entry = createEntry(fallbackTranslate);

  ctx.slots.inject('conversation.composer.dock', () => {
    if (slotOccupied(ctx, 'conversation.composer.dock', 'example')) {
      console.warn(`${PLUGIN_ID}: conversation.composer.dock already has an "example" entry; skipping duplicate registration`);
      return;
    }
    return ctx.slots.register({
      name: 'conversation.composer.dock',
      id: 'example',
      order: 10,
      locale: NS,
    }, Entry);
  });
}
