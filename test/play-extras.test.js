// Rakeback, comps and promos (docs/catalogues/bankroll-standard 29): comps and promos are income kinds beside rakeback,
// an income row can name the room it came from (kept on an edit that does not say otherwise, cleared by null), and
// Reports' facts carry that room, so a room filter keeps the room's extras.
//
//   npm run test:play-extras        (ports 5160-5169; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('play-extras');
  const sc = await createScratch({ prefix: 'fg-extras-', ports: [5160, 5169] });
  const srv = await boot(sc.dbPath, {}, { ports: [5160, 5169] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const A = (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'extrasa', email: 'extrasa@x.test', password: 'extras-pass-1234', realName: 'E' }) })).json()).token;
  try {
    let id;
    await test('comps with its room', async () => {
      const r = await call('POST', '/bankrolls/transactions', { kind: 'income', category: 'comps', amount: 45, date: '2026-11-30', room: 'Parx Casino' }, A);
      assert.strictEqual(r.status, 201, JSON.stringify(r.json));
      assert.deepStrictEqual([r.json.transaction.category, r.json.transaction.room], ['comps', 'Parx Casino']);
      id = r.json.transaction.id;
    });
    await test('promos is a kind; a made-up one is not', async () => {
      assert.strictEqual((await call('POST', '/bankrolls/transactions', { kind: 'income', category: 'promos', amount: 100, date: '2026-11-29' }, A)).status, 201);
      assert.strictEqual((await call('POST', '/bankrolls/transactions', { kind: 'income', category: 'freerolls', amount: 100, date: '2026-11-29' }, A)).status, 400);
    });
    await test('an edit keeps the room unless it says otherwise', async () => {
      assert.strictEqual((await call('PUT', '/bankrolls/transactions/' + id, { amount: 50 }, A)).json.transaction.room, 'Parx Casino');
      assert.strictEqual((await call('PUT', '/bankrolls/transactions/' + id, { room: null }, A)).json.transaction.room, null);
      await call('PUT', '/bankrolls/transactions/' + id, { room: 'Parx Casino' }, A);
    });
    await test("Reports' facts carry the room and the kind", async () => {
      const r = await call('GET', '/bankrolls/reports?bankroll=all&currency=USD', undefined, A);
      const f = r.json.facts.find((x) => x.id === 'x' + id);
      assert.deepStrictEqual([f.type, f.category, f.room, f.profit], ['income', 'comps', 'Parx Casino', 50]);
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
