import test from 'node:test';
import assert from 'node:assert/strict';
import { tripRuns, tripBreaks, homeTravelDays } from '../trip-runs.js';

// Rooms and where they are (the Orleans, Wynn and Green Valley Ranch in and around Las Vegas; Seminole Hard Rock in
// Hollywood FL; Borgata in Atlantic City; Parx outside Philadelphia).
const AT = {
  Orleans: { lat: 36.1027, lng: -115.2013 },
  Wynn: { lat: 36.1265, lng: -115.1658 },
  GVR: { lat: 36.0110, lng: -115.0636 },
  Seminole: { lat: 26.0516, lng: -80.2109 },
  Borgata: { lat: 39.3785, lng: -74.4349 },
  Parx: { lat: 40.1158, lng: -74.9513 },
};
const opts = { dateOf: (t) => t.d, placeOf: (t) => t.venue, coordsOf: (t) => AT[t.venue] || null, isOnline: (t) => !!t.online };
const ev = (id, d, venue, extra) => ({ id, d, venue, event_name: 'NLH', ...extra });
const travel = (id, d) => ({ id, d, venue: 'Personal', event_name: 'Travel Day' });
const dayOff = (id, d) => ({ id, d, venue: 'Personal', event_name: 'Day Off' });

test('a Vegas trip is every room in Vegas, to the Travel Day home (owner, 2026-11-19)', () => {
  const list = [travel(1, '2026-12-11'), ev(2, '2026-12-11', 'Orleans'), ev(3, '2026-12-12', 'Wynn'), dayOff(4, '2026-12-13'),
    ev(5, '2026-12-14', 'GVR'), ev(6, '2026-12-15', 'Orleans'), travel(7, '2026-12-16'), ev(8, '2026-12-18', 'Parx')];
  const t = tripRuns(list, '2026-11-19', opts).get(1);
  assert.deepEqual(t.events.map((e) => e.id), [2, 3, 5, 6]);
  assert.equal(t.start, '2026-12-11');
  assert.equal(t.end, '2026-12-16');
  assert.equal(t.homeDay, '2026-12-16');
  assert.equal(t.nights, 5);
  assert.deepEqual(t.rooms, ['Orleans', 'Wynn', 'GVR']);
});

test('the Travel Day home opens a trip only for two events or more near home (owner, 2026-11-19)', () => {
  const vegas = [travel(1, '2026-12-11'), ev(2, '2026-12-11', 'Orleans'), ev(3, '2026-12-12', 'Wynn'), travel(4, '2026-12-14')];
  const one = tripRuns([...vegas, ev(5, '2026-12-16', 'Borgata'), ev(6, '2026-12-17', 'Borgata', { is_restart: 1 })], '2026-11-19', opts);
  assert.equal(one.get(1).end, '2026-12-14');
  assert.equal(one.has(4), false, 'one event and its restart after landing: no trip');
  const series = tripRuns([...vegas, ev(5, '2026-12-16', 'Borgata'), ev(6, '2026-12-18', 'Borgata')], '2026-11-19', opts);
  assert.deepEqual(series.get(4).events.map((e) => e.id), [5, 6]);
  // Already in Vegas (the Travel Day out has passed): the way home is still the way home.
  assert.equal(tripRuns([...vegas, ev(5, '2026-12-16', 'Borgata')], '2026-12-12', opts).has(4), false);
  assert.equal(tripRuns([...vegas, ev(5, '2026-12-16', 'Borgata')], '2026-12-12', opts).has(1), false);
  // A Travel Day out with nothing before it is not a way home: one event is a trip.
  assert.deepEqual(tripRuns([travel(1, '2026-12-11'), ev(2, '2026-12-12', 'Borgata')], '2026-11-19', opts).get(1).events.map((e) => e.id), [2]);
});

test('an event placed somewhere else ends the trip', () => {
  const list = [travel(1, '2026-11-17'), ev(2, '2026-11-18', 'Seminole'), dayOff(3, '2026-11-19'), ev(4, '2026-11-20', 'Seminole'),
    ev(5, '2026-12-02', 'Borgata'), ev(6, '2027-03-25', 'Seminole')];
  const t = tripRuns(list, '2026-11-13', opts).get(1);
  assert.deepEqual(t.events.map((e) => e.id), [2, 4]);
  assert.equal(t.end, '2026-11-20');
  assert.equal(t.homeDay, null);
  assert.equal(t.nights, 4);
  assert.equal(t.room, 'Seminole');
});

test('Atlantic City and Philadelphia are two places', () => {
  const list = [travel(1, '2026-11-17'), ev(2, '2026-11-18', 'Borgata'), ev(3, '2026-11-19', 'Parx')];
  assert.deepEqual(tripRuns(list, '2026-11-13', opts).get(1).events.map((e) => e.id), [2]);
});

test('online events are neither in the trip nor end it; a room with no coordinates stays in', () => {
  const list = [travel(1, '2026-12-11'), ev(2, '2026-12-11', 'Orleans'), ev(3, '2026-12-11', 'WSOP.com', { online: true }),
    ev(4, '2026-12-12', 'Home game'), ev(5, '2026-12-13', 'Wynn')];
  assert.deepEqual(tripRuns(list, '2026-11-19', opts).get(1).events.map((e) => e.id), [2, 4, 5]);
});

test('a gap of more than a week ends the trip, and a Travel Day after it is not the way home', () => {
  const list = [travel(1, '2026-11-17'), ev(2, '2026-11-18', 'Seminole'), ev(3, '2026-11-25', 'Seminole'), ev(4, '2026-12-10', 'Seminole'),
    travel(5, '2026-12-11')];
  const t = tripRuns(list, '2026-11-13', opts).get(1);
  assert.deepEqual(t.events.map((e) => e.id), [2, 3]);
  assert.equal(t.end, '2026-11-25');
});

test('the next Travel Day ends it, and a past one opens none', () => {
  const list = [travel(1, '2026-11-01'), ev(2, '2026-11-02', 'Orleans'), travel(3, '2026-11-17'), ev(4, '2026-11-18', 'Wynn'), travel(5, '2026-11-19'), ev(6, '2026-11-20', 'Wynn')];
  const runs = tripRuns([...list, ev(7, '2026-11-21', 'Wynn')], '2026-11-13', opts);
  assert.equal(runs.has(1), false);
  assert.deepEqual(runs.get(3).events.map((e) => e.id), [4]);
  assert.equal(runs.get(3).end, '2026-11-19');
  assert.deepEqual(runs.get(5).events.map((e) => e.id), [6, 7]);
});

// My Schedule's blocks (owner, 2026-11-29: "When there are a few days and a different city between events in my
// schedule, make sure there is a gap and put the first day/travel day/summary on the left side").
const day = (date, ...items) => ({ date, items });
const bopts = { coordsOf: opts.coordsOf, isOnline: opts.isOnline };

test('a new block starts where the events move to another city days later', () => {
  const days = [day('2026-11-14', ev(1, '2026-11-14', 'Borgata')),
    day('2026-12-11', travel(2, '2026-12-11'), ev(3, '2026-12-11', 'Orleans')),
    day('2026-12-12', ev(4, '2026-12-12', 'Wynn')),
    day('2026-12-14', ev(5, '2026-12-14', 'GVR'))];
  assert.deepEqual([...tripBreaks(days, bopts)], ['2026-12-11'], 'Vegas after Atlantic City; Vegas rooms days apart are one block');
});

test('a Travel Day out goes with the block it opens; a Travel Day home stays with the trip', () => {
  const days = [day('2026-12-11', ev(1, '2026-12-11', 'Orleans')), day('2026-12-15', ev(2, '2026-12-15', 'Wynn')),
    day('2026-12-16', travel(3, '2026-12-16')),
    day('2027-01-04', travel(4, '2027-01-04')), day('2027-01-05', ev(5, '2027-01-05', 'Seminole'))];
  assert.deepEqual([...tripBreaks(days, bopts)], ['2027-01-04']);
});

test('no block for a move the next day, for the same city, or for a room with no coordinates', () => {
  assert.equal(tripBreaks([day('2026-12-11', ev(1, '2026-12-11', 'Orleans')), day('2026-12-12', ev(2, '2026-12-12', 'Parx'))], bopts).size, 0, 'the next day');
  assert.equal(tripBreaks([day('2026-12-01', ev(1, '2026-12-01', 'Orleans')), day('2026-12-09', ev(2, '2026-12-09', 'Wynn'))], bopts).size, 0, 'the same city');
  assert.equal(tripBreaks([day('2026-12-01', ev(1, '2026-12-01', 'Orleans')), day('2026-12-09', ev(2, '2026-12-09', 'Nowhere'))], bopts).size, 0, 'no coordinates');
  assert.equal(tripBreaks([day('2026-12-01', ev(1, '2026-12-01', 'Orleans')), day('2026-12-09', ev(2, '2026-12-09', 'Seminole', { online: true }))], bopts).size, 0, 'online');
});

// A Travel Day after each series away from home (owner, 2026-11-29). Home is Philadelphia.
const PHL = { lat: 39.9526, lng: -75.1652 };
const hopts = { ...opts, home: PHL, todayIso: '2026-11-29' };

test('a series away from home gets a Travel Day the day after its last event', () => {
  const list = [ev(1, '2026-12-06', 'Parx'), travel(2, '2026-12-11'), ev(3, '2026-12-11', 'Orleans'), ev(4, '2026-12-14', 'Wynn'),
    ev(5, '2026-12-18', 'GVR'), ev(6, '2027-01-03', 'Parx')];
  assert.deepEqual(homeTravelDays(list, hopts).map((x) => x.date), ['2026-12-19']);
});

test('none where a Travel Day already follows the series, or for a series near home', () => {
  const vegas = [travel(1, '2026-12-11'), ev(2, '2026-12-11', 'Orleans'), ev(3, '2026-12-14', 'Wynn')];
  assert.equal(homeTravelDays([...vegas, travel(4, '2026-12-15')], hopts).length, 0, 'the day after');
  assert.equal(homeTravelDays([...vegas, travel(4, '2026-12-14')], hopts).length, 0, 'home the night of the last event');
  assert.equal(homeTravelDays([...vegas, travel(4, '2026-12-20'), ev(5, '2026-12-21', 'Seminole')], hopts).length, 1,
    'the Travel Day on to Florida is after Vegas; Florida itself still needs one');
  // Atlantic City is 55 miles from Philadelphia: near home.
  assert.equal(homeTravelDays([ev(1, '2026-12-06', 'Borgata'), ev(2, '2026-12-07', 'Borgata')], hopts).length, 0);
});

test('each away series gets its own; past series and no home get none', () => {
  const list = [ev(1, '2026-12-11', 'Orleans'), ev(2, '2026-12-14', 'Wynn'), ev(3, '2026-12-17', 'Seminole'), ev(4, '2026-12-19', 'Seminole')];
  assert.deepEqual(homeTravelDays(list, hopts).map((x) => x.date), ['2026-12-15', '2026-12-20']);
  assert.equal(homeTravelDays(list, { ...hopts, todayIso: '2026-12-25' }).length, 0, 'over');
  assert.equal(homeTravelDays(list, { ...hopts, home: null }).length, 0, 'no home');
  // A one-day series: a Travel Day on its day is the way there, not home.
  assert.deepEqual(homeTravelDays([travel(1, '2026-12-11'), ev(2, '2026-12-11', 'Orleans')], hopts).map((x) => x.date), ['2026-12-12']);
  // The key names the series, so it is added once.
  assert.equal(homeTravelDays(list, hopts)[0].key, '2026-12-11|2026-12-14|Orleans');
});

// Where a trip's summary stands (owner, 2026-11-29: "this summary is in the wrong place").
test('a Travel Day a month before the events opens no trip; a Travel Day home is not a trip to the next series', () => {
  const list = [travel(1, '2026-12-10'), ev(2, '2026-12-11', 'Orleans'), ev(3, '2026-12-17', 'Wynn'), travel(4, '2026-12-18'),
    ev(5, '2027-01-17', 'Seminole'), ev(6, '2027-01-18', 'Seminole')];
  const trips = tripRuns(list, '2026-11-29', opts);
  assert.equal(trips.get(1).end, '2026-12-18', 'Vegas runs to the Travel Day home');
  assert.equal(trips.has(4), false, 'the Dec 18 Travel Day does not open the January series');
});

test('an away series with no Travel Day before it has its trip above its first event', () => {
  const list = [travel(1, '2026-12-10'), ev(2, '2026-12-11', 'Orleans'), travel(4, '2026-12-18'),
    ev(5, '2027-01-17', 'Seminole'), ev(6, '2027-01-24', 'Seminole'), travel(7, '2027-01-26'), ev(8, '2027-02-02', 'Parx')];
  const trips = tripRuns(list, '2026-11-29', { ...opts, home: PHL });
  const fl = trips.get(5);
  assert.ok(fl, 'keyed by the first event');
  assert.equal(fl.key, 'e5');
  assert.deepEqual(fl.events.map((e) => e.id), [5, 6]);
  assert.equal(fl.end, '2027-01-26', 'to the Travel Day home');
  assert.equal(fl.nights, 9);
  assert.equal(trips.get(1).key, 1, 'a Travel Day trip keeps its own key');
  assert.equal(trips.has(8), false, 'home is no trip');
  assert.equal(tripRuns(list, '2026-11-29', opts).has(5), false, 'with no home, none');
});
