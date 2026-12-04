// The Overview's calendar (utils/bankroll-calendar.js; docs/catalogues/bankroll-standard 28).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayNets, monthGrid, monthSpan, openingMonth, shiftMonth, cellMoney, monthTitle, shortDay, yearGrid, monthShort } from '../bankroll-calendar.js';

const E = (date, amount, source = 'tournaments', kind) => ({ date, amount_display: amount, source, kind });
const entries = [
  E('2026-11-03', 500, 'cash-sessions'),
  E('2026-11-03', -200),
  E('2026-11-10', -1200),
  E('2026-11-14', 0, 'cash-sessions'),
  E('2026-11-20', 4000),
  E('2026-11-21', 300, 'transactions'),          // an expense or income: not a played day
  E('2026-11-22', 1000, 'adjustments', 'deposit'), // a move: not a played day
  E('2026-12-02', 150, 'cash-sessions'),
];

test('a day sums its tournaments and cash sessions only', () => {
  const days = dayNets(entries);
  assert.deepEqual([...days.keys()].sort(), ['2026-11-03', '2026-11-10', '2026-11-14', '2026-11-20', '2026-12-02']);
  assert.equal(days.get('2026-11-03').net, 300);
  assert.equal(days.get('2026-11-03').n, 2);
});

test('November 2026: Sunday first, five weeks, the sums and the levels', () => {
  const g = monthGrid('2026-11', dayNets(entries));
  assert.equal(g.weeks.length, 5); // 1 Nov 2026 is a Sunday; 30 days
  assert.equal(g.weeks[0][0].date, '2026-11-01');
  assert.ok(g.weeks.every((w) => w.length === 7));
  assert.deepEqual([g.total, g.played, g.up, g.down, g.even], [3100, 4, 2, 1, 1]);
  assert.equal(g.best.date, '2026-11-20');
  assert.equal(g.worst.date, '2026-11-10');
  const cell = (d) => g.weeks.flat().find((c) => c.date === d);
  assert.equal(cell('2026-11-20').level, 4);   // the month's largest swing
  assert.equal(cell('2026-11-10').level, 2);   // 1,200 of 4,000
  assert.equal(cell('2026-11-03').level, 1);   // 300 of 4,000
  assert.equal(cell('2026-11-14').level, 0);   // played, even
  assert.equal(cell('2026-11-14').played, true);
  assert.equal(cell('2026-11-21').played, false);
});

test('a month that starts late in the week pads before and after', () => {
  const g = monthGrid('2027-01', new Map()); // 1 Jan 2027 is a Friday; 31 days
  assert.equal(g.weeks.length, 6);
  assert.equal(g.weeks[0].filter((c) => !c.inMonth).length, 5);
  assert.equal(g.weeks[0][5].date, '2027-01-01');
  assert.equal(g.played, 0);
});

test('the months: from the first played to today or the last played; it opens on the latest played', () => {
  const days = dayNets(entries);
  assert.deepEqual(monthSpan(days, '2026-12-04'), { first: '2026-11', last: '2026-12' });
  assert.deepEqual(monthSpan(new Map(), '2026-12-04'), { first: '2026-12', last: '2026-12' });
  assert.equal(openingMonth(days, '2026-12-04'), '2026-12');
  assert.equal(openingMonth(days, '2026-11-30'), '2026-11');
  assert.equal(openingMonth(new Map(), '2026-12-04'), '2026-12');
});

test('month arithmetic crosses years', () => {
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-05', -17), '2024-12');
});

test("a day's figure fits its cell", () => {
  assert.equal(cellMoney(40), '+$40');
  assert.equal(cellMoney(-1234), '−$1.2K');
  assert.equal(cellMoney(1000), '+$1K');
  assert.equal(cellMoney(12345), '+$12K');
  assert.equal(cellMoney(999700), '+$1M');
  assert.equal(cellMoney(1500000), '+$1.5M');
  assert.equal(cellMoney(0), '$0');
  assert.equal(cellMoney(250, { symbol: '€', pos: 'suf' }), '+250 €');
  assert.equal(monthTitle('2026-12'), 'December 2026');
  assert.equal(shortDay('2026-11-27'), 'Nov 27');
});

test("the year: twelve months on the year's scale, and its sums", () => {
  const days = dayNets(entries);
  const y = yearGrid(2026, days);
  assert.equal(y.months.length, 12);
  assert.deepEqual([y.total, y.played, y.up, y.down, y.even], [3250, 5, 3, 1, 1]);
  const cell = (k, d) => y.months[k].weeks.flat().find((c) => c.date === d);
  assert.equal(cell(10, '2026-11-20').level, 4);
  assert.equal(cell(11, '2026-12-02').level, 1); // 150 of the year's 4,000, though December's biggest
  assert.equal(monthGrid('2026-12', days).weeks.flat().find((c) => c.date === '2026-12-02').level, 4);
  assert.equal(monthShort('2026-12'), 'Dec');
});
