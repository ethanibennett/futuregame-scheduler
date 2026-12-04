// The duplicate guard (docs/catalogues/bankroll-standard 26): a past cash session or an expense just like one already
// logged is a 409 with the one it matches, saved only when the request says allowDuplicate; anything that differs,
// or another player's identical one, goes through.
//
//   npm run test:duplicate-guard        (ports 5040-5049; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('duplicate-guard');
  const sc = await createScratch({ prefix: 'fg-dup-', ports: [5040, 5049] });
  const srv = await boot(sc.dbPath, {}, { ports: [5040, 5049] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'dup-pass-123456', realName: u }) })).json()).token;
  try {
    const A = await reg('dupper'), B = await reg('dupother');
    const session = { game: 'NLH', stakes: '2/5', buyIn: 1000, cashOut: 1640, room: 'Parx Casino', startedAt: '2026-11-20T19:00:00Z', endedAt: '2026-11-20T23:30:00Z', date: '2026-11-20' };
    const expense = { kind: 'expense', category: 'food', amount: 42.5, currency: 'USD', date: '2026-11-20', note: 'Dinner' };

    await test('a cash session logged twice: the second is a 409 naming the first; allowDuplicate saves it', async () => {
      const a = await call('POST', '/cash-sessions', session, A);
      assert.strictEqual(a.status, 201);
      const b = await call('POST', '/cash-sessions', { ...session, room: ' parx casino ' }, A);
      assert.strictEqual(b.status, 409);
      assert.deepStrictEqual([b.json.duplicate.record, b.json.duplicate.id, b.json.duplicate.buy_in, b.json.duplicate.cash_out], ['cash-session', a.json.session.id, 1000, 1640]);
      assert.strictEqual((await call('POST', '/cash-sessions', { ...session, allowDuplicate: true }, A)).status, 201);
      assert.strictEqual((await call('GET', '/cash-sessions', undefined, A)).json.sessions.length, 2);
    });
    await test('a session that differs in the cash-out, the day or the stakes goes straight through', async () => {
      assert.strictEqual((await call('POST', '/cash-sessions', { ...session, cashOut: 1641 }, A)).status, 201);
      assert.strictEqual((await call('POST', '/cash-sessions', { ...session, date: '2026-11-21', startedAt: '2026-11-21T19:00:00Z', endedAt: '2026-11-21T23:30:00Z' }, A)).status, 201);
      assert.strictEqual((await call('POST', '/cash-sessions', { ...session, stakes: '1/3' }, A)).status, 201);
    });
    await test('another player\'s identical session is theirs, not a duplicate', async () => {
      assert.strictEqual((await call('POST', '/cash-sessions', session, B)).status, 201);
    });
    await test('an expense logged twice: a 409 naming the first; allowDuplicate saves it; another amount goes through', async () => {
      const a = await call('POST', '/bankrolls/transactions', expense, A);
      assert.strictEqual(a.status, 201);
      const b = await call('POST', '/bankrolls/transactions', expense, A);
      assert.strictEqual(b.status, 409);
      assert.deepStrictEqual([b.json.duplicate.record, b.json.duplicate.kind, b.json.duplicate.note], ['transaction', 'expense', 'Dinner']);
      assert.strictEqual((await call('POST', '/bankrolls/transactions', { ...expense, allowDuplicate: true }, A)).status, 201);
      assert.strictEqual((await call('POST', '/bankrolls/transactions', { ...expense, amount: 42 }, A)).status, 201);
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
