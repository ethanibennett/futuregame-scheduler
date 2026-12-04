/**
 * The event being played on the lock screen (Features 10, 2026-11-11): the native LiveActivity plugin
 * (ios/App/App/AppDelegate.swift), started when a run starts, updated when the level, blinds or stack move,
 * ended at a bust, a bag or Finish. The level's end goes as a time, so the lock screen counts it down itself.
 * Nothing happens off the iPhone app, or where the player has turned Live Activities off (the request then fails).
 *
 * The activity is drawn in the app's design scheme (owner, 2026-11-15; ios/App/FuturegameWidgets): the start
 * sends the venue band's colour and name, as Home's playing card shows them, and the chosen theme's colours,
 * each resolved to #rrggbb here, since the widget cannot read CSS.
 *
 * A running cash session is on it too (owner, 2026-11-18: "Live activity should reflect cash games too"), as Home's
 * cash card draws it, and before a tournament run, since that card leads Home's carousel: the room on the band, the
 * game and stakes as the name with when it started under it, then the session's clock (counting up on the lock
 * screen by itself, from the start), what is in play, and the last stack against what went in. Figures go as the
 * card's own text (the session's currency), since the widget has no money formatting of its own.
 *
 * Its buttons (owner, 2026-11-29: "catching up on the things we're only partly doing like the Dynamic Island"; iOS 17):
 * a cash session's Pause or Resume, a rebuy of its first buy-in and Stack, a run's Stack and Re-enter. The native side
 * runs each against futurega.me's API with the account's token, handed over here at the start (setAuth: the Keychain,
 * never the activity's data) and cleared at sign-out (clearLiveActivityAuth). A paused session's clock stands still:
 * `paused` and `elapsed` (seconds played); running, `startedAt` is its start moved on by its pauses, so the lock
 * screen's timer counts the time played. Stack opens the app at the stack entry (futurega.me://dashboard?act=stack,
 * App.jsx).
 */
import { cashCard } from './home-upnext.js';
import { fmtMoney } from './home.js';
import { liveElapsed } from './cash-sessions.js';
// The API the native side calls: what utils/api.js's API_URL is in the app (the plugin exists only there). Not imported:
// api.js reads window as it loads, and this module's helpers are tested in Node.
const NATIVE_API = 'https://futurega.me/api';

let lastKey = null;
// Whether an activity is up: null until this launch has started or ended one, since an activity outlives the web view
// (a relaunch, iOS reclaiming the app in the background), and a session ended after that must still end it (2026-12-04).
let running = null;
// One call at a time, in the order asked: an end asked while a start was still on its way read `running` before the
// start set it, and left the new activity up.
let queue = Promise.resolve();

function plugin() {
  try {
    const C = window.Capacitor;
    if (!C || !C.isNativePlatform || !C.isNativePlatform() || !C.registerPlugin) return null;
    if (C.isPluginAvailable && !C.isPluginAvailable('LiveActivity')) return null;
    return C.registerPlugin('LiveActivity');
  } catch { return null; }
}

/** Any CSS colour (a hex, rgb(), or var(--token, fallback)) as #rrggbb, by the browser's own resolution. */
export function cssColorHex(css) {
  if (!css || typeof document === 'undefined' || !document.body) return undefined;
  try {
    const el = document.createElement('span');
    el.style.display = 'none';
    el.style.color = css;
    if (!el.style.color) return undefined;   // not a colour: the browser kept nothing, and it would inherit the text's
    document.body.appendChild(el);
    const c = getComputedStyle(el).color;
    el.remove();
    const m = String(c).match(/[\d.]+/g);
    if (!m || m.length < 3) return undefined;
    return '#' + m.slice(0, 3).map(v => Math.max(0, Math.min(255, Math.round(+v))).toString(16).padStart(2, '0')).join('');
  } catch { return undefined; }
}

/** The chosen theme's colours the widgets draw with: the card, its stat boxes, the text and the muted text, and for the
 * Bankroll widget (utils/widget-sync.js) the brand, green and red. A native side ignores a name it does not know. */
export function themePalette() {
  const out = {};
  for (const [key, token] of [['surface', '--surface'], ['panel', '--surface2'], ['text', '--text'], ['muted', '--text-muted'],
    ['brand', '--brand'], ['pos', '--pos'], ['neg', '--neg']]) {
    const hex = cssColorHex(`var(${token})`);
    if (hex) out[key] = hex;
  }
  return out;
}

/**
 * The running cash session as a `play` for syncLiveActivity, or null. session/stacks: the live session store's
 * (hooks/useLiveCashSession). opts.skew: the server's clock less this device's (ms), so the lock screen's clock
 * counts from the start on this device's clock. opts.cur: the session currency's CURRENCY_CONFIG entry.
 * opts.strip: the room's band colour.
 */
export function cashPlay(session, stacks, opts = {}) {
  const c = cashCard(session, stacks);
  const start = c ? Date.parse(session.started_at) : NaN;
  if (!c || !Number.isFinite(start)) return null;
  const cur = opts.cur || null;
  const money = (v) => fmtMoney(v, cur);
  const since = new Date(start).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const skew = Number(opts.skew) || 0;
  const paused = !!session.paused_at;
  const pausedMs = (Number(session.paused_secs) || 0) * 1000;
  const buyIn = Number(session.buy_in) || 0, rebuys = Number(session.rebuys) || 0;
  return {
    id: `cash-${c.id}`, kind: 'cash',
    event: c.name, room: c.room,
    strip: opts.strip, stripLabel: c.room || 'Cash game',
    // Running: the start moved on by every closed pause, so the timer counts the time played. Paused: the time played.
    startedAt: Math.round((start + pausedMs - skew) / 1000) * 1000,
    paused, elapsed: paused ? Math.round(liveElapsed(session, Date.now(), skew) / 1000) : undefined,
    // What the buttons act on: the session, and a rebuy of its first buy-in (the start's, or the buy-ins' average).
    sessionId: Number(session.id) || undefined, currency: session.currency || 'USD',
    rebuyAmount: buyIn > 0 ? Math.round(buyIn / (rebuys + 1)) : undefined,
    inPlay: money(c.inPlay),
    stackText: c.stack == null ? '' : money(c.stack),
    stackLabel: c.stack == null ? 'No update yet' : `Stack ${fmtMoney(c.result, cur, { signed: true })}`,
    result: c.stack == null ? '' : fmtMoney(c.result, cur, { signed: true }),
    note: `Since ${since}${c.rebuys ? ` · ${c.rebuys} rebuy${c.rebuys === 1 ? '' : 's'}` : ''}`,
  };
}

/**
 * play: { id, event, room, strip (a CSS colour), stripLabel, level, blinds, levelEndsAt (ms), stack, bigBlinds,
 * lateRegClosesAt (ms), tournamentId, startingChips, bullet, canReenter }, or a cash session's (cashPlay: kind 'cash',
 * startedAt (ms), inPlay, stackText, stackLabel, result, note, paused, elapsed, sessionId, rebuyAmount, currency), or
 * null. opts.token: the account's, for the buttons (handed to the native side when the activity starts).
 */
export function syncLiveActivity(play, opts = {}) {
  const p = plugin();
  if (!p) return Promise.resolve();
  queue = queue.then(() => sync(p, play, opts), () => sync(p, play, opts));
  return queue;
}

async function sync(p, play, opts) {
  try {
    if (!play) {
      if (running !== false) { running = false; lastKey = null; await p.end(); }
      return;
    }
    const key = [play.id, play.level, play.blinds, play.stack, play.levelEndsAt ? Math.round(play.levelEndsAt / 60000) : 0,
      play.startedAt || 0, play.inPlay, play.stackText, play.stackLabel, play.note, play.paused ? 'p' : '', play.bullet || 0,
      play.canReenter ? 'r' : '', play.waiting ? 'w' : '', play.startsAt ? Math.round(play.startsAt / 60000) : 0].join('|');
    if (key === lastKey) return;
    const state = {
      level: play.level || 0, blinds: play.blinds || '', levelEndsAt: play.levelEndsAt || 0, stack: play.stack || 0,
      bigBlinds: play.bigBlinds || undefined, lateRegClosesAt: play.lateRegClosesAt || 0,
      startedAt: play.startedAt || 0, inPlay: play.inPlay || undefined, stackText: play.stackText || undefined,
      stackLabel: play.stackLabel || undefined, result: play.result || undefined, note: play.note || undefined,
      paused: play.paused === undefined ? undefined : !!play.paused, elapsed: play.elapsed != null ? play.elapsed : undefined,
      canReenter: play.canReenter === undefined ? undefined : !!play.canReenter, bullet: play.bullet || undefined,
      // A run waiting for "I'm playing", and its start while ahead (2026-11-30); an older app ignores both.
      waiting: play.waiting === undefined ? undefined : !!play.waiting, startsAt: play.startsAt || 0,
    };
    if (!running || (lastKey && lastKey.split('|')[0] !== String(play.id))) {
      if (opts.token && p.setAuth) { try { await p.setAuth({ token: opts.token, api: NATIVE_API }); } catch { /* an older app: no buttons */ } }
      await p.start({
        kind: play.kind || undefined, event: play.event, room: play.room || '',
        strip: cssColorHex(play.strip), stripLabel: play.stripLabel || undefined, palette: themePalette(),
        sessionId: play.sessionId || undefined, rebuyAmount: play.rebuyAmount || undefined, currency: play.currency || undefined,
        tournamentId: play.tournamentId || undefined, startingChips: play.startingChips || undefined,
        ...state,
      });
      running = true;
    } else {
      await p.update(state);
    }
    lastKey = key;
  } catch { /* the player turned Live Activities off, or iOS is older than 16.2 */ }
}

/** At sign-out: the buttons act for nobody (the Keychain's token goes). */
export async function clearLiveActivityAuth() {
  const p = plugin();
  if (!p || !p.clearAuth) return;
  try { await p.clearAuth(); } catch { /* an older app */ }
}
