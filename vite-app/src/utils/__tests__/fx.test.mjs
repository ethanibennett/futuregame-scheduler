// Exchange rates by date in the app (utils/fx.js; docs/catalogues/bankroll-standard 20): withHistory gives the rates
// on(day); convertAmount and convertMoney, given a day, count into USD at that day's rate and on at today's, the
// server's rule; without a day, or without history, nothing changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { location: { origin: 'http://test' } };
// utils.js reads storage as it loads.
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const { withHistory, ratesOn } = await import('../fx.js');
const { convertAmount } = await import('../utils.js');
const { convertMoney } = await import('../home.js');

const history = { days: ['2026-03-06', '2026-03-09'], rates: { EUR: [0.5, 0.8] } };
const rates = () => withHistory({ USD: 1, EUR: 0.9, GBP: 0.75 }, history);

test('on(day): the day, the business day before a weekend, the first before any; never in JSON', () => {
  const r = rates();
  assert.equal(r.on('2026-03-08').EUR, 0.5);
  assert.equal(r.on('2026-03-09').EUR, 0.8);
  assert.equal(r.on('2025-01-01').EUR, 0.5);
  assert.equal(r.on('2026-03-09').GBP, 0.75, 'a currency the history does not have keeps today\'s');
  assert.equal(JSON.stringify(r), '{"USD":1,"EUR":0.9,"GBP":0.75}');
  assert.equal(ratesOn(r, null).EUR, 0.9);
});

test('convertAmount: into USD at the day\'s rate, on at today\'s; no day, today\'s', () => {
  const r = rates();
  assert.equal(convertAmount(100, 'EUR', 'USD', r, '2026-03-06'), 200);
  assert.equal(convertAmount(100, 'EUR', 'USD', r), 100 / 0.9);
  // 100 EUR on Monday = 125 USD, shown in GBP at today's 0.75 = 93.75
  assert.equal(convertAmount(100, 'EUR', 'GBP', r, '2026-03-09'), 93.75);
  assert.equal(convertAmount(100, 'USD', 'EUR', r, '2026-03-06'), 90, 'a USD amount shown in EUR: today\'s rate');
});

test('convertMoney: the same rule; null still when it cannot be done honestly', () => {
  const r = rates();
  assert.equal(convertMoney(100, 'EUR', 'USD', r, '2026-03-06'), 200);
  assert.equal(convertMoney(100, 'EUR', 'USD', null, '2026-03-06'), null);
  assert.equal(convertMoney(100, 'XYZ', 'USD', r, '2026-03-06'), null);
});

test('without history the rates are untouched and every conversion is today\'s', () => {
  const r = withHistory({ USD: 1, EUR: 0.9 }, { days: [], rates: {} });
  assert.equal(typeof r.on, 'undefined');
  assert.equal(convertAmount(90, 'EUR', 'USD', r, '2026-03-06'), 100);
});
