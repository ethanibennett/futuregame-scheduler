// Logging with no signal, the app's half (utils/write-queue.js; docs/catalogues/bankroll-standard 19): a write with no
// signal is kept and later sent in order, a new write never overtakes one waiting, a refusal leaves the queue and is
// listed, a server that could not answer keeps the rest waiting, and only the account that made a write sends it.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// The browser this module expects, before it loads.
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.window = { location: { origin: 'http://test' }, addEventListener() {} };
globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true, writable: true });
const Q = await import('../write-queue.js');

// A token whose claims say { id }.
const tok = (id) => 'h.' + Buffer.from(JSON.stringify({ id, username: 'p' + id })).toString('base64url') + '.s';
const A = tok(7), B = tok(8);

// The network: `mode` 'up' answers with `answer(path, body)`; 'down' throws as fetch does with no signal.
let mode = 'up';
let sentLog = [];
let answer = () => ({ status: 200, body: { ok: true } });
globalThis.fetch = async (url, opts) => {
  if (mode === 'down') throw new TypeError('Load failed');
  const path = url.replace('http://test/api', '');
  const body = opts.body ? JSON.parse(opts.body) : undefined;
  sentLog.push({ path, method: opts.method, ref: opts.headers['X-Client-Ref'], body });
  const a = answer(path, body);
  return { status: a.status, ok: a.status < 300, json: async () => a.body };
};

beforeEach(() => { store.clear(); mode = 'up'; sentLog = []; answer = () => ({ status: 200, body: { ok: true } }); navigator.onLine = true; });

test('with signal a write goes at once, with a ref, and nothing is kept', async () => {
  const r = await Q.send({ path: '/tracking', body: { tournamentId: 1 }, token: A });
  assert.equal(r.ok, true);
  assert.equal(sentLog.length, 1);
  assert.match(sentLog[0].ref, /^[A-Za-z0-9_-]{8,64}$/);
  assert.equal(Q.pending().length, 0);
});

test('with no signal writes are kept in order and later go in that order, each with the ref it was kept with', async () => {
  mode = 'down';
  const a = await Q.send({ path: '/cash-sessions/5/rebuy', body: { amount: 300 }, token: A });
  const b = await Q.send({ path: '/cash-sessions/5/stack', body: { amount: 900 }, token: A });
  assert.deepEqual([a.queued, b.queued], [true, true]);
  assert.deepEqual(Q.pending().map((e) => e.path), ['/cash-sessions/5/rebuy', '/cash-sessions/5/stack']);
  mode = 'up';
  const f = await Q.flush(A);
  assert.deepEqual(f, { sent: 2, refused: 0 });
  assert.deepEqual(sentLog.map((s) => s.path), ['/cash-sessions/5/rebuy', '/cash-sessions/5/stack']);
  assert.deepEqual(sentLog.map((s) => s.ref), [a.ref, b.ref]);
  assert.equal(Q.pending().length, 0);
});

test('a new write never overtakes one still waiting: it joins the queue behind it', async () => {
  mode = 'down';
  await Q.send({ path: '/cash-sessions/5/pause', body: {}, token: A });
  mode = 'up';
  const r = await Q.send({ path: '/cash-sessions/5/resume', body: {}, token: A });
  assert.equal(r.queued, true);
  await Q.flush(A);
  assert.deepEqual(sentLog.map((s) => s.path), ['/cash-sessions/5/pause', '/cash-sessions/5/resume']);
});

test('the browser saying it is offline keeps the write without trying', async () => {
  navigator.onLine = false;
  const r = await Q.send({ path: '/live-update', body: { stack: 1 }, token: A });
  assert.equal(r.queued, true);
  assert.equal(sentLog.length, 0);
});

test('a server that could not answer (503) keeps the write, and the ones behind it, for later', async () => {
  mode = 'down';
  await Q.send({ path: '/tracking', body: { n: 1 }, token: A });
  await Q.send({ path: '/tracking', body: { n: 2 }, token: A });
  mode = 'up';
  answer = () => ({ status: 503, body: {} });
  assert.deepEqual(await Q.flush(A), { sent: 0, refused: 0 });
  assert.equal(Q.pending().length, 2);
});

test('a refusal leaves the queue, is listed with why, and the next write still goes', async () => {
  mode = 'down';
  await Q.send({ path: '/cash-sessions/5/rebuy', body: { amount: 5 }, token: A, label: 'Rebuy' });
  await Q.send({ path: '/cash-sessions/6/stack', body: { amount: 5 }, token: A });
  mode = 'up';
  answer = (path) => (path.includes('/rebuy') ? { status: 409, body: { error: 'That session has ended' } } : { status: 201, body: {} });
  assert.deepEqual(await Q.flush(A), { sent: 1, refused: 1 });
  assert.deepEqual(Q.refused().map((e) => [e.label, e.status, e.error]), [['Rebuy', 409, 'That session has ended']]);
  assert.equal(Q.pending().length, 0);
});

test('only the account that made a write sends it', async () => {
  mode = 'down';
  await Q.send({ path: '/tracking', body: { who: 'A' }, token: A });
  mode = 'up';
  assert.deepEqual(await Q.flush(B), { sent: 0, refused: 0 });
  assert.equal(Q.pending().length, 1);
  assert.deepEqual(await Q.flush(A), { sent: 1, refused: 0 });
});

test('a write the server refuses at once is reported, not kept', async () => {
  answer = () => ({ status: 400, body: { error: 'Stack is required' } });
  const r = await Q.send({ path: '/live-update', body: {}, token: A });
  assert.deepEqual([r.error, r.status, !!r.queued], ['Stack is required', 400, false]);
  assert.equal(Q.pending().length, 0);
});
