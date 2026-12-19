/** Minimal adaptation of DeepSeek Harness ui-primitives Switch (MIT).
 * Native markup, accessibility and tokens are retained; no private loader import.
 * See THIRD_PARTY_NOTICES.md.
 */
import { createElement as h, forwardRef } from 'react';

const classes = (...values) => values.filter(Boolean).join(' ');

export const Switch = forwardRef(function Switch({
  checked = false, onChange, label, disabled = false, title, className, autoFocus, describedBy,
}, ref) {
  return h('button', {
    ref,
    type: 'button',
    role: 'switch',
    'aria-checked': Boolean(checked),
    'aria-label': label,
    'aria-describedby': describedBy,
    title,
    disabled: Boolean(disabled),
    autoFocus,
    className: classes('dshui_switch_switch', className),
    onClick: () => {
      if (!disabled && typeof onChange === 'function') onChange(!checked);
    },
  }, h('span', { className: 'dshui_switch_thumb', 'aria-hidden': true }));
});
