// A card for one session (utils/session-card.js; owner, 2026-11-29, after the Left Pocket comparison): what it says, and
// that with Hide money on it says no money at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cashSessionCard, tournamentCard, ordinal } from '../session-card.js';

const usd = (v) => '$' + Math.abs(Math.round(v)).toLocaleString('en-US');
const f = {
  money: (v) => usd(v),
  signed: (v) => (v > 0 ? '+' : v < 0 ? '-' : '') + usd(v),
  perHour: (v) => '+' + usd(v) + '/h',
  hours: (h) => h + 'h', day: (d) => 'day ' + d, time: (t) => 'time ' + t.slice(11, 16),
};
const session = { net: 720, buy_in: 500, rebuys: 0, cash_out: 1240, hours: 5, game: 'NLH', stakes: '2/5', room: 'Parx', session_date: '2026-11-29',
  started_at: '2026-11-29T20:01:00Z', ended_at: '2026-11-30T01:01:00Z' };
const money = /\$\d/;
const all = (card) => [card.title, card.sub, card.hero.text, card.hero.label, ...card.boxes.flatMap((b) => [b.value, b.label])].join(' | ');

test('a cash session: the net in the win colour, its rate, buy-in, cash out, hours, the swing', () => {
  const c = cashSessionCard(session, [], { ...f, hourly: 144, swing: [{ t: 0, v: 0 }, { t: 1, v: 720 }], band: { color: '#123456', label: 'Parx' } });
  assert.equal(c.hero.text, '+$720');
  assert.equal(c.hero.tone, 1);
  assert.equal(c.hero.label, '+$144/h');
  assert.deepEqual(c.boxes.map((b) => b.value), ['$500', '$1,240', '5h']);
  assert.equal(c.title, 'NLH 2/5');
  assert.equal(c.band.color, '#123456');
  assert.ok(c.swing);
});

test('Hide money: no money anywhere on a cash card, and no swing (its shape is the money\'s)', () => {
  const c = cashSessionCard(session, [], { ...f, hidden: true, hourly: 144, swing: [{ t: 0, v: 0 }, { t: 1, v: 720 }] });
  assert.ok(!money.test(all(c)), all(c));
  assert.equal(c.hero.text, '5h');
  assert.equal(c.swing, null);
});

test('a tournament result: the net, the finish of the field, cost and cash', () => {
  const e = { event_name: 'NLH Deepstack', date: '2026-11-28', buyin: 400, num_entries: 2, cashed: 1, cash_amount: 3100, finish_place: 7, total_entries: 412 };
  const c = tournamentCard(e, f);
  assert.equal(c.hero.text, '+$2,300');
  assert.equal(c.hero.label, '7th of 412');
  assert.deepEqual(c.boxes.map((b) => b.value), ['$800 (2)', '$3,100', '412']);
  const h = tournamentCard(e, { ...f, hidden: true });
  assert.ok(!money.test(all(h)), all(h));
  assert.equal(h.hero.text, '7th of 412');
});

test('ordinals', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st', '111th']);
});
