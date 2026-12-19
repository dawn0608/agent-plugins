/**
 * Native-styled notification settings rows mounted inside
 * `settings.general.group.notifications.item`.
 *
 * Uses pure HTML elements + host `--dsw-*` CSS tokens without importing
 * any private `@deepseek-ai/dsh-client*` module.
 */
import * as React from 'react';

const h = React.createElement;

function ToggleSwitch({ checked, disabled, label, onChange }) {
  return h('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': Boolean(checked),
    'aria-label': label,
    disabled: Boolean(disabled),
    className: `dshntf_switch${checked ? ' is-checked' : ''}`,
    onClick: () => {
      if (!disabled) onChange(!checked);
    },
  }, h('span', { className: 'dshntf_thumb', 'aria-hidden': true }));
}

function SettingRow({ title, description, checked, disabled, onChange, children }) {
  return h('div', { className: `dshntf_row${disabled ? ' is-disabled' : ''}` },
    h('div', { className: 'dshntf_copy' },
      h('div', { className: 'dshntf_title' }, title),
      description ? h('div', { className: 'dshntf_desc' }, description) : null,
      children),
    h('div', { className: 'dshntf_control' },
      h(ToggleSwitch, { checked, disabled, label: title, onChange })));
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

  function NotificationSettings() {
    React.useSyncExternalStore(subscribeLocale, localeVersion, localeVersion);
    const prefs = React.useSyncExternalStore(
      prefsStore.subscribe,
      prefsStore.getSnapshot,
      prefsStore.getSnapshot,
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
          setFeedback({ tone: 'ok', text: translate('testSent') });
        } else if (result.reason === 'denied') {
          setFeedback({ tone: 'warn', text: translate('testDenied') });
        } else if (result.reason === 'unsupported') {
          setFeedback({ tone: 'warn', text: translate('testUnsupported') });
        } else {
          setFeedback({ tone: 'warn', text: translate('testError') });
        }
      } finally {
        setBusy(false);
      }
    }, []);

    const permLabel = permission === 'granted'
      ? translate('permGranted')
      : permission === 'denied'
        ? translate('permDenied')
        : permission === 'unsupported'
          ? translate('permUnsupported')
          : translate('permDefault');

    const subDisabled = !prefs.enabled;

    return h('div', { className: 'dshntf_group' },
      h('div', { className: 'dshntf_row dshntf_header' },
        h('div', { className: 'dshntf_copy' },
          h('div', { className: 'dshntf_titleRow' },
            h('span', { className: 'dshntf_title' }, translate('enableLabel')),
            h('span', { className: `dshntf_badge is-${permission}` }, permLabel)),
          h('div', { className: 'dshntf_desc' }, translate('sectionDesc')),
          feedback
            ? h('div', {
              className: `dshntf_feedback is-${feedback.tone}`,
              role: feedback.tone === 'warn' ? 'alert' : 'status',
            }, feedback.text)
            : null),
        h('div', { className: 'dshntf_actions' },
          h('button', {
            type: 'button',
            className: 'dshntf_button',
            disabled: busy || permission === 'unsupported',
            onClick: onTest,
          }, translate('testButton')),
          h(ToggleSwitch, {
            checked: prefs.enabled,
            disabled: false,
            label: translate('enableLabel'),
            onChange: value => prefsStore.update({ enabled: value }),
          }))),
      h(SettingRow, {
        title: translate('backgroundLabel'),
        description: translate('backgroundDesc'),
        checked: prefs.onlyWhenBackground,
        disabled: subDisabled,
        onChange: value => prefsStore.update({ onlyWhenBackground: value }),
      }),
      h(SettingRow, {
        title: translate('soundLabel'),
        description: translate('soundDesc'),
        checked: prefs.sound,
        disabled: subDisabled,
        onChange: value => prefsStore.update({ sound: value }),
      }),
      h(SettingRow, {
        title: translate('onCompletedLabel'),
        description: translate('onCompletedDesc'),
        checked: prefs.onCompleted,
        disabled: subDisabled,
        onChange: value => prefsStore.update({ onCompleted: value }),
      }),
      h(SettingRow, {
        title: translate('onInteractionLabel'),
        description: translate('onInteractionDesc'),
        checked: prefs.onInteraction,
        disabled: subDisabled,
        onChange: value => prefsStore.update({ onInteraction: value }),
      }),
      h(SettingRow, {
        title: translate('onErrorLabel'),
        description: translate('onErrorDesc'),
        checked: prefs.onError,
        disabled: subDisabled,
        onChange: value => prefsStore.update({ onError: value }),
      }));
  }

  NotificationSettings.displayName = 'DesktopNotifySettings';
  return NotificationSettings;
}
