/**
 * Client half of @dawn0608/dsh-desktop-notify.
 *
 * Mounts the event-driven notification controller and contributes minimal
 * native-styled controls to `settings.general.group.notifications.item`.
 */
import controlsCss from '../../../../src/client/host-controls.css';
import switchCss from '../../../../src/client/host-switch.css';
import { createTranslator, registerLocale } from './i18n.js';
import { createPrefsStore } from './prefs.js';
import { createNotifyController } from './notifier.js';
import { createSettingsComponent } from './settings.js';
import css from './style.css';

const PLUGIN_ID = '@dawn0608/dsh-desktop-notify';
const SETTINGS_SLOT = 'settings.general.group.notifications.item';
const SETTINGS_ENTRY_ID = 'desktop-notify';

function slotOccupied(ctx, name, id) {
  try {
    const entries = typeof ctx.slots?.entries === 'function' ? ctx.slots.entries(name) : [];
    return Array.isArray(entries) && entries.some(entry => entry?.options?.id === id);
  } catch {
    return false;
  }
}

export const inject = ['slots', 'locale'];

export function apply(ctx) {
  registerLocale(ctx);

  const translate = createTranslator(ctx);
  const prefsStore = createPrefsStore();
  const controller = createNotifyController({ ctx, prefsStore, translate });

  ctx.effect(() => {
    controller.start();
    return () => {
      controller.stop();
    };
  }, 'desktop-notify: notification listener');

  let styleEl;
  const ensureStyles = () => {
    if (styleEl || typeof document === 'undefined' || !document.head) return;
    styleEl = document.createElement('style');
    styleEl.dataset.plugin = PLUGIN_ID;
    styleEl.textContent = `${controlsCss}\n${switchCss}\n${css}`;
    document.head.appendChild(styleEl);
  };

  ctx.effect(() => () => {
    styleEl?.remove();
    styleEl = undefined;
  }, 'desktop-notify: styles');

  const BaseSettings = createSettingsComponent(ctx, { prefsStore, controller, translate });
  function NotificationSettingsEntry(props) {
    ensureStyles();
    return BaseSettings(props);
  }
  NotificationSettingsEntry.displayName = 'DesktopNotifySettings';

  ctx.slots.inject(SETTINGS_SLOT, () => {
    if (slotOccupied(ctx, SETTINGS_SLOT, SETTINGS_ENTRY_ID)) {
      console.warn(`${PLUGIN_ID}: ${SETTINGS_SLOT} already has a "${SETTINGS_ENTRY_ID}" entry; skipping duplicate registration`);
      return;
    }
    return ctx.slots.register({
      name: SETTINGS_SLOT,
      id: SETTINGS_ENTRY_ID,
      order: 10,
      registrant: PLUGIN_ID,
    }, NotificationSettingsEntry);
  });
}
