/** Client half: compose the UI and register it on a slot. */
import * as React from 'react';
import { createTranslator, registerLocale } from './i18n.js';
import css from './style.css';

const h = React.createElement;
const PLUGIN_ID = '@dawn0608/dsh-example';

function createEntry(ctx, translate) {
  const subscribeLocale = listener => (typeof ctx.locale?.subscribe === 'function' ? ctx.locale.subscribe(listener) : () => {});
  const localeVersion = () => {
    try {
      const snapshot = ctx.locale?.getSnapshot?.();
      return snapshot?.revision ?? snapshot?.active ?? '';
    } catch {
      return '';
    }
  };

  function ExampleEntry() {
    React.useSyncExternalStore(subscribeLocale, localeVersion, localeVersion);
    return h('span', { className: 'dshex_anchor', title: translate('title') }, translate('pill', { count: 1 }));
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

export const inject = ['slots', 'locale'];

export function apply(ctx) {
  registerLocale(ctx);

  ctx.effect(() => {
    const tag = document.createElement('style');
    tag.dataset.plugin = PLUGIN_ID;
    tag.textContent = css;
    document.head.appendChild(tag);
    return () => {
      tag.remove();
    };
  }, 'example: styles');

  const translate = createTranslator(ctx);
  const Entry = createEntry(ctx, translate);

  ctx.slots.inject('conversation.composer.dock', () => {
    if (slotOccupied(ctx, 'conversation.composer.dock', 'example')) {
      console.warn(`${PLUGIN_ID}: conversation.composer.dock already has an "example" entry; skipping duplicate registration`);
      return;
    }
    return ctx.slots.register({
      name: 'conversation.composer.dock',
      id: 'example',
      order: 10,
      registrant: PLUGIN_ID,
    }, Entry);
  });
}
