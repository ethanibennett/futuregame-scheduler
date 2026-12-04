// Logging with no signal, the server's half (docs/catalogues/bankroll-standard 19; lib/client-ref.js): a write sent
// again with the same X-Client-Ref is answered with the first answer and never runs twice; pause, resume and a live
// update keep the time they were pressed when they arrive late.
//
//   npm run test:write-queue        (ports 5020-5029; a scratch server, never 3001, never poker-tournaments.db)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('write-queue');
  const sc = await createScratch({ prefix: 'fg-write-queue-', ports: [5020, 5029] });
  // An event in the player's schedule, for the live update.
  const srv0 = await boot(sc.dbPath, {}, { ports: [5020, 5029] });
  const base0 = `http://127.0.0.1:${srv0.port}`;
  const reg = await (await fetch(base0 + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'queuer', email: 'queuer@x.test', password: 'queuer-pass-123', realName: 'Q' }) })).json();
  await srv0.stop();
  const db = sc.open();
  db.run(`INSERT INTO tournaments (event_number, event_name, date, time, buyin, game_variant, venue, notes)
          VALUES ('1', 'NLH Queue Test', date('now'), '12:00 PM', 300, 'NLH', 'Queue Test Series', '')`);
  const tid = db.exec("SELECT id FROM tournaments WHERE venue = 'Queue Test Series'")[0].values[0][0];
  const uid = db.exec("SELECT id FROM users WHERE username = 'queuer'")[0].values[0][0];
  db.run('INSERT INTO user_schedules (user_id, tournament_id) VALUES (?, ?)', [uid, tid]);
  sc.save(db); db.close();

  const srv = await boot(sc.dbPath, {}, { ports: [5020, 5029] });
  const base = `http://127.0.0.1:${srv.port}`;
  const token = reg.token;
  const call = async (method, path, body, ref, tok = token) => {
    const r = await fetch(base + '/api' + path, {
      method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', ...(ref ? { 'X-Client-Ref': ref } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, replay: r.headers.get('x-client-ref-replay') === '1', json: await r.json().catch(() => null) };
  };
  try {
    const started = await call('POST', '/cash-sessions/start', { game: 'NLH', stakes: '1/3', buyIn: 300, room: 'Parx', startedAt: new Date(Date.now() - 3 * 3600e3).toISOString() });
    assert.strictEqual(started.status, 201, JSON.stringify(started.json));
    const sid = started.json.session.id;

    await test('a stack update sent twice with one ref is made once; the second gets the first answer, marked a replay', async () => {
      const a = await call('POST', `/cash-sessions/${sid}/stack`, { amount: 450, at: new Date(Date.now() - 3600e3).toISOString() }, 'ref-stack-0001');
      const b = await call('POST', `/cash-sessions/${sid}/stack`, { amount: 450, at: new Date(Date.now() - 3600e3).toISOString() }, 'ref-stack-0001');
      assert.deepStrictEqual([a.status, a.replay, b.status, b.replay], [201, false, 201, true]);
      assert.deepStrictEqual(b.json, a.json);
      assert.strictEqual((await call('GET', `/cash-sessions/${sid}`)).json.stacks.length, 1);
    });
    await test('a rebuy resent is counted once; another ref is another rebuy', async () => {
      await call('POST', `/cash-sessions/${sid}/rebuy`, { amount: 300 }, 'ref-rebuy-0001');
      await call('POST', `/cash-sessions/${sid}/rebuy`, { amount: 300 }, 'ref-rebuy-0001');
      let s = (await call('GET', `/cash-sessions/${sid}`)).json.session;
      assert.deepStrictEqual([s.buy_in, s.rebuys], [600, 1]);
      await call('POST', `/cash-sessions/${sid}/rebuy`, { amount: 300 }, 'ref-rebuy-0002');
      s = (await call('GET', `/cash-sessions/${sid}`)).json.session;
      assert.deepStrictEqual([s.buy_in, s.rebuys], [900, 2]);
    });
    await test('pause and resume keep the moment they were pressed: a 20-minute pause sent late counts 20 minutes', async () => {
      const p = new Date(Date.now() - 40 * 60e3).toISOString(), q = new Date(Date.now() - 20 * 60e3).toISOString();
      const a = await call('POST', `/cash-sessions/${sid}/pause`, { at: p }, 'ref-pause-0001');
      assert.strictEqual(a.status, 200, JSON.stringify(a.json));
      assert.strictEqual(a.json.session.paused_at, p);
      const b = await call('POST', `/cash-sessions/${sid}/resume`, { at: q }, 'ref-resume-001');
      assert.strictEqual(b.status, 200, JSON.stringify(b.json));
      assert.strictEqual(b.json.session.paused_secs, 1200);
      assert.strictEqual((await call('POST', `/cash-sessions/${sid}/pause`, { at: '2001-01-01T00:00:00Z' })).status, 400);
    });
    await test('a cash-out resent after it went through is answered 200 again, not "already ended"', async () => {
      const a = await call('POST', `/cash-sessions/${sid}/end`, { cashOut: 1200, endedAt: new Date(Date.now() - 60e3).toISOString() }, 'ref-end-000001');
      const b = await call('POST', `/cash-sessions/${sid}/end`, { cashOut: 1200, endedAt: new Date(Date.now() - 60e3).toISOString() }, 'ref-end-000001');
      assert.deepStrictEqual([a.status, b.status, b.replay], [200, 200, true]);
      assert.strictEqual((await call('POST', `/cash-sessions/${sid}/end`, { cashOut: 1 })).status, 409);
    });
    await test('a refusal is final: the same ref gets the same 409 back', async () => {
      const a = await call('POST', `/cash-sessions/${sid}/rebuy`, { amount: 5 }, 'ref-refused-01');
      const b = await call('POST', `/cash-sessions/${sid}/rebuy`, { amount: 5 }, 'ref-refused-01');
      assert.deepStrictEqual([a.status, b.status, b.replay], [409, 409, true]);
    });
    await test('a result logged twice with one ref is one row', async () => {
      const a = await call('POST', '/tracking', { tournamentId: tid, numEntries: 1, cashed: false }, 'ref-result-001');
      const b = await call('POST', '/tracking', { tournamentId: tid, numEntries: 1, cashed: false }, 'ref-result-001');
      assert.deepStrictEqual([a.status, b.status, b.replay], [201, 201, true]);
      assert.strictEqual((await call('GET', '/tracking')).json.length, 1);
    });
    await test('a live update made an hour ago keeps its time; one from three days ago is refused', async () => {
      const at = new Date(Date.now() - 3600e3);
      const a = await call('POST', '/live-update', { tournamentId: tid, stack: 42000, sb: 200, bb: 400, at: at.toISOString() }, 'ref-live-00001');
      assert.ok(a.status < 300, JSON.stringify(a.json));
      const d = sc.open();
      const made = d.exec('SELECT created_at FROM live_updates ORDER BY id DESC LIMIT 1')[0].values[0][0];
      d.close();
      // The server saves on a write; the row's time is the hour-old one, to the second.
      assert.strictEqual(made, at.toISOString().replace('T', ' ').slice(0, 19));
      assert.strictEqual((await call('POST', '/live-update', { tournamentId: tid, stack: 1, at: new Date(Date.now() - 3 * 864e5).toISOString() })).status, 400);
    });
    await test('a malformed ref is refused; a write without one is untouched', async () => {
      assert.strictEqual((await call('POST', '/tracking', { tournamentId: tid }, 'bad ref!')).status, 400);
      assert.strictEqual((await call('POST', `/cash-sessions/start`, { game: 'NLH', stakes: '1/2', buyIn: 200 })).status, 201);
    });
    await test('one player\'s ref is not another\'s: the same ref from a second account runs', async () => {
      const r2 = await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'queuer2', email: 'queuer2@x.test', password: 'queuer-pass-123', realName: 'Q2' }) })).json();
      const s2 = await call('POST', '/cash-sessions/start', { game: 'NLH', stakes: '1/3', buyIn: 300 }, 'ref-stack-0001', r2.token);
      assert.deepStrictEqual([s2.status, s2.replay], [201, false]);
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
