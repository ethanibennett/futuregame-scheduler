// Results that log themselves (docs/catalogues/bankroll-standard 10; lib/result-prompts.js): the morning after, a push
// for each saved event of yesterday with nothing logged; never for one already logged, marked Didn't play, still
// running (bagged), another day's, or a Personal day; each push opens that event's form (/?log=<id>).
//
//   npm run test:result-prompts        (ports 5100-5109: one sign-up saves the schema, then the job on that database, the push stubbed)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');
const prompts = require('../lib/result-prompts');

(async () => {
  const { test, done } = runner('result-prompts');
  const sc = await createScratch({ prefix: 'fg-prompts-', ports: [5100, 5109] });
  // A sign-up saves the whole schema to the file (a server that has written nothing has saved little).
  const srv = await boot(sc.dbPath, {}, { ports: [5100, 5109] });
  await fetch(`http://127.0.0.1:${srv.port}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'asked', email: 'asked@x.test', password: 'asked-pass-123', realName: 'A' }) });
  await srv.stop();
  const db = sc.open();
  const uid = db.exec("SELECT id FROM users WHERE username = 'asked'")[0].values[0][0];
  const ev = (name, date, venue = 'Prompt Series', no = '7') => {
    db.run(`INSERT INTO tournaments (event_number, event_name, date, time, buyin, game_variant, venue, notes) VALUES (?, ?, ?, '12:00 PM', 300, 'NLH', ?, '')`, [no, name, date, venue]);
    const id = db.exec('SELECT last_insert_rowid()')[0].values[0][0];
    db.run('INSERT INTO user_schedules (user_id, tournament_id) VALUES (?, ?)', [uid, id]);
    return id;
  };
  const yest = '2026-12-03', today = '2026-12-04';
  const ask = ev('NLH Unlogged', yest);
  const logged = ev('NLH Logged', yest);
  const skipped = ev('NLH Skipped', yest);
  const bagged = ev('NLH Bagged Day 1', yest);
  const busted = ev('NLH Bust After Bag', yest);
  ev('NLH Tonight', today);
  ev('Travel Day', yest, 'Personal');
  db.run('INSERT INTO tracking_entries (user_id, tournament_id, num_entries, cashed, cash_amount) VALUES (?, ?, 1, 0, 0)', [uid, logged]);
  db.run('UPDATE user_schedules SET not_played = 1 WHERE user_id = ? AND tournament_id = ?', [uid, skipped]);
  db.run("INSERT INTO live_updates (user_id, tournament_id, update_text, stack, is_bagged) VALUES (?, ?, '', 40000, 1)", [uid, bagged]);
  db.run("INSERT INTO live_updates (user_id, tournament_id, update_text, stack, is_bagged) VALUES (?, ?, '', 40000, 1)", [uid, busted]);
  db.run("INSERT INTO live_updates (user_id, tournament_id, update_text, stack, is_busted) VALUES (?, ?, '', 0, 1)", [uid, busted]);

  await test('due: yesterday\'s unlogged events only; not logged, skipped, still bagged, today\'s or a Personal day', async () => {
    const d = prompts.due(db, yest);
    assert.deepStrictEqual(d.map((x) => x.tournamentId).sort(), [ask, busted].sort());
    assert.strictEqual(d.find((x) => x.tournamentId === ask).name, '#7 NLH Unlogged');
  });
  await test('run: one push an event, opening its form, once per event by its ref', async () => {
    const sent = [];
    const push = { send: async (u, kind, msg) => { sent.push({ u, kind, ...msg }); return { sent: true }; } };
    assert.strictEqual(await prompts.run(db, push, { today }), 2);
    const a = sent.find((s) => s.url === `/?log=${ask}`);
    assert.deepStrictEqual([a.u, a.kind, a.title, a.ref], [uid, 'results', 'How did it go?', `log:${ask}`]);
  });
  await test('the day before, across a month', async () => {
    assert.strictEqual(prompts.dayBefore('2026-12-01'), '2026-11-30');
    assert.strictEqual(prompts.dayBefore('2027-01-01'), '2026-12-31');
  });
  db.close();
  sc.cleanup();
  done();
})().catch((e) => { console.error(e); process.exit(1); });
