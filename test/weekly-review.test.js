// The weekly review (lib/weekly-review.js; docs/catalogues/bankroll-standard 34): on Monday, a player who played last
// week hears its result, what it was, the best and worst of it and their goals; a player who did not hears nothing;
// it goes once a week. The data goes in through the app's own routes on a scratch server, then the module runs on that
// database with a stand-in push.
//
//   npm run test:weekly-review        (ports 5140-5149; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');
const weekly = require('../lib/weekly-review');

(async () => {
  const { test, done } = runner('weekly-review');
  const sc = await createScratch({ prefix: 'fg-weekly-', ports: [5140, 5149] });
  // An event on Saturday 5 December 2026.
  const d0 = sc.open();
  d0.run(`INSERT INTO tournaments (event_number, event_name, date, time, buyin, game_variant, venue, property, notes)
    VALUES ('12', 'PLO Bounty', '2026-12-05', '12:00 PM', 300, 'PLO', 'Weekly Series', 'Parx Casino', '')`);
  const tid = d0.exec('SELECT last_insert_rowid()')[0].values[0][0];
  sc.save(d0); d0.close();
  let srv = await boot(sc.dbPath, {}, { ports: [5140, 5149] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'weekly-pass-1234', realName: u }) })).json()).token;
  const A = await reg('weeklya'), B = await reg('weeklyb');
  const session = (tok, day, net) => call('POST', '/cash-sessions', { startedAt: `${day}T19:00:00-05:00`, endedAt: `${day}T23:30:00-05:00`, date: day,
    buyIn: 2000, cashOut: 2000 + net, room: 'Parx Casino', game: 'NLH', stakes: '2/5', tz: 'America/New_York' }, tok);
  await session(A, '2026-12-01', 900);
  await session(A, '2026-12-03', -600);
  await session(A, '2026-11-25', 5000);   // the week before: not in the review
  await session(B, '2026-11-20', 300);    // B played nothing last week
  await call('POST', '/schedule', { tournamentId: tid }, A);
  const tr = await call('POST', '/tracking', { tournamentId: tid, numEntries: 1, cashed: true, cashAmount: 1100, finishPlace: 9 }, A);
  assert.ok(tr.status < 300, JSON.stringify(tr.json));
  const g = await call('PUT', '/bankrolls/prefs/all', { goals: [{ period: 'month', metric: 'profit', target: 2000 }, { period: 'month', metric: 'volume', target: 10 }] }, A);
  assert.strictEqual(g.status, 200, JSON.stringify(g.json));
  await srv.stop();

  const db = sc.open();
  const id = (u) => db.exec('SELECT id FROM users WHERE username = ?', [u])[0].values[0][0];
  const sent = [];
  const push = { send: async (userId, kind, msg) => { sent.push({ userId, kind, ...msg }); return { sent: true }; } };
  try {
    await test('the week is Monday to Sunday, before the Monday it runs on', () => {
      assert.deepStrictEqual(weekly.lastWeek('2026-12-07'), { from: '2026-11-30', to: '2026-12-06' });
      assert.deepStrictEqual(weekly.lastWeek('2026-12-06'), { from: '2026-11-23', to: '2026-11-29' });
    });
    await test('who played last week', () => {
      assert.deepStrictEqual(weekly.players(db, weekly.lastWeek('2026-12-07')), [id('weeklya')]);
    });
    await test("the review: the week's result, what it was, best, worst, the goals to the end of the week", () => {
      const r = weekly.reviewFor(db, id('weeklya'), weekly.lastWeek('2026-12-07'), null);
      assert.strictEqual(r.net, 1100);
      assert.deepStrictEqual([r.events, r.sessions, r.hours], [1, 2, 9]);
      assert.strictEqual(r.title, 'Last week: +$1,100');
      assert.ok(r.body.startsWith('1 event, 2 cash sessions, 9 h. Best: NLH 2/5'), r.body);
      assert.ok(r.body.includes('+$900. Worst:') && r.body.includes('-$600.'), r.body);
      assert.ok(r.body.includes('December profit goal: $1,100 of $2,000.'), r.body);
      assert.ok(r.body.includes('December volume goal: 3 of 10.'), r.body);
      assert.strictEqual(weekly.reviewFor(db, id('weeklyb'), weekly.lastWeek('2026-12-07'), null), null);
    });
    await test('Monday sends one, of kind weekly, keyed to the week, opening the Overview', async () => {
      const n = await weekly.run(db, push, { today: '2026-12-07', rates: null });
      assert.strictEqual(n, 1);
      assert.strictEqual(sent.length, 1);
      assert.deepStrictEqual([sent[0].userId, sent[0].kind, sent[0].ref, sent[0].url], [id('weeklya'), 'weekly', 'week:2026-11-30', '/?view=bankroll']);
    });
  } finally {
    db.close();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
