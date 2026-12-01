// A multi-flight event's flights (utils/flights.js), as the feed carries them: each flight a row of its own, with its
// own row id (2026-11-30: no feed event ever showed Compare flights).
import { test } from 'node:test';
import assert from 'node:assert/strict';
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = { location: { origin: 'http://test.local' }, dispatchEvent: () => true };
const { flightsOf } = await import('../flights.js');

const row = (id, event_number, event_name, date, time, venue) => ({ id, event_number, event_name, date, time, venue });
const VEN = 'DeepStack Extravaganza IV 2026', ORL = '2026 Orleans Winter Open';
const venetian = [
  row(1, '26-306255-20261203', 'NLH Flight A', '2026-12-03', '11:10 AM', VEN), row(2, '26-306257-20261203', 'NLH Flight B', '2026-12-03', '5:10 PM', VEN),
  row(3, '26-306259-20261204', 'NLH Flight C', '2026-12-04', '11:10 AM', VEN), row(4, '27-306267-20261203', 'BIG O (1Day)', '2026-12-03', '12:10 PM', VEN),
  row(5, '28-306270-20261205', 'NLH Flight A', '2026-12-05', '11:10 AM', VEN),
];
const orleans = [
  row(11, 'PA-306400-20261214', 'NLH Main Event Flight A', '2026-12-14', '11:00 AM', ORL), row(12, 'PA-306401-20261214', 'NLH Main Event Flight B', '2026-12-14', '5:00 PM', ORL),
  row(13, 'PA-306402-20261215', 'NLH Main Event Flight C', '2026-12-15', '11:00 AM', ORL), row(14, 'PA-306480-20261214', 'NLH Monster Stack Flight A', '2026-12-14', '6:00 PM', ORL),
  row(15, 'PA-306409-20261217', 'NLH Main Event Flight H-Turbo', '2026-12-17', '5:00 PM', ORL),
];

test('flights of one numbered event, each with its own feed id', () => {
  const g = flightsOf(venetian[0], venetian);
  assert.deepEqual(g && g.flights.map((t) => t.id), [1, 2, 3]);
});

test('an unnumbered event matches by its title, and another event of the room stays out', () => {
  const g = flightsOf(orleans[0], orleans);
  assert.deepEqual(g && g.flights.map((t) => t.id), [11, 12, 13, 15]);
  assert.equal(flightsOf(orleans[3], orleans), null);
});

test('a single-day event has no flights', () => {
  assert.equal(flightsOf(venetian[3], venetian), null);
});

test('a turbo flight is a flight, with its letter', async () => {
  const { flightLetter, isDayOne } = await import('../flights.js');
  assert.equal(isDayOne({ event_name: 'NLH Main Event Flight H-Turbo' }), true);
  assert.equal(isDayOne({ event_name: 'NLH Minor Mystery Bounty - Flight G (Turbo)' }), true);
  assert.equal(flightLetter({ event_name: 'NLH Main Event Flight H-Turbo' }), 'H');
});
