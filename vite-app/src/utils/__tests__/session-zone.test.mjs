// Time zones and midnight (docs/catalogues/bankroll-standard 24): a session's times are typed and drawn on its own zone's
// wall clock; a session past midnight ends the next day; a session across a clock change keeps its real length.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionInstants, localTime, clockIn, instantsFromHours, deviceZone } from '../cash-sessions.js';

const LA = 'America/Los_Angeles', NY = 'America/New_York';

test('7 to 11 PM typed for a Las Vegas session is 7 to 11 PM there, whatever this device\'s zone', () => {
  const r = sessionInstants('2026-11-20', '19:00', '23:00', LA);
  assert.deepEqual(r, { startedAt: '2026-11-21T03:00:00.000Z', endedAt: '2026-11-21T07:00:00.000Z' });
  assert.equal(localTime(r.startedAt, LA), '19:00');
  assert.equal(localTime(r.endedAt, LA), '23:00');
});

test('drawn on its own clock, with the zone named when it is not this device\'s', () => {
  const t = clockIn('2026-11-21T03:00:00.000Z', LA);
  if (deviceZone() === LA) assert.equal(t, '7:00 PM');
  else assert.equal(t, '7:00 PM PST');
  assert.equal(clockIn('2026-11-21T03:00:00.000Z', deviceZone()), new Date('2026-11-21T03:00:00.000Z').toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }));
});

test('past midnight: 10 PM to 4 AM ends the next morning, six hours', () => {
  const r = sessionInstants('2026-11-20', '22:00', '04:00', NY);
  assert.equal((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 36e5, 6);
  assert.equal(r.startedAt, '2026-11-21T03:00:00.000Z');
});

test('across the spring clock change, 1:30 to 3:30 AM is one hour played', () => {
  const r = sessionInstants('2026-03-08', '01:30', '03:30', NY);
  assert.equal((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 36e5, 1);
  assert.equal(r.startedAt, '2026-03-08T06:30:00.000Z');
});

test('by hours: a start and a length on the zone\'s clock', () => {
  const r = instantsFromHours('2026-11-20', '19:00', 4.5, LA);
  assert.deepEqual(r, { startedAt: '2026-11-21T03:00:00.000Z', endedAt: '2026-11-21T07:30:00.000Z' });
});

test('a session from before zones (none given) is on this device\'s clock, as it always was', () => {
  const r = sessionInstants('2026-11-20', '19:00', '23:00');
  assert.equal(new Date(r.startedAt).getHours(), 19);
  assert.equal(localTime(r.startedAt), '19:00');
});
