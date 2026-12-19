import { createElement as h } from 'react';
import skillEmblem from '../../icon.svg';

export function SkillEmblem({ size = 16, branded = false } = {}) {
  if (branded) return h('img', { src: skillEmblem, width: size, height: size, alt: '' });
  return h('span', {
    className: 'dshskill_emblem',
    'aria-hidden': true,
    style: { width: size, height: size, maskImage: `url(${JSON.stringify(skillEmblem)})` },
  });
}
