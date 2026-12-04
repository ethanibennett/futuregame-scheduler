// Time zones (docs/catalogues/bankroll-standard 24): a cash session keeps the zone it was played in, from a start, an
// add and an edit; a name the runtime does not know is left out; the reports' facts carry it for the hour of day.
//
//   npm run test:session-zone        (ports 5070-5079; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('session-zone');
  const sc = await createScratch({ prefix: 'fg-zone-', ports: [5070, 5079] });
  const srv = await boot(sc.dbPath, {}, { ports: [5070, 5079] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const tok = (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'zoner', email: 'zoner@x.test', password: 'zone-pass-12345', realName: 'Z' }) })).json()).token;
    await test('a session added with its zone keeps it; the reports\' fact carries it', async () => {
      const r = await call('POST', '/cash-sessions', { game: 'NLH', stakes: '2/5', buyIn: 500, cashOut: 800, room: 'Aria',
        startedAt: '2026-11-21T03:00:00.000Z', endedAt: '2026-11-21T07:00:00.000Z', date: '2026-11-20', tz: 'America/Los_Angeles' }, tok);
      assert.strictEqual(r.status, 201);
      assert.strictEqual(r.json.session.tz, 'America/Los_Angeles');
      const facts = (await call('GET', '/bankrolls/reports', undefined, tok)).json.facts.filter((f) => f.type === 'cash');
      assert.strictEqual(facts[0].tz, 'America/Los_Angeles');
    });
    await test('a live start keeps its zone; an unknown name is left out; an edit can move it', async () => {
      const s = (await call('POST', '/cash-sessions/start', { game: 'NLH', stakes: '1/3', buyIn: 300, tz: 'Europe/Dublin' }, tok)).json.session;
      assert.strictEqual(s.tz, 'Europe/Dublin');
      await call('POST', `/cash-sessions/${s.id}/end`, { cashOut: 400 }, tok);
      const bad = (await call('POST', '/cash-sessions/start', { game: 'NLH', stakes: '1/3', buyIn: 300, tz: 'Mars/Olympus' }, tok)).json.session;
      assert.strictEqual(bad.tz, null);
      await call('POST', `/cash-sessions/${bad.id}/end`, { cashOut: 1 }, tok);
      const e = await call('PUT', `/cash-sessions/${s.id}`, { tz: 'America/New_York' }, tok);
      assert.strictEqual(e.json.session.tz, 'America/New_York');
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
