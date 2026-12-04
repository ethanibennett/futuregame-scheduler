// The bust, measured (docs/catalogues/bankroll-standard 11; lib/run-facts.js): a result in GET /api/tracking carries its
// run from the player's live updates: the level and big blind they came in at and the starting stack, the level and
// blinds of the last bust, and the stack before it in big blinds; a re-entry's earlier bust is not the one that counts.
//
//   npm run test:run-facts        (ports 5110-5119; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('run-facts');
  const sc = await createScratch({ prefix: 'fg-runfacts-', ports: [5110, 5119] });
  const d = sc.open();
  d.run(`INSERT INTO tournaments (event_number, event_name, date, time, buyin, game_variant, venue, notes) VALUES ('3', 'NLH Run Test', date('now'), '12:00 PM', 400, 'NLH', 'Run Series', '')`);
  const tid = d.exec("SELECT id FROM tournaments WHERE venue = 'Run Series'")[0].values[0][0];
  sc.save(d); d.close();
  const srv = await boot(sc.dbPath, {}, { ports: [5110, 5119] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const tok = (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'runner', email: 'runner@x.test', password: 'runner-pass-12', realName: 'R' }) })).json()).token;
    await call('POST', '/schedule', { tournamentId: tid }, tok);
    const post = async (b) => { const r = await call('POST', '/live-update', { tournamentId: tid, ...b }, tok); assert.ok(r.status < 300, JSON.stringify(r.json)); };
    // Bullet 1: in at level 3, busted at level 5.
    await post({ stack: 20000, sb: 100, bb: 200, level: 3, playStartedAt: new Date().toISOString() });
    await post({ stack: 0, isBusted: true, level: 5, sb: 200, bb: 400 });
    // Bullet 2: in again, up to level 9 with 8,000 at 500/1,000, out at level 12 (1,500/3,000).
    await post({ stack: 20000, sb: 300, bb: 600, level: 7, playStartedAt: new Date().toISOString() });
    await post({ stack: 8000, sb: 500, bb: 1000, level: 9 });
    await post({ stack: 0, isBusted: true, level: 12, sb: 1500, bb: 3000 });
    await call('POST', '/tracking', { tournamentId: tid, numEntries: 2, cashed: false }, tok);
    const e = (await call('GET', '/tracking', undefined, tok)).json.find((x) => x.tournament_id === tid);
    await test('in at the first update: its level, big blind and stack', async () => {
      assert.deepStrictEqual([e.entry_level, e.entry_bb, e.start_stack], [3, 200, 20000]);
    });
    await test('out at the LAST bust: its level and blinds, and the stack before it in big blinds', async () => {
      assert.deepStrictEqual([e.bust_level, e.bust_sb, e.bust_bb, e.bust_stack, e.bust_stack_bb], [12, 1500, 3000, 8000, 8]);
    });
    await test('Analytics splits by structure: registered at, starting stack, bullets (bankroll catalogue 12)', async () => {
      const a = (await call('GET', '/analytics', undefined, tok)).json;
      const label = (dim) => a.breakdowns[dim].rows.map((r) => r.label);
      assert.deepStrictEqual(label('entry'), ['Levels 3 to 5']);
      assert.deepStrictEqual(label('stack'), ['100 to 199 BB'], '20,000 at a 200 big blind');
      assert.deepStrictEqual(label('bullets'), ['Two']);
      assert.strictEqual(a.breakdowns.flight.missing, 1, 'not a flight');
      // The bust curve (catalogue 13): out at level 12 with 8 BB, nothing cashed.
      const c = a.bustCurve;
      assert.deepStrictEqual([c.busts, c.cashes, c.unknown], [1, 0, 0]);
      assert.deepStrictEqual(c.byLevel.filter((b) => b.n).map((b) => [b.label, b.n]), [['Levels 10-12', 1]]);
      assert.deepStrictEqual(c.byBB.filter((b) => b.n).map((b) => [b.label, b.n]), [['Under 10 BB', 1]]);
    });
    await test('a level the clock cannot have said (0, 500) is not kept', async () => {
      await post({ stack: 7000, level: 500 });
      const r = (await call('GET', '/tracking', undefined, tok)).json.find((x) => x.tournament_id === tid);
      assert.strictEqual(r.bust_level, 12);
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
