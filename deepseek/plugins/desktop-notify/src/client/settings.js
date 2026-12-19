/**
 * Minimal native-styled notification settings mounted inside
 * `settings.general.group.notifications.item`.
 *
 * Reuses shared `host-controls` (`Button`, `Switch`, `Tag`) and mirrors the
 * exact row spacing, typography, and `--dsw-alias-*` tokens of DeepSeek Harness
 * General Settings (`DeveloperToolsRow`). Trigger categories are fixed on Host.
 */
import * as React from 'react';
import { Button, Tag } from '../../../../src/client/host-controls.js';
import { Switch } from '../../../../src/client/host-switch.js';

const h = React.createElement;

function SettingRow({ title, description, checked, disabled, onChange, meta, extra, feedback }) {
  return h('div', { className: `dshntf_row${disabled ? ' is-disabled' : ''}` },
    h('div', { className: 'dshntf_copy' },
      h('div', { className: 'dshntf_titleRow' },
        h('span', { className: 'dshntf_title' }, title),
        meta),
      description ? h('div', { className: 'dshntf_description' }, description) : null,
      feedback
        ? h('div', {
          className: `dshntf_feedback${feedback.tone === 'warn' ? ' is-error' : ''}`,
          role: feedback.tone === 'warn' ? 'alert' : 'status',
        }, feedback.text)
        : null),
    h('div', { className: 'dshntf_actions' },
      extra,
      h(Switch, { checked, disabled, label: title, onChange })));
}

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
    const soundInfo = React.useSyncExternalStore(
      controller.subscribeState,
      controller.soundState,
      controller.soundState,
    );
    const [permission, setPermission] = React.useState(() => controller.permissionState());
    const [busy, setBusy] = React.useState(false);
    const [feedback, setFeedback] = React.useState(null);

    const onTest = React.useCallback(async () => {
      setBusy(true);
      setFeedback(null);
      try {
        const result = await controller.sendTest();
        setPermission(controller.permissionState());
        if (result.ok) {
          setFeedback({ tone: 'ok', text: t('testSent') });
        } else if (result.reason === 'denied') {
          setFeedback({ tone: 'warn', text: t('testDenied') });
        } else if (result.reason === 'unsupported') {
          setFeedback({ tone: 'warn', text: t('testUnsupported') });
        } else {
          setFeedback({ tone: 'warn', text: t('testError') });
        }
      } finally {
        setBusy(false);
      }
    }, [t]);

    const permLabel = permission === 'granted'
      ? t('permGranted')
      : permission === 'denied'
        ? t('permDenied')
        : permission === 'unsupported'
          ? t('permUnsupported')
          : t('permDefault');
    const permTone = permission === 'granted'
      ? 'success'
      : (permission === 'denied' || permission === 'unsupported')
        ? 'warning'
        : 'neutral';

    const subDisabled = !prefs.enabled;

    return h('div', { className: 'dshntf_list' },
      h(SettingRow, {
        title: t('enableLabel'),
        description: t('enableDesc'),
        checked: prefs.enabled,
        disabled: false,
        onChange: value => prefsStore.update({ enabled: value }),
        meta: h(Tag, { tone: permTone }, permLabel),
        feedback,
        extra: h(Button, {
          disabled: busy || permission === 'unsupported',
          onClick: onTest,
        }, t('testButton')),
      }),
      h(SettingRow, {
        title: t('backgroundLabel'),
        description: t('backgroundDesc'),
        checked: prefs.onlyWhenBackground,
        disabled: subDisabled,
        onChange: value => prefsStore.update({ onlyWhenBackground: value }),
      }),
      h(SettingRow, {
        title: t('soundLabel'),
        description: soundInfo.available ? t('soundDescShared') : t('soundDescDefault'),
        checked: prefs.sound,
        disabled: subDisabled,
        onChange: value => prefsStore.update({ sound: value }),
      }));
  }

  NotificationSettings.displayName = 'DesktopNotifySettings';
  return NotificationSettings;
}
