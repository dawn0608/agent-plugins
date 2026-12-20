/**
 * Minimal native-styled notification toggle mounted inside
 * `settings.general.group.notifications.item`.
 *
 * Reuses shared `host-switch` (`Switch`) and mirrors the exact row spacing,
 * typography, and `--dsw-alias-*` tokens of DeepSeek Harness General Settings
 * (`DeveloperToolsRow`). Trigger categories, always-notify behavior, and
 * notification sound are fixed rather than exposed in UI.
 */
import * as React from 'react';
import { Switch } from '../../../../src/client/host-switch.js';

const h = React.createElement;

export function createSettingsComponent(ctx, { prefsStore, controller, translate }) {
  const subscribeLocale = listener => (
    typeof ctx?.locale?.subscribe === 'function' ? ctx.locale.subscribe(listener) : () => {}
  );
  const localeVersion = () => {
    try {
      const snapshot = ctx?.locale?.getSnapshot?.();
      return snapshot?.revision ?? snapshot?.active ?? '';
    } catch {
      return '';
    }
  };

  function NotificationSettings(props) {
    React.useSyncExternalStore(subscribeLocale, localeVersion, localeVersion);
    const t = typeof props?.t === 'function' ? props.t : translate;
    const prefs = React.useSyncExternalStore(
      prefsStore.subscribe,
      prefsStore.getSnapshot,
      prefsStore.getSnapshot,
    );

    const onToggle = React.useCallback(value => {
      prefsStore.update({ enabled: value });
      if (value) void controller?.ensurePermission?.();
    }, []);

    return h('div', { className: 'dshntf_row' },
      h('div', { className: 'dshntf_copy' },
        h('div', { className: 'dshntf_title' }, t('enableLabel')),
        h('div', { className: 'dshntf_description' }, t('enableDesc'))),
      h('div', { className: 'dshntf_control' },
        h(Switch, {
          checked: prefs.enabled,
          label: t('enableLabel'),
          onChange: onToggle,
        })));
  }

  NotificationSettings.displayName = 'DesktopNotifySettings';
  return NotificationSettings;
}
