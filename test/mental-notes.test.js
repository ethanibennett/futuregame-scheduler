// Mental game notes (lib/mental-notes.js; docs/catalogues/bankroll-standard 30): three taps on a cash session or a
// result, the player's own only, read back and carried on Reports' facts, where each scale is a report.
//
//   npm run test:mental-notes        (ports 5150-5159; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('mental-notes');
  const sc = await createScratch({ prefix: 'fg-mental-', ports: [5150, 5159] });
  const srv = await boot(sc.dbPath, {}, { ports: [5150, 5159] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'mental-pass-1234', realName: u }) })).json()).token;
  const A = await reg('mentala'), B = await reg('mentalb');
  try {
    const s = (await call('POST', '/cash-sessions', { startedAt: '2026-11-02T19:00:00-05:00', endedAt: '2026-11-02T23:00:00-05:00', date: '2026-11-02',
      buyIn: 1000, cashOut: 600, room: 'Parx Casino', game: 'NLH', stakes: '2/5' }, A)).json.session;
    const ref = 'cs:' + s.id;
    await test('nothing noted reads as three nulls', async () => {
      assert.deepStrictEqual((await call('GET', '/mental-notes?ref=' + ref, undefined, A)).json, { focus: null, tilt: null, sleep: null });
    });
    await test('a tap saves one scale; the others stay', async () => {
      assert.deepStrictEqual((await call('PUT', '/mental-notes', { ref, sleep: 3 }, A)).json, { focus: null, tilt: null, sleep: 3 });
      assert.deepStrictEqual((await call('PUT', '/mental-notes', { ref, tilt: 2 }, A)).json, { focus: null, tilt: 2, sleep: 3 });
      assert.deepStrictEqual((await call('GET', '/mental-notes?ref=' + ref, undefined, A)).json, { focus: null, tilt: 2, sleep: 3 });
    });
    await test('only 1, 2, 3 or null; only a ref of the right form', async () => {
      assert.strictEqual((await call('PUT', '/mental-notes', { ref, focus: 4 }, A)).status, 400);
      assert.strictEqual((await call('PUT', '/mental-notes', { ref: 'xx:1', focus: 1 }, A)).status, 400);
    });
    await test("another player's record is not found, either way", async () => {
      assert.strictEqual((await call('GET', '/mental-notes?ref=' + ref, undefined, B)).status, 404);
      assert.strictEqual((await call('PUT', '/mental-notes', { ref, focus: 1 }, B)).status, 404);
    });
    await test("Reports' facts carry them", async () => {
      const r = await call('GET', '/bankrolls/reports?bankroll=all&currency=USD', undefined, A);
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      const f = r.json.facts.find((x) => x.id === 'c' + s.id);
      assert.deepStrictEqual([f.focus, f.tilt, f.sleep], [null, 2, 3]);
    });
    await test('clearing every scale leaves no note', async () => {
      await call('PUT', '/mental-notes', { ref, tilt: null, sleep: null }, A);
      assert.deepStrictEqual((await call('GET', '/mental-notes?ref=' + ref, undefined, A)).json, { focus: null, tilt: null, sleep: null });
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
