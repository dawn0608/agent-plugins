import { createElement as h, useEffect } from 'react';
import {
  IconChevronDownOutlineRegular, IconSearchOutlineRegular,
  Input, Tag,
} from '../../../../src/client/host-controls.js';
import { DetailDocument, detailDocumentState, useDetailDocumentLabels } from '../../../../src/client/host-document.js';
import controlsCss from '../../../../src/client/host-controls.css';
import documentCss from '../../../../src/client/host-document.css';
import katexCss from 'katex/dist/katex.min.css';
import skillEmblem from '../../icon.svg';
import { createTranslator, DICTS, NS } from './i18n.js';
import { createPage } from './page.js';
import css from './style.css';

const PLUGIN_ID = '@dawn0608/dsh-skill-manager';
const EMBLEM_CSS = '.dshskill_emblem{display:inline-block;flex-shrink:0;background-color:currentColor;mask-position:center;mask-repeat:no-repeat;mask-size:150%}';

export const inject = ['slots', 'locale'];

function SkillEmblem({ size = 16, branded = false } = {}) {
  if (branded) return h('img', { src: skillEmblem, width: size, height: size, alt: '' });
  return h('span', {
    className: 'dshskill_emblem',
    'aria-hidden': true,
    style: { width: size, height: size, maskImage: `url(${JSON.stringify(skillEmblem)})` },
  });
}

function SkillDocument({ preview, translate: t, onRetry }) {
  const labels = useDetailDocumentLabels({
    title: t('preview'), loading: t('loadingPreview'), retry: t('retry'),
    copy: t('copy'), copied: t('copied'), codeBlock: t('codeBlock'),
    wrap: t('wrap'), unwrap: t('unwrap'), footnotes: t('footnotes'),
  });
  const state = preview === null ? undefined : preview.error
    ? { status: 'error', message: t(preview.error) }
    : { status: 'ready', markdown: preview.body };
  return h(DetailDocument, { state: detailDocumentState(state), labels, onRetry });
}

function slotOccupied(ctx, name, predicate) {
  try {
    const entries = typeof ctx.slots.entries === 'function' ? ctx.slots.entries(name) : [];
    return Array.isArray(entries) && entries.some(entry => predicate(entry?.options));
  } catch {
    return false;
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, DICTS), 'skill-manager: dictionaries');

  let pageStyle;
  let disposed = false;
  function ensurePageStyles() {
    if (disposed || pageStyle) return;
    pageStyle = document.createElement('style');
    pageStyle.dataset.plugin = PLUGIN_ID;
    pageStyle.dataset.pluginCss = `${PLUGIN_ID}/page.css`;
    pageStyle.textContent = `${controlsCss}\n${documentCss}\n${katexCss}\n${css}`;
    document.head.appendChild(pageStyle);
  }

  ctx.effect(() => {
    disposed = false;
    const style = document.createElement('style');
    style.dataset.plugin = PLUGIN_ID;
    style.dataset.pluginCss = `${PLUGIN_ID}/emblem.css`;
    style.textContent = EMBLEM_CSS;
    document.head.appendChild(style);
    return () => {
      disposed = true;
      style.remove();
      pageStyle?.remove();
      pageStyle = undefined;
    };
  }, 'skill-manager: styles');

  const translate = createTranslator(ctx.locale);
  const SkillsPage = createPage(ctx.locale, {
    BackIcon: IconChevronDownOutlineRegular, Input, SearchIcon: IconSearchOutlineRegular,
    SkillDocument, SkillEmblem, Tag,
  });

  function LazySkillsPage(props) {
    useEffect(() => {
      ensurePageStyles();
    }, []);
    return h(SkillsPage, props);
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
