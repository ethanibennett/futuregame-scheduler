// Any structure for any game (utils/betting-structure.js; owner, 2026-12-04): a hand's own betting over its game type's,
// limit's small-bet streets where the game has none, the name at its structure, and the share link carrying it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bettingConfig, nameWithBetting, STRUCTURE_BETTING } from '../betting-structure.js';

const NL_SD = { heroCards: 5, hasBoard: false, betting: 'nl' };
const TD = { heroCards: 5, hasBoard: false, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4 };

test('no override, or the same structure: the type\'s own config, untouched', () => {
  assert.equal(bettingConfig(NL_SD, null), NL_SD);
  assert.equal(bettingConfig(NL_SD, 'nl'), NL_SD);
  assert.equal(bettingConfig(TD, 'fl'), TD);
});

test('limit at a game with no limit rules: small bets on the first half of its rounds, four raises', () => {
  assert.deepEqual(bettingConfig(NL_SD, 'fl', 2), { ...NL_SD, betting: 'fl', flSmallStreets: [0], raiseCap: 4 });
  assert.deepEqual(bettingConfig({ betting: 'pl', isStud: true }, 'fl', 5).flSmallStreets, [0, 1]);
  assert.deepEqual(bettingConfig({ betting: 'pl' }, 'fl', 3).flSmallStreets, [0]);
  assert.equal(bettingConfig(TD, 'nl').betting, 'nl', 'no limit at triple draw');
  assert.deepEqual(STRUCTURE_BETTING, { 'No Limit': 'nl', 'Pot Limit': 'pl', Limit: 'fl' });
});

test('the name says the structure played', () => {
  assert.equal(nameWithBetting('NL 2-7 SD', 'pl'), 'PL 2-7 SD');
  assert.equal(nameWithBetting('2-7 TD', 'nl'), 'NL 2-7 TD');
  assert.equal(nameWithBetting('L 5CD Hi', 'nl'), 'NL 5CD Hi');
  assert.equal(nameWithBetting('PLO6', 'fl'), 'LO6');
  assert.equal(nameWithBetting('Short Deck', 'fl'), 'L Short Deck');
  assert.equal(nameWithBetting('Badugi', null), 'Badugi');
});

test('a share link carries the structure and reads it back', async () => {
  const mem = new Map();
  globalThis.localStorage = globalThis.localStorage || { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  globalThis.window = globalThis.window || globalThis;
  const S = await import('../hand-shorthand.js');
  const hand = {
    gameType: '2-7 TD', betting: 'nl', gameMode: 'mtt', heroIdx: 0,
    blinds: { sb: 100, bb: 200, ante: 0 },
    players: [{ name: 'Hero', position: 'SB', startingStack: 20000 }, { name: 'Villain', position: 'BB', startingStack: 20000 }],
    streets: [{ name: 'Pre-Draw', cards: { hero: '23457', opponents: [''], board: '' }, actions: [{ player: 0, action: 'raise', amount: 1500 }, { player: 1, action: 'fold' }], draws: [] }],
    result: null,
  };
  const back = S.decodeHand(S.encodeHand(hand));
  assert.equal(back.gameType, '2-7 TD');
  assert.equal(back.betting, 'nl');
  const plain = S.decodeHand(S.encodeHand({ ...hand, betting: undefined }));
  assert.equal(plain.betting, undefined);
});
