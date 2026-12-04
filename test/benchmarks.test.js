// Benchmarks (lib/benchmarks.js; docs/catalogues/bankroll-standard 35): opt-in both ways; a level shows only where 20
// or more opted-in players count, as quartiles and the player's place; never anyone else's figure. 22 players are put
// straight into a scratch database (the sign-up limiter allows 10 an IP), and one real account reads them.
//
//   npm run test:benchmarks        (ports 5190-5199; a scratch server)
'use strict';
const assert = require('assert');
const bench = require('../lib/benchmarks');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('benchmarks');

  await test('levelsFor: quartiles and place where 20 or more qualify; a smaller level is only a count', () => {
    const per = new Map([['NLH 2/5', new Map()], ['NLH 5/10', new Map()]]);
    for (let u = 1; u <= 21; u++) per.get('NLH 2/5').set(u, { num: u * 100 - 1000, den: 10 });   // -90 to +110 an hour
    per.get('NLH 2/5').set(99, { num: 50, den: 2 });                                             // under the hours: not counted
    for (let u = 1; u <= 3; u++) per.get('NLH 5/10').set(u, { num: 100, den: 10 });
    const q = (p) => p.den >= 10;
    const v = bench.levelsFor(21, per, { kind: 'cash', qualifies: q });
    assert.strictEqual(v.shown.length, 1);
    const l = v.shown[0];
    assert.deepStrictEqual([l.players, l.p25, l.p50, l.p75, l.you], [21, -40, 10, 60, 110]);
    assert.strictEqual(l.rank, 20 / 21);
    assert.deepStrictEqual(v.growing, [], 'only levels the player plays');
    const two = bench.levelsFor(2, per, { kind: 'cash', qualifies: q });
    assert.deepStrictEqual([two.shown.map((x) => x.key), two.growing.map((g) => [g.key, g.players])], [['NLH 2/5'], [['NLH 5/10', 3]]]);
    assert.deepStrictEqual(bench.levelsFor(99, per, { kind: 'cash', qualifies: q }).shown, [], 'a player under the minimum sees nothing');
    assert.ok(!('num' in l) && !('den' in l), 'no player\'s own sums leave');
  });

  const sc = await createScratch({ prefix: 'fg-bench-', ports: [5190, 5199] });
  const d = sc.open();
  const now = new Date().toISOString();
  for (let u = 1; u <= 22; u++) {
    d.run('INSERT INTO users (username, email, password) VALUES (?, ?, ?)', [`benchp${u}`, `benchp${u}@x.test`, 'x']);
    const id = d.exec('SELECT last_insert_rowid()')[0].values[0][0];
    d.run("INSERT INTO benchmark_optin (user_id, on_since) VALUES (?, datetime('now'))", [id]);
    // 12 hours of NLH 2/5 each, from -$20 to +$190 an hour.
    for (let k = 0; k < 3; k++) {
      d.run(`INSERT INTO cash_sessions (user_id, started_at, ended_at, session_date, room, game, stakes, buy_in, cash_out, currency, created_at)
        VALUES (?, '2026-11-0${k + 1}T19:00:00Z', '2026-11-0${k + 1}T23:00:00Z', '2026-11-0${k + 1}', 'Parx', 'NLH', '2/5', 1000, ?, 'USD', ?)`,
      [id, 1000 + (u * 10 - 30) * 4, now]);
    }
  }
  sc.save(d); d.close();
  const srv = await boot(sc.dbPath, {}, { ports: [5190, 5199] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const me = (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'benchme', email: 'benchme@x.test', password: 'bench-pass-1234', realName: 'Me' }) })).json()).token;
  try {
    for (let k = 0; k < 3; k++) {
      await call('POST', '/cash-sessions', { startedAt: `2026-11-1${k}T19:00:00Z`, endedAt: `2026-11-1${k}T23:00:00Z`, date: `2026-11-1${k}`, buyIn: 1000, cashOut: 1400, room: 'Parx', game: 'NLH', stakes: '2/5' }, me);
    }
    await test('not opted in: nothing, not even the levels', async () => {
      assert.deepStrictEqual((await call('GET', '/benchmarks', undefined, me)).json, { on: false, cash: [], mtt: [], growing: [] });
    });
    await test('opted in: NLH 2/5 among 23 players, quartiles and place, no one else\'s figure', async () => {
      assert.deepStrictEqual((await call('PUT', '/benchmarks', { on: true }, me)).json, { on: true });
      const j = (await call('GET', '/benchmarks', undefined, me)).json;
      assert.strictEqual(j.cash.length, 1, JSON.stringify(j));
      const l = j.cash[0];
      assert.deepStrictEqual([l.label, l.players, l.you], ['NLH 2/5', 23, 100]);
      assert.ok(l.p25 < l.p50 && l.p50 < l.p75);
      assert.ok(l.rank > 0 && l.rank < 1);
      assert.deepStrictEqual(Object.keys(l).sort(), ['key', 'kind', 'label', 'p25', 'p50', 'p75', 'players', 'rank', 'you']);
    });
    await test('turned off, it reads nothing again', async () => {
      await call('PUT', '/benchmarks', { on: false }, me);
      assert.strictEqual((await call('GET', '/benchmarks', undefined, me)).json.on, false);
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
