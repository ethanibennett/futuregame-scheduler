// The monthly bankroll copy (docs/catalogues/bankroll-standard 25; lib/monthly-export.js): a player who turns it on gets
// one email a month with a zip of their own results, sessions and expenses (and no backer links); a player who did not
// gets nothing; the same month is never sent twice.
//
//   npm run test:monthly-export        (ports 5090-5099; a scratch server, then the sender on its database)
'use strict';
const assert = require('assert');
const { createScratch, boot, runner, sqlJs } = require('./helpers/scratch-server');
const monthly = require('../lib/monthly-export');
const { zip } = require('../lib/zip');

(async () => {
  const { test, done } = runner('monthly-export');
  const sc = await createScratch({ prefix: 'fg-monthly-', ports: [5090, 5099] });
  const srv = await boot(sc.dbPath, {}, { ports: [5090, 5099] });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (method, path, body, tok) => {
    const r = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const reg = async (u) => (await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, email: `${u}@x.test`, password: 'monthly-pass-1', realName: u }) })).json()).token;
  let A, B;
  try {
    A = await reg('copyon'); B = await reg('copyoff');
    await test('the switch: off by default, on when asked, read back', async () => {
      assert.deepStrictEqual((await call('GET', '/account/monthly-export', undefined, A)).json, { on: false });
      assert.deepStrictEqual((await call('PUT', '/account/monthly-export', { on: true }, A)).json, { on: true });
      assert.deepStrictEqual((await call('GET', '/account/monthly-export', undefined, A)).json, { on: true });
    });
    await call('POST', '/cash-sessions', { game: 'NLH', stakes: '2/5', buyIn: 500, cashOut: 900, room: 'Parx', startedAt: '2026-11-20T19:00:00Z', endedAt: '2026-11-20T23:00:00Z', date: '2026-11-20' }, A);
    await call('POST', '/bankrolls/transactions', { kind: 'expense', category: 'food', amount: 20, date: '2026-11-20' }, A);
    await call('POST', '/cash-sessions', { game: 'NLH', stakes: '1/3', buyIn: 300, cashOut: 100, room: 'Elsewhere', startedAt: '2026-11-20T19:00:00Z', endedAt: '2026-11-20T23:00:00Z', date: '2026-11-20' }, B);
  } finally { await srv.stop(); }

  const S = await sqlJs();
  const db = new S.Database(require('fs').readFileSync(sc.dbPath));
  const mails = [];
  const deps = { getDb: () => db, saveDatabase: async () => {}, zip, sendMail: async (to, subject, html, dev, attachments) => mails.push({ to, subject, attachments }) };
  await test('the 1st: one email, to the player who turned it on, with a zip of their own records', async () => {
    const n = await monthly.sendDue(deps, { now: new Date('2026-12-01T15:00:00Z') });
    assert.strictEqual(n, 1);
    assert.strictEqual(mails.length, 1);
    assert.strictEqual(mails[0].to, 'copyon@x.test');
    assert.match(mails[0].subject, /2026-12/);
    const z = mails[0].attachments[0];
    assert.strictEqual(z.filename, 'futuregame-bankroll-2026-12.zip');
    // File names sit uncompressed in a zip's headers; the contents are deflated, so they are read from the files.
    const names = z.content.toString('latin1');
    for (const f of ['README.txt', 'cash-sessions.csv', 'bankroll-transactions.csv']) assert.ok(names.includes(f), f);
    assert.ok(!/backers\.csv|standing-agreements\.csv/.test(names), 'no backer files');
    const uid = db.exec("SELECT id FROM users WHERE username = 'copyon'")[0].values[0][0];
    const files = Object.fromEntries(monthly.bankrollFiles(db, uid).map((f) => [f.name, f.data]));
    assert.ok(files['cash-sessions.csv'].includes('Parx'), 'their session');
    assert.ok(!files['cash-sessions.csv'].includes('Elsewhere'), 'nothing of the other player\'s');
    assert.ok(!Object.values(files).some((d) => /public_token/.test(d)), 'no backer links');
  });
  await test('the same month is not sent again; the next month is', async () => {
    assert.strictEqual(await monthly.sendDue(deps, { now: new Date('2026-12-15T15:00:00Z') }), 0);
    assert.strictEqual(await monthly.sendDue(deps, { now: new Date('2027-01-01T15:00:00Z') }), 1);
  });
  await test('the gate: on where RENDER is set, MONTHLY_EXPORT overrides, off elsewhere', async () => {
    assert.strictEqual(monthly.decision({}).on, false);
    assert.strictEqual(monthly.decision({ RENDER: 'x' }).on, true);
    assert.strictEqual(monthly.decision({ RENDER: 'x', MONTHLY_EXPORT: '0' }).on, false);
    assert.strictEqual(monthly.decision({ MONTHLY_EXPORT: '1' }).on, true);
  });
  db.close();
  sc.cleanup();
  done();
})().catch((e) => { console.error(e); process.exit(1); });
