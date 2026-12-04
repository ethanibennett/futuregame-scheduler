/**
 * Logging with no signal (docs/catalogues/bankroll-standard 19, 2026-12-04). A write the network could not carry (a
 * result, a live update, a cash session's stack, rebuy, pause, resume or cash-out, an expense) waits here, on this
 * device, in the order it was made, and goes by itself when requests get through again: on the browser's online event,
 * when the app comes back to the screen, and every 30 seconds while anything waits.
 *
 * Every write sent through send() carries an X-Client-Ref; the server keeps the first answer against it
 * (lib/client-ref.js), so a write whose answer was lost on the way back is never made twice when it is sent again.
 * A write the server refuses (a 4xx) leaves the queue and is listed in refused(), with why, for the screen to say.
 *
 * localStorage, which survives an app update and a relaunch; at most 200 writes. Each is kept with its account's id,
 * and only that account's token sends it.
 *
 *   const r = await send({ path: '/cash-sessions/12/stack', method: 'POST', body: { amount: 640 }, token, label: 'Stack $640' });
 *   r.ok      sent and answered 2xx (r.data the answer)
 *   r.queued  no signal: kept here, to go later
 *   r.error   the server refused it (r.status)
 */
import { useSyncExternalStore } from 'react';
import { API_URL } from './api.js';
import { tokenUserId } from './session-claims.js';

const BOX = 'writeQueue';
const REFUSED = 'writeQueueRefused';
const MAX = 200;

const read = (k) => { try { const v = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };

const listeners = new Set();
const notify = () => { const n = pending().length; listeners.forEach((fn) => { try { fn(n); } catch { /* a listener's own error */ } }); };
/** fn(count) whenever the queue changes. Returns the unsubscribe. */
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function pending() { return read(BOX); }

/** React: how many writes wait on this device (0 when none), kept current. */
export function useWaitingWrites() {
  return useSyncExternalStore(subscribe, () => pending().length, () => 0);
}
export function refused() { return read(REFUSED); }
export function clearRefused() { write(REFUSED, []); notify(); }

export function newRef() {
  const rnd = (typeof crypto !== 'undefined' && crypto.getRandomValues)
    ? Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36).padStart(2, '0')).join('')
    : Math.random().toString(36).slice(2, 14);
  return ('w' + Date.now().toString(36) + rnd).slice(0, 40);
}

/** True when an error is the network's (no signal, the request never answered), not the server's. */
export function isNetworkError(e) {
  return !!e && (e.name === 'TypeError' || e.name === 'AbortError' || /network|failed to fetch|load failed|offline/i.test(String(e.message || '')));
}

async function deliver(item, token) {
  const res = await fetch(API_URL + item.path, {
    method: item.method,
    headers: { Authorization: 'Bearer ' + token, 'X-Client-Ref': item.ref, ...(item.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: item.body !== undefined ? JSON.stringify(item.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

function enqueue(item) {
  const box = pending().filter((e) => e.ref !== item.ref);
  box.push(item);
  write(BOX, box.slice(-MAX));
  notify();
  schedule();
}

/**
 * Sends a write now, or keeps it for later when there is no signal. While anything already waits, a new write joins
 * the queue behind it rather than overtaking it (a stack update must not land before the rebuy made before it).
 */
export async function send({ path, method = 'POST', body, token, label = '', kind = '' }) {
  const owner = tokenUserId(token);
  const item = { ref: newRef(), path, method, body, owner, label, kind, at: Date.now() };
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (offline || pending().some((e) => e.owner === owner)) {
    enqueue(item);
    if (!offline) flush(token);
    return { queued: true, ref: item.ref };
  }
  try {
    const r = await deliver(item, token);
    if (r.ok) return { ok: true, data: r.data, status: r.status, ref: item.ref };
    // A server that could not answer this time (it restarting: 502, 503, 504) is the same as no signal.
    if (r.status >= 500 || r.status === 408 || r.status === 429) { enqueue(item); return { queued: true, ref: item.ref }; }
    return { error: (r.data && r.data.error) || 'Request failed', status: r.status, data: r.data, ref: item.ref };
  } catch (e) {
    if (!isNetworkError(e)) throw e;
    enqueue(item);
    return { queued: true, ref: item.ref };
  }
}

let flushing = null;
const done = new Set();   // fn({ sent, refused }) after a flush that moved anything
/** fn({ sent, refused }) after each flush that sent or refused anything. */
export function onFlushed(fn) { done.add(fn); return () => done.delete(fn); }

/** Sends what waits for this token's account, in order, stopping at the first that cannot go. */
export function flush(token) {
  if (!token) return Promise.resolve({ sent: 0, refused: 0 });
  // One at a time: asked while one runs (it may have started before the signal came back), this one runs after it.
  if (flushing) return flushing.then(() => flush(token));
  const owner = tokenUserId(token);
  flushing = (async () => {
    let sent = 0, gone = 0;
    for (;;) {
      const box = pending();
      const item = box.find((e) => e.owner === owner);
      if (!item) break;
      let r;
      try { r = await deliver(item, token); } catch { break; }   // still no signal: try again later
      if (r.status >= 500 || r.status === 408 || r.status === 429) break;
      write(BOX, pending().filter((e) => e.ref !== item.ref));
      if (r.ok) sent += 1;
      else {
        gone += 1;
        write(REFUSED, [...refused(), { ...item, status: r.status, error: (r.data && r.data.error) || 'Refused' }].slice(-50));
      }
      notify();
    }
    if (sent || gone) done.forEach((fn) => { try { fn({ sent, refused: gone }); } catch { /* a listener's own error */ } });
    return { sent, refused: gone };
  })().finally(() => { flushing = null; });
  return flushing;
}

// ── Sending by itself ──
let tokenOf = () => null;
let timer = null;
function schedule() {
  if (timer || typeof window === 'undefined') return;
  timer = setInterval(() => {
    const t = tokenOf();
    if (!pending().length) { clearInterval(timer); timer = null; return; }
    if (t) flush(t);
  }, 30000);
}
/** Called once by the app with a way to read the current token: the queue then sends itself. */
export function startWriteQueue(getToken) {
  tokenOf = getToken;
  if (typeof window === 'undefined') return;
  const go = () => { const t = tokenOf(); if (t && pending().length) flush(t); };
  window.addEventListener('online', go);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') go(); });
  if (pending().length) { schedule(); go(); }
}
