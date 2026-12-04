// Staking for every player (docs/catalogues/bankroll-standard 8): two ordinary accounts each have their own series,
// backers, agreements and packages, and neither can read or change the other's; a series backer's page link works for a
// player's own backer; the standing roster stays the admins'.
//
//   npm run test:staking-players        (ports 5200-5209; a scratch server)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner } = require('./helpers/scratch-server');

(async () => {
  const { test, done } = runner('staking-players');
  const sc = await createScratch({ prefix: 'fg-stkp-', ports: [5200, 5209] });
  const srv = await boot(sc.dbPath, {}, { ports: [5200, 5209] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'stkp-pass-12345', realName: u }) })).json()).token;
  const A = await reg('stakera'), B = await reg('stakerb');
  try {
    let sid, bid, aid, pid;
    await test('a player makes a series, a backer, an agreement and a package', async () => {
      const s = await call('POST', '/staking/series', { name: 'WSOP 2027', startDate: '2027-05-27', endDate: '2027-07-16', currency: 'USD' }, A);
      assert.strictEqual(s.status, 201, JSON.stringify(s.json));
      sid = s.json.id || (s.json.series && s.json.series.id);
      const b = await call('POST', '/staking/backers', { name: 'Pat Backer' }, A);
      assert.ok(b.status < 300, JSON.stringify(b.json));
      bid = b.json.id || (b.json.backer && b.json.backer.id);
      const a = await call('POST', `/staking/series/${sid}/agreements`, { backerId: bid, backerType: 'pay_per_play', percentage: 10, markup: 1.1 }, A);
      assert.ok(a.status < 300, JSON.stringify(a.json));
      aid = a.json.id || (a.json.agreement && a.json.agreement.id);
      const p = await call('POST', '/staking/packages', { seriesId: sid, pct: 30, markup: 1.2, events: [{ name: 'NLH', date: '2027-06-20', buyin: 1500, bullets: 1 }] }, A);
      assert.strictEqual(p.status, 201, JSON.stringify(p.json));
      pid = p.json.package.id;
    });
    await test("the other player sees none of it and changes none of it", async () => {
      assert.deepStrictEqual(((await call('GET', '/staking/series', undefined, B)).json || []).length, 0);
      assert.deepStrictEqual(((await call('GET', '/staking/backers', undefined, B)).json || []).length, 0);
      assert.strictEqual((await call('GET', '/staking/packages', undefined, B)).json.packages.length, 0);
      assert.strictEqual((await call('GET', `/staking/series/${sid}/agreements`, undefined, B)).status, 404);
      assert.strictEqual((await call('PUT', `/staking/agreements/${aid}`, { percentage: 50 }, B)).status, 404);
      assert.strictEqual((await call('PUT', `/staking/packages/${pid}`, { closed: true }, B)).status, 404);
      assert.strictEqual((await call('GET', `/staking/series/${sid}/settlement`, undefined, B)).status, 404);
      assert.strictEqual((await call('POST', `/staking/backers/${bid}/page-link`, {}, B)).status, 404);
    });
    await test("the player's backer gets a page with the series on it", async () => {
      const l = await call('POST', `/staking/backers/${bid}/page-link`, {}, A);
      assert.strictEqual(l.status, 200, JSON.stringify(l.json));
      const token = String(l.json.link).split('/b/')[1];
      const page = await fetch(`${base}/api/backer/${token}/series`).then((r) => r.json());
      assert.ok(JSON.stringify(page).includes('WSOP 2027'), JSON.stringify(page).slice(0, 300));
    });
    await test('the standing roster stays the admins\'', async () => {
      assert.strictEqual((await call('GET', '/staking/standing', undefined, A)).status, 403);
      assert.strictEqual((await call('GET', '/staking/standing/backers', undefined, A)).status, 403);
    });
  } finally {
    await srv.stop();
    sc.cleanup();
  }
  done();
})().catch((e) => { console.error(e); process.exit(1); });
