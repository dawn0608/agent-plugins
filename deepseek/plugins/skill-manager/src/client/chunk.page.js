/**
 * Lazy-loaded page chunk (`lib/client.page.js`) for @dawn0608/dsh-skill-manager.
 *
 * Isolates Markdown, KaTeX, Shiki syntax highlighting, and page stylesheets
 * away from the startup entry so opening DeepSeek Harness pays zero cost until
 * the user visits the Skills panel.
 */
import '../../../../src/client/host-controls.css';
import '../../../../src/client/host-document.css';
import 'katex/dist/katex.min.css';
import './style.css';
import { createElement as h } from 'react';
import {
  IconChevronDownOutlineRegular, IconSearchOutlineRegular,
  Input, Tag,
} from '../../../../src/client/host-controls.js';
import { DetailDocument, detailDocumentState, useDetailDocumentLabels } from '../../../../src/client/host-document.js';
import { SkillEmblem } from './emblem.js';
import { createPage } from './page.js';

function SkillDocument({ preview, translate: t, onRetry, documentPortal }) {
  const labels = useDetailDocumentLabels({
    title: t('preview'), loading: t('loadingPreview'), retry: t('retry'),
    copy: t('copy'), copied: t('copied'), codeBlock: t('codeBlock'),
    wrap: t('wrap'), unwrap: t('unwrap'), footnotes: t('footnotes'),
  });
  const state = preview === null ? undefined : preview.error
    ? { status: 'error', message: t(preview.error) }
    : { status: 'ready', markdown: preview.body };
  return h(DetailDocument, { state: detailDocumentState(state), labels, onRetry, documentPortal });
}

export function createLoadedPage(locale) {
  return createPage(locale, {
    BackIcon: IconChevronDownOutlineRegular,
    Input,
    SearchIcon: IconSearchOutlineRegular,
    SkillDocument,
    SkillEmblem,
    Tag,
  });
}
