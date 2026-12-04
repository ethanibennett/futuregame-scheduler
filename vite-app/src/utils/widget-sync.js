/**
 * Home-screen widgets (bankroll catalogue 32, 2026-12-04): the iPhone's Bankroll widget
 * (ios/App/FuturegameWidgets/BankrollWidget.swift) asks futurega.me itself (GET /api/widget, lib/widget.js) as the
 * account. This hands it what it needs through the native Widgets plugin (AppDelegate.swift's WidgetsPlugin, a Keychain
 * item the widget shares): the token, the API, Hide money (the device's own setting, utils/hide-money.js) and the
 * theme's colours; each hand-over has every widget read again. App.jsx calls it at sign-in and on a theme change, and
 * it runs again whenever the app goes to the background, which is when the home screen shows again, so a result
 * logged, a session started or Hide money turned on is there by then. A guest or a signed-out device clears it.
 */
import { moneyHidden } from './hide-money.js';
import { themePalette } from './live-activity.js';

// What utils/api.js's API_URL is in the app (the plugin exists only there), as live-activity.js has it.
const NATIVE_API = 'https://futurega.me/api';

let lastSent = null;

function plugin(win) {
  try {
    const C = win && win.Capacitor;
    if (!C || !C.isNativePlatform || !C.isNativePlatform() || !C.registerPlugin) return null;
    if (C.isPluginAvailable && !C.isPluginAvailable('Widgets')) return null;
    return C.registerPlugin('Widgets');
  } catch { return null; }
}

/** Pure: what the widget is handed, or null to clear it (no account: signed out or a guest). */
export function widgetPayload(token, { guest = false, hideMoney = false, palette = {} } = {}) {
  if (!token || guest) return null;
  return { token, api: NATIVE_API, hideMoney: !!hideMoney, palette: palette || {} };
}

/**
 * Hands the widget the account (or clears it). opts.force: send even when nothing changed (going to the background:
 * the figures may have, and the call is what has the widget read again).
 */
export async function syncWidgets(token, { guest = false, force = false, win = typeof window !== 'undefined' ? window : null } = {}) {
  const p = plugin(win);
  if (!p) return;
  const payload = widgetPayload(token, { guest, hideMoney: moneyHidden(), palette: themePalette() });
  const key = payload ? JSON.stringify(payload) : 'none';
  if (!force && key === lastSent) return;
  lastSent = key;
  try {
    if (payload) await p.sync(payload);
    else await p.clear();
  } catch { /* an older app without the plugin */ }
}

/** Sends again each time the app goes to the background. getAccount: () => ({ token, guest }). -> uninstall. */
export function installWidgetSync(getAccount) {
  if (typeof document === 'undefined') return () => {};
  const onHide = () => {
    if (document.visibilityState !== 'hidden') return;
    const a = getAccount() || {};
    syncWidgets(a.token, { guest: a.guest, force: true });
  };
  document.addEventListener('visibilitychange', onHide);
  return () => document.removeEventListener('visibilitychange', onHide);
}
