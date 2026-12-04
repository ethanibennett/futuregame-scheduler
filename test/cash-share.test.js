// Friends' sweat for cash games (docs/catalogues/bankroll-standard 17): a connection's running cash session reaches
// GET /api/share-buddies (buddyCash) only when that player shares it; with the last stack posted; never after it ends;
// never a stranger's.
//
//   npm run test:cash-share        (ports 5130-5139; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('cash-share');
  const sc = await createScratch({ prefix: 'fg-cashshare-', ports: [5130, 5139] });
  let srv = await boot(sc.dbPath, {}, { ports: [5130, 5139] });
  let base = `http://127.0.0.1:${srv.port}`;
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'share-pass-1234', realName: u }) })).json()).token;
  const P = await reg('player'), F = await reg('friend'), S = await reg('stranger');
  await srv.stop();
  // player and friend are connections; stranger is not.
  const d = sc.open();
  const id = (u) => d.exec('SELECT id FROM users WHERE username = ?', [u])[0].values[0][0];
  d.run("INSERT INTO share_requests (from_user_id, to_user_id, status, created_at, responded_at) VALUES (?, ?, 'accepted', datetime('now'), datetime('now'))", [id('player'), id('friend')]);
  const pid = id('player');
  sc.save(d); d.close();
  srv = await boot(sc.dbPath, {}, { ports: [5130, 5139] });
  base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const s = (await call('POST', '/cash-sessions/start', { game: 'NLH', stakes: '2/5', buyIn: 1000, room: 'Parx', tz: 'America/New_York' }, P)).json.session;
    await call('POST', `/cash-sessions/${s.id}/stack`, { amount: 1450 }, P);
    await test('not shared (the default): the friend sees no session', async () => {
      assert.deepStrictEqual((await call('GET', '/cash-sessions/share', undefined, P)).json, { on: false });
      assert.deepStrictEqual((await call('GET', '/share-buddies', undefined, F)).json.buddyCash, {});
    });
    await test('shared: the friend sees where, what and the last stack; a stranger sees nothing', async () => {
      await call('PUT', '/cash-sessions/share', { on: true }, P);
      const c = (await call('GET', '/share-buddies', undefined, F)).json.buddyCash[pid];
      assert.deepStrictEqual([c.room, c.game, c.stakes, c.buyIn, c.stack, c.tz], ['Parx', 'NLH', '2/5', 1000, 1450, 'America/New_York']);
      assert.deepStrictEqual((await call('GET', '/share-buddies', undefined, S)).json.buddyCash, {});
    });
    await test('ended, it is gone', async () => {
      await call('POST', `/cash-sessions/${s.id}/end`, { cashOut: 1500 }, P);
      assert.deepStrictEqual((await call('GET', '/share-buddies', undefined, F)).json.buddyCash, {});
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
