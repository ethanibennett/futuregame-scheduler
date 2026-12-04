// Recently deleted (docs/catalogues/bankroll-standard 21; lib/trash.js): every delete of a result, a reset's results, a
// cash session with its stack updates, an expense, a deposit and a transfer is kept, listed, and put back exactly (same
// ids); one player never sees or restores another's; Delete for good forgets it; past 30 days it is gone.
//
//   npm run test:trash        (ports 5030-5039; a scratch server, never 3001, never poker-tournaments.db)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('trash');
  const sc = await createScratch({ prefix: 'fg-trash-', ports: [5030, 5039] });
  const db0 = sc.open();
  for (let i = 1; i <= 3; i++) {
    db0.run(`INSERT INTO tournaments (event_number, event_name, date, time, buyin, game_variant, venue, notes)
             VALUES (?, ?, '2026-11-0${i}', '12:00 PM', 100, 'NLH', 'Trash Test Series', '')`, [String(i), `NLH Event ${i}`]);
  }
  const T = db0.exec("SELECT id FROM tournaments WHERE venue = 'Trash Test Series' ORDER BY id")[0].values.map((v) => v[0]);
  sc.save(db0); db0.close();
  const srv = await boot(sc.dbPath, {}, { ports: [5030, 5039] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'trash-pass-12345', realName: u }) })).json()).token;
  try {
    const A = await reg('binner'), B = await reg('other');
    const res = [];
    for (const t of T) res.push((await call('POST', '/tracking', { tournamentId: t, numEntries: 1, cashed: t === T[0], cashAmount: t === T[0] ? 450 : 0 }, A)).json.id);
    const cs = (await call('POST', '/cash-sessions/start', { game: 'NLH', stakes: '1/3', buyIn: 300, room: 'Parx', startedAt: new Date(Date.now() - 3 * 3600e3).toISOString() }, A)).json.session.id;
    await call('POST', `/cash-sessions/${cs}/stack`, { amount: 500 }, A);
    await call('POST', `/cash-sessions/${cs}/end`, { cashOut: 520 }, A);
    const tx = (await call('POST', '/bankrolls/transactions', { kind: 'expense', category: 'food', amount: 42.5, date: '2026-11-20', note: 'Dinner' }, A)).json;
    const txId = (tx.transaction || tx).id;
    const roll = (await call('POST', '/bankrolls', { name: 'Trip' }, A)).json.bankroll;
    const dep = (await call('POST', '/bankrolls/adjustments', { bankroll: 'main', kind: 'deposit', amount: 1000, date: '2026-11-01' }, A)).json;
    const depId = (dep.adjustment || dep).id;
    await call('POST', '/bankrolls/transfers', { from: 'main', to: roll.id, amount: 200, date: '2026-11-02' }, A);
    const ledger0 = (await call('GET', '/bankrolls/ledger', undefined, A)).json;
    const transferAdj = ledger0.entries.find((e) => e.kind === 'transfer_out');

    await test('each delete lands in Recently deleted, newest first, named and counted', async () => {
      assert.strictEqual((await call('DELETE', `/tracking/${res[0]}`, undefined, A)).status, 200);
      assert.strictEqual((await call('DELETE', `/cash-sessions/${cs}`, undefined, A)).status, 200);
      assert.strictEqual((await call('DELETE', `/bankrolls/transactions/${txId}`, undefined, A)).status, 200);
      assert.strictEqual((await call('DELETE', `/bankrolls/adjustments/${depId}`, undefined, A)).status, 200);
      assert.strictEqual((await call('DELETE', `/bankrolls/adjustments/${transferAdj.ref.id}`, undefined, A)).status, 200);
      const items = (await call('GET', '/trash', undefined, A)).json.items;
      assert.deepStrictEqual(items.map((i) => i.kind), ['adjustment', 'adjustment', 'transaction', 'cash-session', 'result']);
      assert.match(items[4].label, /^NLH Event 1/);
      assert.strictEqual(items[0].count, 2, 'a transfer is its two sides');
      assert.ok(items.every((i) => i.daysLeft === 30));
    });
    await test('another player sees none of it and cannot put any back', async () => {
      assert.deepStrictEqual((await call('GET', '/trash', undefined, B)).json.items, []);
      const first = (await call('GET', '/trash', undefined, A)).json.items[0];
      assert.strictEqual((await call('POST', `/trash/${first.id}/restore`, undefined, B)).status, 404);
    });
    await test('put back: the result, the session with its stack update, the expense, the deposit and both transfer sides, same ids', async () => {
      for (const it of (await call('GET', '/trash', undefined, A)).json.items) {
        const r = await call('POST', `/trash/${it.id}/restore`, undefined, A);
        assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      }
      assert.ok((await call('GET', '/tracking', undefined, A)).json.some((e) => e.id === res[0] && e.cash_amount === 450));
      const s = (await call('GET', `/cash-sessions/${cs}`, undefined, A)).json;
      assert.deepStrictEqual([s.session.cash_out, s.stacks.length, s.stacks[0].amount], [520, 1, 500]);
      const ledger1 = (await call('GET', '/bankrolls/ledger', undefined, A)).json;
      assert.deepStrictEqual(ledger1.closing, ledger0.closing, 'the books are as they were');
      assert.deepStrictEqual((await call('GET', '/trash', undefined, A)).json.items, []);
    });
    await test('a reset is one item, and puts every result back', async () => {
      const r = await fetch(`${base}/api/tracking?all=true&expect=3`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + A } });
      assert.strictEqual(r.status, 200);
      const items = (await call('GET', '/trash', undefined, A)).json.items;
      assert.deepStrictEqual([items.length, items[0].kind, items[0].count], [1, 'results', 3]);
      assert.strictEqual((await call('POST', `/trash/${items[0].id}/restore`, undefined, A)).status, 200);
      assert.deepStrictEqual((await call('GET', '/tracking', undefined, A)).json.map((e) => e.id).sort(), [...res].sort());
    });
    await test('Delete for good forgets it; an item older than 30 days is gone', async () => {
      await call('DELETE', `/tracking/${res[1]}`, undefined, A);
      await call('DELETE', `/tracking/${res[2]}`, undefined, A);
      let items = (await call('GET', '/trash', undefined, A)).json.items;
      assert.strictEqual((await call('DELETE', `/trash/${items[0].id}`, undefined, A)).status, 200);
      items = (await call('GET', '/trash', undefined, A)).json.items;
      assert.strictEqual(items.length, 1);
      await srv.stop();
      const d = sc.open();
      d.run("UPDATE trash SET deleted_at = '2026-01-01T00:00:00.000Z'");
      sc.save(d); d.close();
      const srv2 = await boot(sc.dbPath, {}, { ports: [5030, 5039] });
      try {
        const r2 = await fetch(`http://127.0.0.1:${srv2.port}/api/trash`, { headers: { Authorization: 'Bearer ' + A } });
        assert.deepStrictEqual((await r2.json()).items, []);
      } finally { await srv2.stop(); }
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
