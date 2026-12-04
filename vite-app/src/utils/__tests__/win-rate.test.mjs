// Is my win rate real? (utils/win-rate.js; docs/catalogues/bankroll-standard 27).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hourlyInterval, roiInterval, simulate, MIN_UNITS } from '../win-rate.js';

const cash = (profit, hours) => ({ kind: 'cash', profit, hours });
const mtt = (profit, cost) => ({ kind: 'tournament', profit, cost });

test('the hourly interval: the point is total profit over total hours, the range holds it, and it narrows with volume', () => {
  const few = [cash(600, 5), cash(-300, 4), cash(200, 6), cash(-150, 3), cash(900, 7), cash(-400, 5)];
  const a = hourlyInterval(few);
  assert.equal(a.point, 850 / 30);
  assert.equal(a.hours, 30);
  assert.equal(a.few, true);
  assert.ok(a.low < a.point && a.point < a.high, JSON.stringify(a));
  const many = Array.from({ length: 20 }, () => few).flat();
  const b = hourlyInterval(many);
  assert.equal(b.few, false);
  assert.ok(b.high - b.low < (a.high - a.low) / 2, 'twenty times the sessions: under half as wide');
  assert.deepEqual(hourlyInterval(few), a, 'seeded: the same results give the same range');
});

test('no cash with hours, no interval; tournaments read ROI the same way', () => {
  assert.equal(hourlyInterval([mtt(-100, 100)]), null);
  const r = roiInterval([mtt(-100, 100), mtt(-100, 100), mtt(900, 100), mtt(-100, 100)]);
  assert.equal(r.point, 1.5);   // +600 on 400
  assert.ok(r.low <= r.point && r.point <= r.high);
  assert.equal(r.n, 4);
  assert.ok(MIN_UNITS > 4 && r.few);
});

test('the simulator: deeper falls further out, a losing record mostly ends below, a winning one less often', () => {
  const winner = [300, -200, 500, -250, 100, -150, 800, -300];   // +100 a session on average
  const s100 = simulate(winner, { horizon: 100 });
  const s500 = simulate(winner, { horizon: 500 });
  assert.ok(s100.median <= s100.p90 && s100.p90 <= s100.p95);
  assert.ok(s500.p95 > s100.p95, 'more sessions, a deeper worst case');
  assert.equal(s100.expected, 100 * 100);
  const loser = winner.map((v) => v - 200);
  assert.ok(simulate(loser, { horizon: 100 }).belowStart > 0.9);
  assert.ok(s100.belowStart < 0.2);
  assert.deepEqual(simulate(winner, { horizon: 100 }), s100);
  assert.equal(simulate([], { horizon: 100 }), null);
});
