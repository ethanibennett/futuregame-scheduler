import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packageMoney, packageView, dateSpan } from '../package-page.js';

// The package the owner sent on 30 Nov: the WPT World Championship's mixed events at Wynn, 20% at 1.1.
const WPT = {
  player: 'Ethan Bennett', series: '2026 WPT World Championship', pct: 20, markup: 1.1, sold: 0, left: 20, closed: false,
  onePct: 129.8, note: null,
  events: [
    { name: 'TORSE', date: '2026-12-13', buyin: 1100, bullets: 2 },
    { name: 'TORSE', date: '2026-12-12', buyin: 600, bullets: 2 },
    { name: 'Mixed Triple Draw', date: '2026-12-14', buyin: 1100, bullets: 2 },
    { name: 'Big O', date: '2026-12-15', buyin: 1100, bullets: 2 },
    { name: 'HORSE', date: '2026-12-16', buyin: 800, bullets: 1 },
    { name: 'Wynn Mixed Championship', date: '2026-12-17', buyin: 1600, bullets: 2 },
  ],
};

test('money to the cent, never one decimal', () => {
  assert.equal(packageMoney(129.8), '$129.80');
  assert.equal(packageMoney(1200), '$1,200');
  assert.equal(packageMoney(649), '$649');
  assert.equal(packageMoney(0.5), '$0.50');
});

test('a date span reads as a player writes one', () => {
  assert.equal(dateSpan('2026-12-12', '2026-12-17'), 'Dec 12 – 17');
  assert.equal(dateSpan('2026-12-30', '2027-01-02'), 'Dec 30 – Jan 2');
  assert.equal(dateSpan('2026-12-12', '2026-12-12'), 'Dec 12');
  assert.equal(dateSpan('', ''), '');
});

test('the offer, its events in date order, and how 1% is priced', () => {
  const v = packageView(WPT);
  assert.equal(v.first, 'Ethan');
  assert.equal(v.subline, '2026 WPT World Championship · Dec 12 – 17');
  assert.deepEqual(v.events.map((e) => e.date), ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']);
  assert.equal(v.total, 11800);
  assert.equal(v.bullets, 11);
  assert.equal(v.mathText, '6 events, 11 buy-ins, $11,800 in all. 1% of that is $118, times the 1.1 markup.');
  assert.equal(v.soldText, 'Nothing sold yet · 20% left');
  assert.equal(v.markupText, '1.1');
  assert.equal(v.open, true);
});

test('sold, sold out, closed and no markup', () => {
  assert.equal(packageView({ ...WPT, sold: 8, left: 12 }).soldText, '8% sold · 12% left');
  const out = packageView({ ...WPT, sold: 20, left: 0 });
  assert.equal(out.soldText, 'All 20% sold');
  assert.equal(out.open, false);
  assert.equal(packageView({ ...WPT, closed: true }).soldText, 'Closed');
  const flat = packageView({ ...WPT, markup: 1, series: null });
  assert.equal(flat.markupText, 'None');
  assert.match(flat.mathText, /with no markup\.$/);
  assert.equal(flat.subline, 'Selling action · Dec 12 – 17');
});
