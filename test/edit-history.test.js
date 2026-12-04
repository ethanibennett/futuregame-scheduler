// Edit history (docs/catalogues/bankroll-standard 22; lib/edit-history.js): each edit of a result, a cash session and an
// expense is kept with the fields it changed, before and after, newest first; an edit that changes nothing is not
// recorded; another player cannot read it.
//
//   npm run test:edit-history        (ports 5050-5059; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('edit-history');
  const sc = await createScratch({ prefix: 'fg-edit-history-', ports: [5050, 5059] });
  const d = sc.open();
  d.run(`INSERT INTO tournaments (event_number, event_name, date, time, buyin, game_variant, venue, notes)
         VALUES ('1', 'NLH Edit Test', '2026-11-01', '12:00 PM', 300, 'NLH', 'Edit Test Series', '')`);
  const tid = d.exec("SELECT id FROM tournaments WHERE venue = 'Edit Test Series'")[0].values[0][0];
  sc.save(d); d.close();
  const srv = await boot(sc.dbPath, {}, { ports: [5050, 5059] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'edit-pass-12345', realName: u }) })).json()).token;
  try {
    const A = await reg('editor'), B = await reg('reader');
    const rid = (await call('POST', '/tracking', { tournamentId: tid, numEntries: 1, cashed: false }, A)).json.id;
    await test('a result: an edit is kept with each changed field, before and after; an edit that changes nothing is not', async () => {
      assert.deepStrictEqual((await call('GET', `/history/result/${rid}`, undefined, A)).json.changes, []);
      await call('PUT', `/tracking/${rid}`, { numEntries: 2, cashed: true, cashAmount: 1200, finishPlace: 6 }, A);
      await call('PUT', `/tracking/${rid}`, { numEntries: 2, cashed: true, cashAmount: 1200, finishPlace: 6 }, A);
      await call('PUT', `/tracking/${rid}`, { numEntries: 2, cashed: true, cashAmount: 1350, finishPlace: 5, notes: 'Chopped' }, A);
      const ch = (await call('GET', `/history/result/${rid}`, undefined, A)).json.changes;
      assert.strictEqual(ch.length, 2);
      assert.deepStrictEqual(ch[0].fields.map((f) => [f.field, f.before, f.after]), [['finish_place', 6, 5], ['cash_amount', 1200, 1350], ['notes', null, 'Chopped']]);
      assert.deepStrictEqual(ch[1].fields.map((f) => f.field).sort(), ['cash_amount', 'cashed', 'finish_place', 'num_entries']);
    });
    await test('a cash session and an expense keep theirs too', async () => {
      const cs = (await call('POST', '/cash-sessions', { game: 'NLH', stakes: '2/5', buyIn: 1000, cashOut: 1640, room: 'Parx', startedAt: '2026-11-20T19:00:00Z', endedAt: '2026-11-20T23:30:00Z', date: '2026-11-20' }, A)).json.session.id;
      await call('PUT', `/cash-sessions/${cs}`, { cashOut: 1700, stakes: '2/5/10' }, A);
      const c = (await call('GET', `/history/cash-session/${cs}`, undefined, A)).json.changes;
      assert.deepStrictEqual(c[0].fields.map((f) => [f.field, f.before, f.after]).sort(), [['cash_out', 1640, 1700], ['stakes', '2/5', '2/5/10']]);
      const tx = (await call('POST', '/bankrolls/transactions', { kind: 'expense', category: 'food', amount: 40, date: '2026-11-20' }, A)).json.transaction.id;
      await call('PUT', `/bankrolls/transactions/${tx}`, { amount: 45 }, A);
      const t = (await call('GET', `/history/transaction/${tx}`, undefined, A)).json.changes;
      assert.deepStrictEqual(t[0].fields.map((f) => [f.field, f.before, f.after]), [['amount', 40, 45]]);
    });
    await test('another player reads none of it (404), and an unknown kind is a 404', async () => {
      assert.strictEqual((await call('GET', `/history/result/${rid}`, undefined, B)).status, 404);
      assert.strictEqual((await call('GET', `/history/hand/${rid}`, undefined, A)).status, 404);
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
