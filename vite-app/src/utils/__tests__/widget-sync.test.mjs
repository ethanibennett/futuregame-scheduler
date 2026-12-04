// The Bankroll widget's hand-over (utils/widget-sync.js): the account and Hide money go to the native Widgets plugin, a
// guest or a signed-out device clears it, and nothing is sent twice unless forced (going to the background).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { widgetPayload, syncWidgets } from '../widget-sync.js';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

function fakeWin() {
  const calls = [];
  const p = { sync: async (o) => { calls.push(['sync', o]); }, clear: async () => { calls.push(['clear']); } };
  return { calls, win: { Capacitor: { isNativePlatform: () => true, isPluginAvailable: (n) => n === 'Widgets', registerPlugin: () => p } } };
}

test('a guest or no token is a clear; an account carries the token, the API and Hide money', () => {
  assert.equal(widgetPayload(null), null);
  assert.equal(widgetPayload('t', { guest: true }), null);
  assert.deepEqual(widgetPayload('t', { hideMoney: true, palette: { text: '#ffffff' } }),
    { token: 't', api: 'https://futurega.me/api', hideMoney: true, palette: { text: '#ffffff' } });
});

test('sends once, again only when something changed or when forced; signing out clears', async () => {
  const { calls, win } = fakeWin();
  await syncWidgets('tok-1', { win });
  await syncWidgets('tok-1', { win });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].token, 'tok-1');
  assert.equal(calls[0][1].hideMoney, false);
  store.set('hideMoney', '1');
  await syncWidgets('tok-1', { win, force: true });
  assert.equal(calls.length, 2);
  await syncWidgets(null, { win });
  assert.deepEqual(calls[2], ['clear']);
});

test('nothing happens off the app (no native plugin)', async () => {
  await syncWidgets('tok', { win: {} });
  await syncWidgets('tok', { win: { Capacitor: { isNativePlatform: () => false } } });
});
