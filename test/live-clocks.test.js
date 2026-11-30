// lib/live-clocks.js: the pure halves, replayed against payloads captured 2026-09-29.
// Bravo: mtt-series-watcher fixtures/bravo/jcin-clocks.json (copied inline, no player data).
// PokerAtlas: mtt-series-watcher fixtures/pokeratlas-clock/instance-reply-prestart.json.
'use strict';
const assert = require('assert');
const {
  normalizeBravoClock, normalizePaClock, matchBravoClock, pickBravoCasino, eventNumberOf,
} = require('../lib/live-clocks');

let passed = 0;
const eq = (label, a, b) => { assert.deepStrictEqual(a, b, label); passed++; };

const plo = {
  Ante: '3000', AverageChips: '221250', BigBlind: '3000', ClockState: 'R', LevelCurrent: '12',
  LevelRemainingSecs: '586', LevelTotalSecs: '1800', LevelType: 'B', MinsToBreak: '0',
  NextAnte: '4000', NextBlinds: '2,000 - 4,000', NumEntrants: '59', NumRemaining: '8', NumPaid: '0', NumUnpaid: '6',
  PrizePool: '14160', ShowAverageChips: 'True', ShowPrizePool: 'True', SmallBlind: '1500',
  TName: '2026 HRFC Event #06 PLO 10K', WebTime: '2026-09-29T22:10:03.211622', casinoID: 'JCIN',
};
const mini = {
  ...plo, Ante: '500', AverageChips: '44000', BigBlind: '500', LevelCurrent: '4',
  LevelRemainingSecs: '295', LevelType: 'A', MinsToBreak: '5', NextBlinds: '300 - 600',
  NumEntrants: '22', NumRemaining: '20', PrizePool: '9130', ShowPrizePool: 'False',
  SmallBlind: '300', TName: '2026 HRFC Event #04 Mini Main 100K',
};

// ── Bravo normalise ──
const at = Date.parse('2026-09-29T22:10:13.211Z'); // 10 s after the venue's report
const n = normalizeBravoClock(plo, at);
eq('level', n.level, 12);
eq('blinds and ante', [n.sb, n.bb, n.ante], [1500, 3000, 3000]);
eq('remaining ages from the venue report while running', Math.round(n.remainingSecs), 576);
eq('"B" is a break', n.onBreak, true);
eq('field', [n.entries, n.playersLeft, n.avgStack], [59, 8, 221250]);
eq('shown prize pool', n.prizePool, 14160);
eq('a hidden prize pool stays hidden', normalizeBravoClock(mini, at).prizePool, null);
eq('places paid: those paid out and those to come', normalizeBravoClock(plo, at).placesPaid, 6);
eq('places paid: none reported is null', normalizeBravoClock({ ...plo, NumPaid: undefined, NumUnpaid: undefined }, at).placesPaid, null);
eq('a paused clock does not age', normalizeBravoClock({ ...plo, ClockState: 'P' }, at).remainingSecs, 586);
eq('junk is null', normalizeBravoClock({}, at), null);

// ── Bravo match ──
const clocks = [plo, mini];
eq('feed number "6-…" finds Event #06', matchBravoClock({ event_number: '6-293602-20260929', event_name: 'PLO' }, clocks)?.TName, plo.TName);
eq('a flight finds its event', matchBravoClock({ event_number: '4-293600-20260929', event_name: 'NLH Mini Main Event - Flight C' }, clocks)?.TName, mini.TName);
eq('an unnumbered satellite takes no series clock',
  matchBravoClock({ event_number: 'PA-293614-20260929', event_name: 'NLH Main Event Satellite (3 seats)' }, clocks), null);
eq('a numbered event with no running clock gets none',
  matchBravoClock({ event_number: '9-1-20260929', event_name: 'PLO' }, clocks), null);
eq('an unnumbered daily matches an unnumbered clock by name',
  matchBravoClock({ event_number: 'PA-1-20260929', event_name: '$140 NL Holdem' }, [{ ...mini, TName: 'Tuesday $140 NL Holdem' }])?.TName,
  'Tuesday $140 NL Holdem');
eq('two equally-good name matches are not guessed',
  matchBravoClock({ event_number: '', event_name: 'NLH' }, [{ ...mini, TName: 'NLH Turbo' }, { ...mini, TName: 'NLH Deep' }]), null);
eq('event numbers', [eventNumberOf('2026 HRFC Event #06 PLO'), eventNumberOf('6-2936', { leading: true }), eventNumberOf('PA-1', { leading: true })], [6, 6, null]);

// ── roster ──
const roster = [
  { casinoID: 'JCIN', description: 'Hard Rock Casino Cincinnati', distance: 0.5 },
  { casinoID: 'XXXX', description: 'Somewhere Else', distance: 0.2 },
];
eq('the named room wins over a nearer one', pickBravoCasino(roster, 'Hard Rock Casino Cincinnati')?.casinoID, 'JCIN');
eq('otherwise the nearest within a mile', pickBravoCasino(roster, null)?.casinoID, 'XXXX');
eq('nothing close is nothing', pickBravoCasino([{ casinoID: 'FAR', description: 'x', distance: 2.5 }], null), null);

// ── PokerAtlas ──
const pre = {
  Name: 'Tuesday $100+$25+$25 Progressive', Status: 0, CurrentLevel: null, RemainingTime: null,
  LevelEndDateTime: null, ServerTime: '2026-09-29T22:14:32.7320084Z', Entries: 1,
  EntriesRemaining: 1, ChipsAverage: 20000, TotalPrizePool: 75, RegistrationEndTime: '2026-09-30T00:45:00Z',
};
const p = normalizePaClock(pre, Date.parse('2026-09-29T22:15:00Z'));
eq('before the start it is not started', p.state, 'not-started');
eq('with no remaining time', p.remainingSecs, null);
eq('registration end is exact', p.regEndsAt, '2026-09-30T00:45:00.000Z');
eq('the clock own start', normalizePaClock({ ...pre, StartTime: '2026-09-29T23:15:00Z' }).startsAt, '2026-09-29T23:15:00.000Z');
// The running shape seen at Wind Creek 2026-09-29 23:16Z: Status 1, CurrentLevel/RemainingTime
// still null, the level in LevelLevel, and every instant on a venue clock 2m11.7s fast — corrected
// by the envelope's true-clock `Updated` (here the pre-start pair: 22:12:21.038 true vs 22:14:32.732).
const running = { ...pre, Status: 1, CurrentLevel: null, RemainingTime: null, LevelLevel: 2, LevelName: 'Level 2',
  LevelSmallBlind: 100, LevelBigBlind: 200, LevelAnte: null, LevelDuration: '00:20:00',
  ServerTime: '2026-09-29T22:14:32.732Z', LevelEndDateTime: '2026-09-29T22:30:00Z',
  RegistrationEndTime: '2026-09-29T23:40:00Z', NextSmallBlind10K: '200', NextBigBlind10K: '400', Entries: 40, EntriesRemaining: 39 };
const run = normalizePaClock(running, Date.parse('2026-09-29T22:20:00Z'), '2026-09-29T22:12:21.038Z');
eq('running: state, level from LevelLevel, blinds', [run.state, run.level, run.sb, run.bb, run.ante], ['running', 2, 100, 200, null]);
eq('running: remaining corrected for the venue clock (not 600 s)', Math.round(run.remainingSecs), 468);
eq('running: registration end corrected too', run.regEndsAt, '2026-09-29T23:37:48.306Z');
eq('running: level length', run.levelSecs, 1200);
eq('running: next blinds', run.nextBlinds, '200 - 400');
eq('running: field', [run.entries, run.playersLeft], [40, 39]);
eq('running: places paid', normalizePaClock({ ...running, PlacesPaid: 5 }, Date.parse('2026-09-29T22:20:00Z')).placesPaid, 5);
eq('no Updated means no correction', Math.round(normalizePaClock(running, Date.parse('2026-09-29T22:20:00Z')).remainingSecs), 600);
eq('level from LevelName when LevelLevel is absent', normalizePaClock({ ...running, LevelLevel: null }, Date.parse('2026-09-29T22:20:00Z')).level, 2);

console.log(`live-clocks.test.js — ${passed} assertions passed`);

// ── Flights (2026-10-15): one event number, two flights; the event's start tells them apart ──
{
  const at = Date.parse('2026-10-15T17:08:00Z');                 // 13:08 ET
  const morning = { TName: 'Lions of the East', ClockState: 'R', LevelCurrent: '6', LevelTotalSecs: '1800', LevelRemainingSecs: '1799', WebTime: '2026-10-15T17:07:32' };
  const am = Date.parse('2026-10-15T14:15:00Z'), pm = Date.parse('2026-10-15T21:15:00Z');   // 10:15 AM / 5:15 PM ET
  const ev = { event_number: 'PA-1-20261015', event_name: 'NLH Lions of the East - Flight C' };
  eq('the morning flight keeps its running clock', matchBravoClock(ev, [morning], { startMs: am, now: at })?.TName, 'Lions of the East');
  eq('the evening flight, hours before its start, gets none', matchBravoClock(ev, [morning], { startMs: pm, now: at }), null);
  // 18:30 ET: both flights running, the morning one at level 17, the evening one at level 3.
  const later = Date.parse('2026-10-15T22:30:00Z');
  const am17 = { ...morning, LevelCurrent: '17', WebTime: '2026-10-15T22:29:50' };
  const pm3 = { ...morning, LevelCurrent: '3', LevelRemainingSecs: '900', WebTime: '2026-10-15T22:29:50' };
  eq('two flights running: the evening one takes the younger clock', matchBravoClock(ev, [am17, pm3], { startMs: pm, now: later })?.LevelCurrent, '3');
  eq('two flights running: the morning one takes the older clock', matchBravoClock(ev, [am17, pm3], { startMs: am, now: later })?.LevelCurrent, '17');
  eq('a lone clock begun hours before this flight is an earlier flight', matchBravoClock(ev, [am17], { startMs: pm, now: later }), null);
  eq('without a start, the old behaviour', matchBravoClock(ev, [morning])?.TName, 'Lions of the East');
}
