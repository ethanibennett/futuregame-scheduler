// Install attribution in the iPhone app (launch plan §12, handoff #279): what brought an install and how far it got,
// with no Meta SDK and no tracking prompt. Both go through the app's Attribution plugin (AppDelegate.swift) and do
// nothing on the web, in the Mac app, or in a build without the plugin.
//
//  - Apple Ads: once signed in, AdServices' attribution token goes to POST /api/growth/apple-ads, where the server
//    asks Apple which campaign, if any, brought the install and records it once. A token lasts 24 hours, so it is
//    sent once per device and only within a day of the app's first open.
//  - SKAdNetwork: the install's conversion value in its first 48 hours, raised at each milestone (the plan's schema):
//    fine bits +1 an account, +2 setup done, +4 a first saved event, +8 three saved, +16 a friend asked or a schedule
//    shared, +32 a result logged; coarse low (an account or less), medium (a first save), high (three saves or a
//    share). A value is only ever raised, and sent only when it changes.
import { Capacitor, registerPlugin } from '@capacitor/core';

const KEY = 'installAttribution';
export const WINDOW_MS = 48 * 3600e3;
export const TOKEN_MS = 24 * 3600e3;
export const MILESTONE_BITS = { account: 1, setup: 2, firstSave: 4, threeSaves: 8, social: 16, result: 32 };

/** The coarse value for a set of milestone bits. */
export function coarseFor(bits) {
  if (bits & (MILESTONE_BITS.threeSaves | MILESTONE_BITS.social)) return 'high';
  if (bits & MILESTONE_BITS.firstSave) return 'medium';
  return 'low';
}

/**
 * Pure: the state after a moment ('open' | 'account' | 'setup' | 'save' | 'social' | 'result') and the conversion to
 * send now ({ fine, coarse }), or null. The first 'open' starts the window and registers the install (fine 0).
 */
export function nextAttribution(state, kind, now = Date.now()) {
  const s = { firstAt: now, bits: 0, saves: 0, registered: false, ...(state || {}) };
  if (now - s.firstAt > WINDOW_MS) return { state: s, send: null };
  let { bits, saves } = s;
  if (kind === 'save') {
    saves += 1;
    bits |= MILESTONE_BITS.firstSave;
    if (saves >= 3) bits |= MILESTONE_BITS.threeSaves;
  } else if (MILESTONE_BITS[kind]) {
    bits |= MILESTONE_BITS[kind];
  } else if (kind !== 'open') {
    return { state: s, send: null };
  }
  const next = { ...s, bits, saves, registered: true };
  const send = bits !== s.bits || !s.registered ? { fine: bits, coarse: coarseFor(bits) } : null;
  return { state: next, send };
}

let plugin = null;
function native() {
  try {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'ios') return null;
    if (!Capacitor.isPluginAvailable('Attribution')) return null;
    plugin = plugin || registerPlugin('Attribution');
    return plugin;
  } catch { return null; }
}
function read() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
}
function write(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

/** Record a moment; raises the install's conversion value when it changes. Never throws. */
export function noteInstallMoment(kind) {
  try {
    const p = native();
    if (!p) return;
    const r = nextAttribution(read(), kind);
    write(r.state);
    if (r.send) p.conversion(r.send).catch(() => {});
  } catch { /* attribution must never break what the player did */ }
}

/** Send AdServices' token for a signed-in account, once per device, within the token's day. Never throws. */
export async function sendAppleAdsToken(authToken, apiUrl) {
  try {
    const p = native();
    if (!p || !authToken) return;
    const s = read() || {};
    if (s.adsSent || (s.firstAt && Date.now() - s.firstAt > TOKEN_MS)) return;
    const { token } = await p.token();
    if (!token) return;
    const res = await fetch(`${apiUrl}/growth/apple-ads`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    // A 400 is a token Apple's server refused: asking again with the same device's token would not change that.
    if (res.ok || res.status === 400) write({ ...(read() || {}), adsSent: true });
  } catch { /* the next sign-in or launch tries again */ }
}
