// The Watch at the table (lib/watch.js; docs/catalogues/bankroll-standard 31): an ordinary player pairs a Watch and runs
// their cash session from it (stack, rebuy, pause, resume, cash out), each through the app's own routes; the Watch's
// hands stay quick add's admins'; another player's session is never reached.
//
//   npm run test:watch-cash        (ports 5210-5219; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('watch-cash');
  const sc = await createScratch({ prefix: 'fg-wcash-', ports: [5210, 5219] });
  const srv = await boot(sc.dbPath, {}, { ports: [5210, 5219] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + path, { method, headers: { ...(tok ? { Authorization: 'Bearer ' + tok } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'wcash-pass-12345', realName: u }) })).json()).token;
  const P = await reg('wcplayer'), O = await reg('wcother');
  try {
    let W;
    await test('an ordinary player pairs a Watch', async () => {
      const pair = (await call('POST', '/api/watch/pair', { device: 'Table Watch' })).json;
      assert.strictEqual((await call('POST', '/api/watch/pair/claim', { code: pair.code }, P)).status, 200);
      W = (await call('GET', '/api/watch/pair/' + pair.pairId)).json.token;
      assert.match(W, /^fgw_[0-9a-f]{64}$/);
    });
    await test('nothing running: the Watch says so, and an action is refused', async () => {
      assert.deepStrictEqual((await call('GET', '/api/watch/cash', undefined, W)).json.session, null);
      assert.strictEqual((await call('POST', '/api/watch/cash/stack', { amount: 500 }, W)).status, 409);
    });
    await test('a session started on the phone runs from the wrist: stack, rebuy, pause, resume', async () => {
      await call('POST', '/api/cash-sessions/start', { game: 'NLH', stakes: '2/5', buyIn: 1000, room: 'Parx' }, O);   // another player's: never seen
      await call('POST', '/api/cash-sessions/start', { game: 'PLO', stakes: '5/5', buyIn: 1500, room: 'Borgata' }, P);
      const s = (await call('GET', '/api/watch/cash', undefined, W)).json.session;
      assert.deepStrictEqual([s.game, s.stakes, s.room, s.buyIn, s.stack], ['PLO', '5/5', 'Borgata', 1500, null]);
      assert.strictEqual((await call('POST', '/api/watch/cash/stack', { amount: 2100 }, W)).json.session.stack, 2100);
      const rb = (await call('POST', '/api/watch/cash/rebuy', {}, W)).json.session;
      assert.deepStrictEqual([rb.rebuys, rb.buyIn], [1, 3000], 'a rebuy is the first buy-in again when none is said');
      assert.ok((await call('POST', '/api/watch/cash/pause', {}, W)).json.session.pausedAt);
      assert.strictEqual((await call('POST', '/api/watch/cash/resume', {}, W)).json.session.pausedAt, null);
      assert.strictEqual((await call('POST', '/api/watch/cash/stack', { amount: -5 }, W)).status, 400);
    });
    await test('cash out ends it, on the phone too', async () => {
      const r = await call('POST', '/api/watch/cash/end', { amount: 3200 }, W);
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.strictEqual(r.json.session, null);
      const ended = (await call('GET', '/api/cash-sessions', undefined, P)).json.sessions[0];
      assert.deepStrictEqual([Number(ended.cash_out), Number(ended.buy_in), Number(ended.rebuys)], [3200, 3000, 1]);
      assert.ok((await call('GET', '/api/cash-sessions/live', undefined, O)).json.session, "the other player's session is untouched");
    });
    await test("hands said on the Watch stay quick add's admins'", async () => {
      assert.strictEqual((await call('POST', '/api/watch/hands', { text: 'a hand' }, W)).status, 403);
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
