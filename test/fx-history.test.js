// Exchange rates by date (docs/catalogues/bankroll-standard 20; lib/fx-history.js): the ECB history as rates.on(day),
// a dated conversion at its own day's rate, the ledger booking a EUR result into a USD bankroll at that day's rate and
// showing it at today's, the backfill storing what the service answers, and a player's history holding only what their
// records need.
//
//   npm run test:fx-history        (no server; sql.js in memory; the rate service is stubbed)
'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const fx = require('../lib/fx-history');
const { convert, nativeCurrency } = require('../lib/analytics');
const ledger = require('../lib/bankroll-ledger');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n       ') : e}`); }
}

(async () => {
  const SQL = await require(path.join(ROOT, 'node_modules', 'sql.js'))();
  const db = new SQL.Database();
  fx.migrate(db);
  // What the service answers: two business days, a Friday and a Monday.
  const answer = { rates: { '2026-03-06': { EUR: 0.5, GBP: 0.4 }, '2026-03-09': { EUR: 0.8, GBP: 0.6 } } };
  let asked = null;
  const fetchImpl = async (url) => { asked = url; return { ok: true, json: async () => answer }; };

  await test('backfill: fetches from 2018 the first time, stores every day, loads it', async () => {
    const n = await fx.backfill(db, { currencies: ['USD', 'EUR', 'GBP'], fetchImpl });
    assert.strictEqual(n, 2);
    assert.match(asked, /\/2018-01-01\.\.\?from=USD&to=EUR,GBP$/);
    assert.strictEqual(fx.daysHeld(), 2);
  });
  await test('backfill again: asks only from the day after the last held', async () => {
    answer.rates = { '2026-03-09': { EUR: 0.8, GBP: 0.6 } };
    const n = await fx.backfill(db, { currencies: ['USD', 'EUR'], fetchImpl });
    assert.match(asked, /\/2026-03-10\.\.\?/);
    assert.strictEqual(n, 0);
  });
  await test('ratesOn: the day itself, the business day before a weekend, the first day before any, null with none', async () => {
    assert.strictEqual(fx.ratesOn('2026-03-06').EUR, 0.5);
    assert.strictEqual(fx.ratesOn('2026-03-08').EUR, 0.5, 'a Sunday takes Friday');
    assert.strictEqual(fx.ratesOn('2026-03-09').EUR, 0.8);
    assert.strictEqual(fx.ratesOn('2026-04-01').EUR, 0.8, 'after the last day held, the last');
    assert.strictEqual(fx.ratesOn('2019-01-01').EUR, 0.5, 'before the first, the first');
    assert.strictEqual(fx.ratesOn('not a day'), null);
  });
  await test('attach: on(day) is there and never in JSON; convert uses it only when given a day', async () => {
    const now = fx.attach({ USD: 1, EUR: 0.9, GBP: 0.75 });
    assert.strictEqual(typeof now.on, 'function');
    assert.strictEqual(JSON.stringify(now), '{"USD":1,"EUR":0.9,"GBP":0.75}');
    assert.strictEqual(convert(100, 'EUR', 'USD', now), 100 / 0.9, 'no day: today');
    assert.strictEqual(convert(100, 'EUR', 'USD', now, '2026-03-06'), 200, 'Friday: 100 EUR at 0.5 = 200 USD');
    assert.strictEqual(convert(100, 'EUR', 'USD', now, '2026-03-09'), 125, 'Monday: at 0.8 = 125 USD');
  });
  await test('ledger: a EUR result enters a USD bankroll at its day\'s rate; the EUR view shows the books at today\'s', async () => {
    const rates = fx.attach({ USD: 1, EUR: 0.9 });
    const entries = [
      { source: 'tournaments', kind: 'tournament', date: '2026-03-06', ts: null, amount: 100, currency: 'EUR', bankroll_id: null, ref: { table: 't', id: 1 } },
      { source: 'tournaments', kind: 'tournament', date: '2026-03-09', ts: null, amount: 100, currency: 'EUR', bankroll_id: null, ref: { table: 't', id: 2 } },
    ];
    const list = [{ id: 'main', name: 'Main', currency: 'USD', starting_balance: 0 }];
    const usd = ledger.runningBalances(entries, { bankrollList: list, currency: 'USD', rates });
    assert.deepStrictEqual(usd.entries.map((e) => e.amount_bankroll), [200, 125]);
    assert.strictEqual(usd.closing.per.main.balance, 325);
    const eur = ledger.runningBalances(entries, { bankrollList: list, currency: 'EUR', rates });
    assert.strictEqual(eur.closing.per.main.balance_display, 292.5, 'the 325 USD held, at today\'s 0.9');
  });
  await test('historyFor: only the currencies a player used, from their first day; nothing for a USD-only player', async () => {
    db.run('CREATE TABLE tournaments (id INTEGER PRIMARY KEY, venue TEXT, currency TEXT, date TEXT)');
    db.run('CREATE TABLE tracking_entries (id INTEGER PRIMARY KEY, user_id INTEGER, tournament_id INTEGER)');
    db.run('CREATE TABLE cash_sessions (id INTEGER PRIMARY KEY, user_id INTEGER, currency TEXT, session_date TEXT)');
    db.run("INSERT INTO tournaments VALUES (1, 'Personal', 'GBP', '2026-03-09'), (2, 'Some Room', NULL, '2026-03-06')");
    db.run('INSERT INTO tracking_entries VALUES (1, 7, 1), (2, 8, 2)');
    db.run("INSERT INTO cash_sessions VALUES (1, 7, 'EUR', '2026-03-08')");
    const h = fx.historyFor(db, 7, nativeCurrency);
    assert.deepStrictEqual(Object.keys(h.rates).sort(), ['EUR', 'GBP']);
    assert.deepStrictEqual(h.days, ['2026-03-06', '2026-03-09'], 'from the business day before the first record');
    assert.deepStrictEqual(h.rates.EUR, [0.5, 0.8]);
    assert.deepStrictEqual(fx.historyFor(db, 8, nativeCurrency), { days: [], rates: {} });
  });

  console.log(`\nfx-history - ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
