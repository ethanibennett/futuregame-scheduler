// A session's hands (docs/catalogues/bankroll-standard 16; lib/linked-hands.js): hands saved during a cash session (to
// an hour after it ends) and hands tagged with an event are listed for it; nothing else, nobody else's.
//
//   npm run test:linked-hands        (ports 5120-5129; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('linked-hands');
  const sc = await createScratch({ prefix: 'fg-linkedhands-', ports: [5120, 5129] });
  const srv = await boot(sc.dbPath, {}, { ports: [5120, 5129] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'linked-pass-12', realName: u }) })).json()).token;
  try {
    const A = await reg('handsy'), B = await reg('otherh');
    const hand = (extra = {}) => ({ handData: { gameType: 'NLH', streets: [], ...extra }, title: extra.title || null });
    // A live session started an hour ago, still running: hands saved now are its.
    const s = (await call('POST', '/cash-sessions/start', { game: 'NLH', stakes: '2/5', buyIn: 500, startedAt: new Date(Date.now() - 3600e3).toISOString() }, A)).json.session;
    const h1 = (await call('POST', '/replayer/hands', hand({ title: 'AK vs QQ' }), A)).json.id;
    const h2 = (await call('POST', '/replayer/hands', hand({ event: { tournamentId: 4242, name: 'Some Event' }, title: 'Bubble spot' }), A)).json.id;
    await call('POST', '/replayer/hands', hand({ title: 'Not mine' }), B);
    await test('a running session lists the hands saved since it started, the player\'s own only', async () => {
      const r = await call('GET', `/hands/linked?session=${s.id}`, undefined, A);
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(r.json.hands.map((h) => h.id), [h1, h2]);
      assert.strictEqual(r.json.hands[0].title, 'AK vs QQ');
    });
    await test('an event lists the hands tagged with it', async () => {
      assert.deepStrictEqual((await call('GET', '/hands/linked?tournament=4242', undefined, A)).json.hands.map((h) => h.id), [h2]);
      assert.deepStrictEqual((await call('GET', '/hands/linked?tournament=1', undefined, A)).json.hands, []);
    });
    await test('a session that ended long before has none of them; another player\'s session is a 404', async () => {
      const old = (await call('POST', '/cash-sessions', { game: 'NLH', stakes: '1/3', buyIn: 300, cashOut: 200, startedAt: '2026-01-10T19:00:00Z', endedAt: '2026-01-10T23:00:00Z', date: '2026-01-10' }, A)).json.session;
      assert.deepStrictEqual((await call('GET', `/hands/linked?session=${old.id}`, undefined, A)).json.hands, []);
      assert.strictEqual((await call('GET', `/hands/linked?session=${s.id}`, undefined, B)).status, 404);
      assert.strictEqual((await call('GET', '/hands/linked', undefined, A)).status, 400);
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
