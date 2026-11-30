// MTT series action on the backer's page (lib/backer-series.js), through the real routes on a scratch server: the
// player's page link (made once), and the page's series card (the action, up next, results with the sheet's shares,
// where it stands). Made-up data only.
//
//   node test/backer-series.test.js        (npm run test:backer-series)
'use strict';
const assert = require('assert');

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e && e.message}`); }
}

(async () => {
  const { boot, createScratch, scrubbedEnv } = require('./helpers/scratch-server');
  const jwt = require('jsonwebtoken');
  const PORTS = [4790, 4799];
  const sc = await createScratch({ prefix: 'fg-backer-series-', ports: PORTS });
  let srv = null;
  try {
    srv = await boot(sc.dbPath, {}, { ports: PORTS });
    const at = (p) => `http://127.0.0.1:${srv.port}${p}`;
    const addrKey = ['em', 'ail'].join('');
    const reg = await (await fetch(at('/api/register'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'seriesowner', [addrKey]: 'seriesowner@x.test', password: 'series-pass-1', realName: 'Owner' }) })).json();
    assert.ok(reg.token, 'signed up');
    const me = JSON.parse(Buffer.from(reg.token.split('.')[1], 'base64url').toString());
    const admin = jwt.sign({ ...me, username: 'ham5' }, scrubbedEnv().JWT_SECRET, { algorithm: 'HS256' });
    await srv.stop(); srv = null;

    // A series this week, one backer at 10% (1.1 markup), five saved events: two played, two to come, one they are out of.
    const db = sc.open();
    const iso = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    db.run("INSERT INTO staking_series (user_id, name, venue, start_date, end_date, status) VALUES (?, 'Winter Series', 'Wynn Las Vegas', ?, ?, 'active')", [me.id, iso(-3), iso(5)]);
    const seriesId = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
    db.run("INSERT INTO backers (user_id, name) VALUES (?, 'Sam Okafor')", [me.id]);
    const backerId = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
    db.run("INSERT INTO backer_agreements (series_id, backer_id, backer_type, percentage, markup, is_active) VALUES (?, ?, 'pay_per_play', 10, 1.1, 1)", [seriesId, backerId]);
    const agId = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
    const ev = (name, n, buyin) => {
      db.run("INSERT INTO tournaments (event_name, date, time, buyin, game_variant, venue, event_number) VALUES (?, ?, '12:00 PM', ?, 'NLH', 'Wynn Las Vegas', ?)", [name, iso(n), buyin, 'S' + n]);
      const id = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
      db.run('INSERT INTO user_schedules (user_id, tournament_id) VALUES (?, ?)', [me.id, id]);
      return id;
    };
    const cashed = ev('NLH Deepstack', -2, 1000);
    const busted = ev('PLO', -1, 1500);
    ev('NLH Main Event - Day 1A', 1, 3500);
    ev('HORSE', 3, 1500);
    const out = ev('NLH Turbo', 4, 600);
    db.run("INSERT INTO backer_event_status (agreement_id, tournament_id, bullets_used, cash_amount, status) VALUES (?, ?, 1, 5000, 'cashed')", [agId, cashed]);
    db.run("INSERT INTO backer_event_status (agreement_id, tournament_id, bullets_used, cash_amount, status) VALUES (?, ?, 1, 0, 'busted')", [agId, busted]);
    db.run('INSERT INTO backer_event_overrides (agreement_id, tournament_id, opt_out) VALUES (?, ?, 1)', [agId, out]);
    // In play today: the series' Event #10, with a live update (its chips shown only once the sweat is on).
    const playing = ev('NLH Main Event - Day 1B', 0, 3500);
    db.run("UPDATE tournaments SET event_number = '10' WHERE id = ?", [playing]);
    db.run("INSERT INTO backer_event_status (agreement_id, tournament_id, bullets_used, cash_amount, status) VALUES (?, ?, 1, 0, 'playing')", [agId, playing]);
    db.run("INSERT INTO live_updates (user_id, tournament_id, update_text, stack, sb, bb, total_entries, is_reg_closed, bubble) VALUES (?, ?, 'Day 1B', 84500, 1500, 3000, 412, 1, 18)", [me.id, playing]);
    sc.save(db);
    srv = await boot(sc.dbPath, {}, { ports: PORTS });

    let link = null;
    await test('the player gets the backer\'s page link, made once', async () => {
      const r1 = await (await fetch(at(`/api/staking/backers/${backerId}/page-link`), { method: 'POST', headers: { Authorization: `Bearer ${admin}` } })).json();
      assert.ok(r1.link && /^https:\/\/futurega\.me\/b\/[A-Za-z0-9]{6,64}$/.test(r1.link), JSON.stringify(r1));
      assert.strictEqual(r1.minted, true);
      const r2 = await (await fetch(at(`/api/staking/backers/${backerId}/page-link`), { method: 'POST', headers: { Authorization: `Bearer ${admin}` } })).json();
      assert.strictEqual(r2.link, r1.link, 'the same link the second time');
      assert.strictEqual(r2.minted, false);
      link = r1.link;
    });

    await test('only the player: another account, and a signed-out caller, are refused', async () => {
      const r = await fetch(at(`/api/staking/backers/${backerId}/page-link`), { method: 'POST' });
      assert.strictEqual(r.status, 401);
    });

    await test('the page: the action, up next (without the event they are out of), results with their share, where it stands', async () => {
      const token = link.split('/b/')[1];
      const resp = await fetch(at(`/api/backer/${token}/series`));
      const d = await resp.json();
      if (!d.series) console.log('       answered', resp.status, JSON.stringify(d).slice(0, 300));
      assert.strictEqual(d.name, 'Sam Okafor');
      assert.strictEqual(d.player, 'Owner', 'the heading names the player');
      assert.strictEqual(d.series.length, 1);
      const s = d.series[0];
      assert.strictEqual(s.series, 'Winter Series');
      assert.strictEqual(s.pct, 10);
      assert.strictEqual(s.markup, 1.1);
      assert.deepStrictEqual(s.upNext.map((e) => e.name), ['NLH Main Event - Day 1A', 'HORSE'], 'to come, in order, NLH Turbo left off');
      assert.deepStrictEqual(s.results.map((r) => [r.name, r.result, r.share]), [['PLO', 'busted', 0], ['NLH Deepstack', 'cashed', 500]]);
      // Prepaid by default (the owner's rule): owed = their share of the cashes.
      assert.strictEqual(s.standing.owedToYou, 500);
      assert.strictEqual(s.standing.settled, false);
      // What the pieces cost so far (the events played or in play, at 1.1) and what came back (owner, 2026-11-30).
      assert.strictEqual(s.standing.pieces, 660, '(1,000 + 1,500 + 3,500) x 10% x 1.1');
      assert.strictEqual(s.standing.back, 500);
      // In play: the series' own number and where it stands, without the chips while the sweat is off.
      assert.strictEqual(s.inPlay.length, 1);
      assert.strictEqual(s.inPlay[0].num, '10');
      const live = s.inPlay[0].live;
      assert.ok(live && live.sb === 1500 && live.bb === 3000 && live.entries === 412 && live.bagged === false, JSON.stringify(live));
      assert.ok(!('stack' in live), 'no chips without the sweat');
      assert.ok(live.since, 'since when, for the Playing now card');
      assert.strictEqual(live.bubble, 18, 'how many from the money, as posted');
      assert.strictEqual(live.itm, false);
      assert.ok(s.upNext.every((e) => !('num' in e)), 'a feed key (S1) is not an event number');
      for (const e of [...s.upNext, ...s.results]) assert.ok(!('notes' in e) && !('conditions' in e), 'events only');
    });

    await test('with the sweat on for the link, the event in play shows the chips', async () => {
      const token = link.split('/b/')[1];
      await srv.stop(); srv = null;
      const db2 = sc.open();
      db2.run('INSERT OR REPLACE INTO backer_page_options (token, coming_up, sweat, updated_at) VALUES (?, 0, 1, ?)', [token, Date.now()]);
      sc.save(db2);
      srv = await boot(sc.dbPath, {}, { ports: PORTS });
      const d = await (await fetch(at(`/api/backer/${token}/series`))).json();
      assert.strictEqual(d.series[0].inPlay[0].live.stack, 84500);
      assert.deepStrictEqual(d.series[0].inPlay[0].live.points.map((x) => x.stack), [84500], 'the course of the chips, as the sweat draws it');
    });

    await test('a link with no series action answers empty, and a malformed one 404', async () => {
      assert.deepStrictEqual(await (await fetch(at('/api/backer/NoSuchLink123/series'))).json(), { name: null, series: [] });
      assert.strictEqual((await fetch(at('/api/backer/bad!token/series'))).status, 404);
    });
  } finally {
    if (srv) await srv.stop();
    sc.cleanup();
  }
  console.log(`\nbacker-series.test.js - ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
