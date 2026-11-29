'use strict';
// node --test test/game-names.test.js — every case is a name the MTT or online feed carried on 29 Nov 2026.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { canonicalEventName: c } = require('../lib/game-names.js');

const cases = [
  // The game said twice (owner, 2026-11-29: "this is redundant").
  ['O8 Omaha 8 or Better Championship', 'O8', 'O8 Championship'],
  ['O8 Omaha 8 or Better', 'O8', 'O8'],
  ['7-Card Stud Stud 8 Championship', '7-Card Stud', 'Stud8 Championship'],
  ['PLO Omaha - Day 2', 'PLO', 'PLO Day 2'],
  ['PLO PL Omaha - Bounty Quattro - Turbo', 'PLO', 'PLO - Bounty Quattro - Turbo'],
  ['NLH NLH Deepstack', 'NLH', 'NLH Deepstack'],
  ['NLH Deep Stack Turbo No Limit Hold’em', 'NLH', 'NLH Deep Stack Turbo'],
  // Spelled out, from sources that never pass the watcher's normalizer.
  ["No Limit Hold'em Bounty", 'NLH', 'NLH Bounty'],
  ["Deep Stack No Limit Hold'em - Day 1A", 'NLH', 'Deep Stack NLH - Day 1A'],
  ['PL Omaha High', 'PLO', 'PLO'],
  ['EPT PL Omaha High Roller (6-Max) - Unlimited Re-Entry', 'PLO', 'EPT PLO High Roller (6-Max) - Unlimited Re-Entry'],
  ['Pot Limit Omaha 8 or Better (Re-Entry)', 'PLO8', 'PLO8 (Re-Entry)'],
  ['PL Omaha HI LO (8 or better)', 'O8', 'PLO8'],
  ['Limit Omaha Hi Low 8 or Better', 'O8', 'O8'],
  ['Omaha & Stud 8 or Better (Re-Entry)', 'O8', 'O8 & Stud8 (Re-Entry)'],
  ['Deuce-to-Seven Triple Draw Championship', '2-7 Triple Draw', '2-7 Triple Draw Championship'],
  ['NLHE Main Event - Day 1A', 'NLH', 'NLH Main Event - Day 1A'],
  ['Texas No Limit Main Event - Day 1', 'NLH', 'NLH Main Event - Day 1'],
  ['Nightly No Limit Freezeout', 'NLH', 'Nightly NLH Freezeout'],
  ['H.O.R.S.E.', 'HORSE', 'HORSE'],
  ['7 Card Stud', '7-Card Stud', '7-Card Stud'],
  // A single game in front of a mix that lists or counts its games.
  ['O8 SORBET (Stud, Omaha 8, Razz, Badugi, Stud 8, 2-7 TD))', 'O8', 'SORBET (Stud, O8, Razz, Badugi, Stud8, 2-7 TD)'],
  ['2-7 Triple Draw 5-Game Draw Mix Championship', '2-7 Triple Draw', '5-Game Draw Mix Championship'],
  ['Razz BRATS (Badugi, , A-5, 2-7, and Stud)', 'Razz', 'BRATS (Badugi, A-5, 2-7, and Stud)'],
  ["PLO Mix PL Omaha/NL Hold'em 3 Lives Anniversary Series", 'PLO', 'Mix PLO/NLH 3 Lives Anniversary Series'],
];

test('each game once, as its short name', () => {
  for (const [name, variant, want] of cases) assert.equal(c(name, variant), want, name);
});

test('what is left as it is', () => {
  const same = [
    ['5-Card PLO Championship', 'PLO'], // a game of its own, and no reordering
    ['Satellite to PLO Main Event', 'PLO'],
    ['PLO Mix PKO', 'PLO'], // a mix of Omahas
    ["NLH Super Hold'em - Turbo", 'NLH'], // Super, Swap and Showtime Hold'em are games
    ["NLH Monday Night Hold'em", 'NLH'],
    ['7-Card Stud (Stud, Razz)', 'Razz'],
    ['PLO Masters Main Event (PLO, 8-max) - Day 1A', 'PLO'], // a list keeps its games
    ['Mixed PLO (PLO,PLO8,BIGO)', 'Big O'],
    ['PL 2-7 Triple Draw PKO', '2-7 Triple Draw'],
    ['Limit Big O', 'Big O'],
    ['No Limit Big O', 'Big O'],
    ['T.H.O.R.S.E.', 'HORSE'],
    ["Masters Mixed Games - 9-Game (NLH - Razz - 2-7 Triple - PLO - Stud H/L - Limit Hold'em - 2-7 Single - Stud - Omaha H/L)", 'Mixed'],
    ['PLO 8-Max', 'PLO'], // a table size, not hi-lo
    ['NLH Turbo', 'NLH'],
  ];
  for (const [name, variant] of same) assert.equal(c(name, variant), name, name);
});

test('a name that has been through it comes out the same', () => {
  for (const [name, variant] of cases) assert.equal(c(c(name, variant), variant), c(name, variant), name);
});
