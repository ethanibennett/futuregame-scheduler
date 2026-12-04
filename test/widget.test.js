// Home-screen widgets (lib/widget.js; docs/catalogues/bankroll-standard 32): GET /api/widget answers this month's
// games, the roll's balance and the running cash session, the player's own only; the month and the roll are the
// ledger's, as the weekly review's.
//
//   npm run test:widget        (ports 5220-5229; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');
const { monthOf, rollOf, dayOf } = require('../lib/widget');

(async () => {
  const { test, done } = runner('widget');

  await test('the month counts games only, from the 1st to today', async () => {
    const e = (date, source, amount_display, hours) => ({ date, source, amount_display, hours });
    const m = monthOf([e('2026-11-30', 'cash-sessions', 500, 4), e('2026-12-01', 'cash-sessions', 900, 4.5),
      e('2026-12-02', 'tournaments', -400), e('2026-12-02', 'transactions', -120), e('2026-12-09', 'cash-sessions', 50, 2)], '2026-12-04');
    assert.deepStrictEqual(m, { from: '2026-12-01', to: '2026-12-04', label: 'December', net: 500, events: 1, sessions: 1, hours: 4.5 });
  });
  await test('the roll leaves out the fund, an archived bankroll and one out of the roll', async () => {
    const closing = { per: { main: { balance_display: 1000 }, 2: { balance_display: 500 }, 3: { balance_display: 9000 }, 4: { balance_display: 7 }, 5: { balance_display: 3 } } };
    const list = [{ id: 'main', in_roll: 1 }, { id: 2, in_roll: 1 }, { id: 3, role: 'fund', in_roll: 0 }, { id: 4, archived: true, in_roll: 1 }, { id: 5, in_roll: 0 }];
    assert.deepStrictEqual(rollOf(closing, list), { total: 1500, bankrolls: 2 });
    assert.strictEqual(rollOf({ per: {} }, []), null);
  });
  await test('a day is a real one or none', async () => {
    assert.strictEqual(dayOf('2026-12-04'), '2026-12-04');
    assert.strictEqual(dayOf('2026-02-30'), null);
    assert.strictEqual(dayOf('12/04/2026'), null);
  });

  const sc = await createScratch({ prefix: 'fg-widget-', ports: [5220, 5229] });
  const srv = await boot(sc.dbPath, {}, { ports: [5220, 5229] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'widget-pass-1234', realName: u }) })).json()).token;
  try {
    const A = await reg('widgeta'), B = await reg('widgetb');
    const session = (tok, day, net) => call('POST', '/cash-sessions', { startedAt: `${day}T19:00:00-05:00`, endedAt: `${day}T23:30:00-05:00`, date: day,
      buyIn: 2000, cashOut: 2000 + net, room: 'Parx Casino', game: 'NLH', stakes: '2/5', tz: 'America/New_York' }, tok);
    assert.ok((await session(A, '2026-12-01', 900)).status < 300);
    await session(A, '2026-12-03', -600);
    await session(A, '2026-11-25', 5000);
    await session(B, '2026-12-02', 7777);

    await test('no token is refused', async () => {
      assert.strictEqual((await fetch(base + '/api/widget')).status, 401);
    });
    await test("the month is the player's own games, the roll every result to date", async () => {
      const r = await call('GET', '/widget?day=2026-12-04', undefined, A);
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.strictEqual(r.json.currency, 'USD');
      assert.deepStrictEqual([r.json.month.label, r.json.month.net, r.json.month.sessions, r.json.month.hours], ['December', 300, 2, 9]);
      assert.deepStrictEqual(r.json.bankroll, { total: 5300, bankrolls: 1 });
      assert.strictEqual(r.json.cash, null);
    });
    await test('a day before a session leaves it out of the month and the roll', async () => {
      const r = await call('GET', '/widget?day=2026-12-02', undefined, A);
      assert.deepStrictEqual([r.json.month.net, r.json.bankroll.total], [900, 5900]);
    });
    await test('a running session carries its clock, what is in and where the last stack stands', async () => {
      const s = (await call('POST', '/cash-sessions/start', { game: 'PLO', stakes: '5/5', buyIn: 1500, room: 'Borgata' }, A)).json;
      const id = (s.session || s).id;
      assert.ok(id, JSON.stringify(s));
      let w = (await call('GET', '/widget', undefined, A)).json.cash;
      assert.deepStrictEqual([w.room, w.game, w.stakes, w.inPlay, w.stack, w.result], ['Borgata', 'PLO', '5/5', 1500, null, null]);
      assert.ok(Date.parse(w.startedAt) > Date.now() - 60e3);
      assert.strictEqual((await call('POST', `/cash-sessions/${id}/stack`, { amount: 2100 }, A)).status < 300, true);
      w = (await call('GET', '/widget', undefined, A)).json.cash;
      assert.deepStrictEqual([w.stack, w.result], [2100, 600]);
      assert.strictEqual((await call('GET', '/widget', undefined, B)).json.cash, null, "B sees nothing of A's session");
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
