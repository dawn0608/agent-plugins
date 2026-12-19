/**
 * Lightweight startup Client entry for @dawn0608/dsh-skill-manager.
 *
 * Contributes the sidebar icon and main panel route, and defers loading the
 * full Skills page (Markdown, KaTeX, Shiki, and page styles) to the native
 * package-local lazy chunk `./client.page.js` via `require.async`.
 */
import './emblem.css';
import { createElement as h, useEffect, useState } from 'react';
import { SkillEmblem } from './emblem.js';
import { createTranslator, DICTS, NS } from './i18n.js';

const PLUGIN_ID = '@dawn0608/dsh-skill-manager';
const PAGE_CHUNK = './client.page.js';

export const name = 'skill-manager';
export const inject = ['slots', 'locale'];

function slotOccupied(ctx, slotName, predicate) {
  try {
    const entries = typeof ctx.slots.entries === 'function' ? ctx.slots.entries(slotName) : [];
    return Array.isArray(entries) && entries.some(entry => predicate(entry?.options));
  } catch {
    return false;
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, DICTS), 'skill-manager: dictionaries');

  const translate = createTranslator(ctx.locale);
  let loadedPage = null;
  let pendingLoad = null;

  function loadPage() {
    if (loadedPage) return Promise.resolve(loadedPage);
    if (!pendingLoad) {
      pendingLoad = Promise.resolve()
        .then(() => {
          if (typeof require?.async !== 'function') {
            throw new Error('Client chunk loader (require.async) is unavailable');
          }
          return require.async(PAGE_CHUNK);
        })
        .then(mod => {
          if (typeof mod?.createLoadedPage !== 'function') {
            throw new Error('Invalid skill-manager page chunk');
          }
          loadedPage = mod.createLoadedPage(ctx.locale);
          return loadedPage;
        })
        .catch(error => {
          pendingLoad = null;
          throw error;
        });
    }
    return pendingLoad;
  }

  function LazySkillsPage(props) {
    const t = typeof props?.t === 'function' ? props.t : translate;
    const [Page, setPage] = useState(() => loadedPage);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
      if (Page) return;
      let active = true;
      setFailed(false);
      loadPage().then(
        component => { if (active) setPage(() => component); },
        () => { if (active) setFailed(true); },
      );
      return () => { active = false; };
    }, [Page, attempt]);

    if (Page) return h(Page, props);
    if (failed) {
      return h('div', {
        role: 'alert',
        style: { padding: '24px', color: 'var(--dsw-alias-label-secondary)', fontSize: '13px' },
      }, [
        h('p', { key: 'msg', style: { margin: '0 0 8px' } }, t('unavailable')),
        h('button', {
          key: 'retry',
          type: 'button',
          onClick: () => setAttempt(value => value + 1),
        }, t('retry')),
      ]);
    }
    return h('div', {
      role: 'status',
      style: { padding: '24px', color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px' },
    }, t('loading'));
  }
  LazySkillsPage.displayName = 'SkillsPage';

  ctx.slots.inject('sidebar.panellist', () => {
    if (slotOccupied(ctx, 'sidebar.panellist', options => options?.id === 'skill-manager')) {
      console.warn(`${PLUGIN_ID}: sidebar.panellist already has a "skill-manager" entry; skipping duplicate registration`);
      return;
    }
    return ctx.slots.register({
      name: 'sidebar.panellist', id: 'skill-manager', order: 5, label: () => translate('title'), locale: NS,
    }, SkillEmblem);
  });

  ctx.slots.inject('main', () => {
    if (slotOccupied(ctx, 'main', options => options?.key === 'skill-manager')) {
      console.warn(`${PLUGIN_ID}: main already has a "skill-manager" entry; skipping duplicate registration`);
      return;
    }
    return ctx.slots.register({
      name: 'main', key: 'skill-manager', locale: NS,
    }, LazySkillsPage);
  });
}
