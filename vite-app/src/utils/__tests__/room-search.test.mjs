// node --test src/utils/__tests__/room-search.test.mjs   (from vite-app/)
// The hand's Room or event row in the replayer's setup (owner, 2026-12-02: "Room/event row in the setup screen").
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { roomOffers, eventLabel, eventOfTournament, eventOfRoom } = await import('../room-search.js');

const ev = (id, name, date, time, venue, property) => ({ id, event_name: name, date, time, venue, property, timezone: 'America/Los_Angeles' });
const schedule = [
  ev(1, '$800 NLH 1E $1M GTD', '2026-12-01', '11:00 AM', '2026 WPT World Championship', 'Wynn Las Vegas'),
  ev(2, 'NLH Mystery Bounty', '2026-11-28', '12:00 PM', '2026 WSOP Paradise', 'Baha Mar Casino'),
  ev(3, 'Main Event Day 1A', '2026-12-20', '11:00 AM', '2026 WPT World Championship', 'Wynn Las Vegas'),
  ev(4, 'Dinner', '2026-11-30', '7:00 PM', 'Personal', null),
];
const rooms = [['Wynn Las Vegas', 'Las Vegas, NV'], ['Bellagio', 'Las Vegas, NV'], ['Seminole Hard Rock Hollywood', 'Hollywood, FL'],
  ['Hard Rock Tulsa', 'Catoosa, OK'], ['Parx Casino', 'Bensalem, PA'], ['Rivers Casino Philadelphia', 'Philadelphia, PA']];
const now = Date.parse('2026-12-02T20:00:00Z');

test('focused empty: the events of today and before, newest first, never a Personal day or one to come', () => {
  const o = roomOffers({ query: '', events: schedule, rooms, now, today: '2026-12-02' });
  assert.deepEqual(o.map((x) => x.value.tournamentId), [1, 2]);
  const tonight = ev(5, 'NLH Flight F', '2026-12-02', '11:00 PM', '2026 WPT World Championship', 'Wynn Las Vegas');
  assert.deepEqual(roomOffers({ query: '', events: [...schedule, tonight], rooms, now, today: '2026-12-02' }).map((x) => x.value.tournamentId), [5, 1, 2],
    'a flight of today that has not started yet comes first');
  assert.equal(o[0].kind, 'event');
  assert.equal(o[0].label, '$800 NLH 1E $1M GTD · Wynn Las Vegas');
});

test('typed: the player\'s events that match, then rooms by name, then by town', () => {
  const o = roomOffers({ query: 'wynn', events: schedule, rooms, now });
  assert.deepEqual(o.map((x) => x.kind + ':' + (x.value.tournamentId || x.label)), ['event:1', 'room:Wynn Las Vegas']);
  const hr = roomOffers({ query: 'hard rock', events: schedule, rooms, now });
  assert.deepEqual(hr.map((x) => x.label), ['Hard Rock Tulsa', 'Seminole Hard Rock Hollywood'], 'a name that starts with it first');
  const town = roomOffers({ query: 'philadel', events: [], rooms, now });
  assert.deepEqual(town.map((x) => x.label), ['Rivers Casino Philadelphia'], 'the name before the town');
  const bens = roomOffers({ query: 'bensalem', events: [], rooms, now });
  assert.deepEqual(bens.map((x) => x.label), ['Parx Casino'], 'a room found by its town');
  assert.deepEqual(roomOffers({ query: 'p', events: [], rooms, now }), [], 'one letter offers no rooms');
  assert.equal(roomOffers({ query: 'a', events: schedule, rooms, now, limit: 6 }).length <= 6, true);
});

test('rooms the schedule has events at come first, most events first', () => {
  const counted = [['Hard Rock Tulsa', 'Catoosa, OK', 3], ['Seminole Hard Rock Hollywood', 'Hollywood, FL', 157], ['Hard Rock Casino Rockford', 'Rockford, IL', 0], ['Seminole Hard Rock Tampa', 'Tampa, FL', 63]];
  assert.deepEqual(roomOffers({ query: 'hard', events: [], rooms: counted, now }).map((x) => x.label),
    ['Seminole Hard Rock Hollywood', 'Seminole Hard Rock Tampa', 'Hard Rock Tulsa', 'Hard Rock Casino Rockford']);
});

test('accents, case and punctuation are ignored', () => {
  rooms.push(['Casino Gran Vía Madrid', 'Madrid, Spain']);
  assert.deepEqual(roomOffers({ query: 'gran via', events: [], rooms, now }).map((x) => x.label), ['Casino Gran Vía Madrid']);
});

test('a pick is the hand\'s event: an event with its room\'s own name, a room alone', () => {
  const e = eventOfTournament(schedule[0]);
  assert.equal(e.tournamentId, 1);
  assert.equal(e.property, 'Wynn Las Vegas');
  assert.equal(e.venue, '2026 WPT World Championship');
  assert.equal(e.date, '2026-12-01');
  assert.deepEqual(eventOfRoom('Parx Casino'), { room: 'Parx Casino', property: 'Parx Casino' });
  assert.equal(eventLabel(eventOfRoom('Parx Casino')), 'Parx Casino');
  assert.equal(eventLabel(null), '');
  assert.equal(eventLabel({ room: 'Wynn Las Vegas', venue: '2026 WPT World Championship' }), 'Wynn Las Vegas', 'a link\'s room, no title');
});

test('where a typed or said hand was played (quick add): the first offer for the words, else the words as a room', async () => {
  const { placeEvent } = await import('../room-search.js');
  assert.equal(placeEvent('the Wynn', { events: schedule, rooms, now }).tournamentId, 1, 'the player\'s event there first');
  assert.deepEqual(placeEvent('at the Bellagio.', { events: schedule, rooms, now }), eventOfRoom('Bellagio'));
  assert.deepEqual(placeEvent('Parx', { events: [], rooms, now }), eventOfRoom('Parx Casino'), 'the room\'s own name');
  assert.deepEqual(placeEvent('Lucky Chances', { events: schedule, rooms, now }), eventOfRoom('Lucky Chances'), 'a room the list does not know, as said');
  assert.equal(placeEvent('  ', { events: schedule, rooms, now }), null);
  assert.equal(placeEvent(null, {}), null);
});
