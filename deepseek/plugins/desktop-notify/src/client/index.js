/**
 * Client half of @dawn0608/dsh-desktop-notify.
 *
 * Mounts the event-driven notification controller and contributes minimal
 * native-styled controls to `settings.general.group.notifications.item`.
 * Styles are imported directly and emitted via `meta().stylesheets` for host
 * `DocumentStyles` management.
 */
import '../../../../src/client/host-controls.css';
import '../../../../src/client/host-switch.css';
import './style.css';
import { createTranslator, NS, registerLocale } from './i18n.js';
import { createPrefsStore } from './prefs.js';
import { createNotifyController } from './notifier.js';
import { createSettingsComponent } from './settings.js';

const PLUGIN_ID = '@dawn0608/dsh-desktop-notify';
const SETTINGS_SLOT = 'settings.general.group.notifications.item';
const SETTINGS_ENTRY_ID = 'desktop-notify';

function slotOccupied(ctx, slotName, id) {
  try {
    const entries = typeof ctx.slots?.entries === 'function' ? ctx.slots.entries(slotName) : [];
    return Array.isArray(entries) && entries.some(entry => entry?.options?.id === id);
  } catch {
    return false;
  }
}

export const name = 'desktop-notify';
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

  const NotificationSettings = createSettingsComponent(ctx, { prefsStore, controller, translate });

  ctx.slots.inject(SETTINGS_SLOT, () => {
    if (slotOccupied(ctx, SETTINGS_SLOT, SETTINGS_ENTRY_ID)) {
      console.warn(`${PLUGIN_ID}: ${SETTINGS_SLOT} already has a "${SETTINGS_ENTRY_ID}" entry; skipping duplicate registration`);
      return;
    }
    return ctx.slots.register({
      name: SETTINGS_SLOT,
      id: SETTINGS_ENTRY_ID,
      order: 10,
      locale: NS,
    }, NotificationSettings);
  });
}
