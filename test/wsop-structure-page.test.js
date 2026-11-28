// The structure sheet of a WSOP-run event, from WSOP LIVE (lib/wsop-structure-page.js; owner, 2026-11-28, on WSOP
// Paradise: "Surely there are WSOP paradise structure sheets as well"). The rows are the shape WSOP+ answers, from
// Paradise's #1 (one game) and #10 (eight games) on 2026-11-28.
//
//   node test/wsop-structure-page.test.js        (npm run test:wsop-structure)
'use strict';
const assert = require('assert');
const { renderStructure, splitKey } = require('../lib/wsop-structure-page');

let passed = 0;
const ok = (name) => { passed += 1; console.log('  ok  ', name); };

assert.deepStrictEqual(splitKey('nlHoldemSmallBlind'), { game: 'nlHoldem', field: 'SmallBlind' });
assert.deepStrictEqual(splitKey('nlAnte'), { game: 'nl', field: 'Ante' });
assert.deepStrictEqual(splitKey('limitsBigBet'), { game: 'limits', field: 'BigBet' });
assert.deepStrictEqual(splitKey('studBringIn'), { game: 'stud', field: 'BringIn' });
ok('a key is its game and its field, "nlHoldem" before "nl"');

const one = renderStructure({
  detail: { fullName: '#1: $2,750 Circuit Championship Mystery Bounty - Day1A', startingChip: 40000, lateRegLevel: 13, lateRegDay: 1, reEntryCount: 999 },
  structure: [
    { level: 1, type: 0, duration: 40, blindJson: '{"nlHoldemSmallBlind":100,"nlHoldemBigBlind":200,"nlHoldemAnte":200}' },
    { level: 2, type: 0, duration: 40, blindJson: '{"nlHoldemSmallBlind":200,"nlHoldemBigBlind":300,"nlHoldemAnte":300}' },
    { level: 2, type: 1, duration: 15, blindJson: null },
    { level: 3, type: 0, duration: 40, blindJson: '{"nlHoldemSmallBlind":200,"nlHoldemBigBlind":400,"nlHoldemAnte":400}' },
  ],
});
assert.match(one, /<h1>Event #1: \$2,750 Circuit Championship Mystery Bounty - Day 1A<\/h1>/);
assert.match(one, /40,000 starting chips · 40-minute levels · late registration: Level 13 · unlimited re-entry/);
assert.match(one, /<th>Small blind<\/th><th>Big blind<\/th><th>Ante<\/th>/);
assert.match(one, /<tr><td>3<\/td><td>40<\/td><td>200<\/td><td>400<\/td><td>400<\/td><\/tr>/);
assert.match(one, /Break, 15 minutes/);
assert.ok(!/colspan="3" class="g"/.test(one), 'one game: no game header row');
ok('one game: the facts, the level rows, the break');

const mixed = renderStructure({
  detail: { fullName: '#10: $10,000 8-Game Mixed - Day1', startingChip: 60000, lateRegLevel: 10, lateRegDay: 1,
    description: 'EVENT #10: $10,000 8-GAME MIXED (6-HANDED)\n(No-Limit Hold’em; Seven Card Stud; Razz) <b>' },
  structure: [{ level: 1, type: 0, duration: 40, blindJson: '{"ploAnte":300,"nlAnte":500,"nlSmallBlind":200,"nlBigBlind":300,"limitsSmallBlind":300,"limitsBigBlind":600,"limitsSmallBet":600,"limitsBigBet":1200,"studAnte":"100","studBringIn":200,"studCompletion":600,"studSmallBet":600,"studBigBet":1200}' }],
});
assert.match(mixed, /<th colspan="4" class="g">Limit<\/th><th colspan="1" class="g">Pot-Limit Omaha<\/th><th colspan="5" class="g">Stud<\/th><th colspan="3" class="g">No-Limit<\/th>/);
assert.match(mixed, /<th>Bring-in<\/th><th>Complete<\/th>/);
assert.match(mixed, /\(6-HANDED\)<br>\(No-Limit Hold’em; Seven Card Stud; Razz\) &lt;b&gt;/);
ok('a mix: a column group per game, its games listed, its text escaped');

const day2 = renderStructure({ detail: { fullName: '#12: $26,000 Super Main Event - Day1A', lateRegLevel: 14, lateRegDay: 2 }, structure: [{ level: 1, type: 0, duration: 60, blindJson: '{}' }] });
assert.match(day2, /late registration: Level 14 of Day 2/);
ok('late registration that runs into Day 2 says so');

console.log(`wsop-structure-page: ${passed} passed`);
