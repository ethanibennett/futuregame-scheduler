// Bulk edit (lib/bulk-records.js; docs/catalogues/bankroll-standard 36): results and cash sessions moved to another
// bankroll in one request, each change in its edit history; another player's row means nothing moves; an archived
// bankroll is refused.
//
//   npm run test:bulk-records        (ports 5180-5189; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('bulk-records');
  const sc = await createScratch({ prefix: 'fg-bulk-', ports: [5180, 5189] });
  const d0 = sc.open();
  d0.run(`INSERT INTO tournaments (event_number, event_name, date, time, buyin, game_variant, venue, property, notes) VALUES ('3', 'NLH Event', '2026-11-20', '12:00 PM', 300, 'NLH', 'Bulk Series', 'Parx Casino', '')`);
  const tid = d0.exec('SELECT last_insert_rowid()')[0].values[0][0];
  sc.save(d0); d0.close();
  const srv = await boot(sc.dbPath, {}, { ports: [5180, 5189] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'bulk-pass-12345', realName: u }) })).json()).token;
  const A = await reg('bulka'), B = await reg('bulkb');
  try {
    const roll = (await call('POST', '/bankrolls', { name: 'Travel roll' }, A)).json.bankroll;
    const old = (await call('POST', '/bankrolls', { name: 'Old roll' }, A)).json.bankroll;
    await call('PUT', `/bankrolls/${old.id}`, { archived: true }, A);
    const sess = [];
    for (const day of ['2026-11-21', '2026-11-22']) {
      sess.push((await call('POST', '/cash-sessions', { startedAt: `${day}T19:00:00-05:00`, endedAt: `${day}T23:00:00-05:00`, date: day, buyIn: 1000, cashOut: 1200, room: 'Parx Casino', game: 'NLH', stakes: '2/5' }, A)).json.session.id);
    }
    await call('POST', '/schedule', { tournamentId: tid }, A);
    await call('POST', '/tracking', { tournamentId: tid, numEntries: 1, cashed: false }, A);
    const te = (await call('GET', '/tracking', undefined, A)).json;
    const resultId = (Array.isArray(te) ? te : te.entries || te.tracking || [])[0].id;
    const B1 = (await call('POST', '/cash-sessions', { startedAt: '2026-11-23T19:00:00-05:00', endedAt: '2026-11-23T22:00:00-05:00', date: '2026-11-23', buyIn: 500, cashOut: 400, room: 'Borgata' }, B)).json.session.id;

    await test("another player's row in the set: 404, and nothing moves", async () => {
      const r = await call('POST', '/bankrolls/bulk-move', { results: [resultId], sessions: [...sess, B1], bankroll: roll.id }, A);
      assert.strictEqual(r.status, 404);
      const list = (await call('GET', '/cash-sessions', undefined, A)).json.sessions;
      assert.ok(list.every((s) => s.bankroll_id === 'main'), JSON.stringify(list.map((s) => s.bankroll_id)));
    });
    await test('an archived bankroll is refused', async () => {
      assert.strictEqual((await call('POST', '/bankrolls/bulk-move', { sessions: sess, bankroll: old.id }, A)).status, 400);
    });
    await test('a result and two sessions move in one request, each with its edit history', async () => {
      const r = await call('POST', '/bankrolls/bulk-move', { results: [resultId], sessions: sess, bankroll: roll.id }, A);
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.deepStrictEqual(r.json.moved, { results: 1, sessions: 2 });
      const list = (await call('GET', '/cash-sessions', undefined, A)).json.sessions;
      assert.ok(list.every((s) => s.bankroll_id === roll.id));
      const h = (await call('GET', `/history/cash-session/${sess[0]}`, undefined, A)).json;
      assert.ok(JSON.stringify(h).includes('bankroll_id'), JSON.stringify(h));
    });
    await test('and back to Main', async () => {
      assert.strictEqual((await call('POST', '/bankrolls/bulk-move', { sessions: sess, bankroll: 'main' }, A)).status, 200);
      assert.ok((await call('GET', '/cash-sessions', undefined, A)).json.sessions.every((s) => s.bankroll_id === 'main'));
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
