// What Start live session offers (utils/cash-rooms.js suggestStart; docs/catalogues/bankroll-standard 15): the nearest
// room with a game running, the player's usual stakes when they run there, else the busiest game; their buy-in for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestStart } from '../cash-rooms.js';

const here = { lat: 40.0, lon: -75.0 };
const board = [
  { name: 'Far Room', slug: 'far', lat: 41.0, lon: -75.0, games: [{ gameType: 'NLH', stakes: '1-3', tablesRunning: 9 }] },
  { name: 'Near Room', slug: 'near', lat: 40.05, lon: -75.0, games: [
    { gameType: 'NLH', stakes: '1-3', tablesRunning: 5 }, { gameType: 'NLH', stakes: '2-5', tablesRunning: 2 }, { gameType: 'PLO', stakes: '5-5', tablesRunning: 0 },
    { gameType: 'NLH', stakes: '0-0', tablesRunning: 1 } ] },
  { name: 'Quiet Room', slug: 'quiet', lat: 40.01, lon: -75.0, games: [{ gameType: 'NLH', stakes: '1-2', tablesRunning: 0 }] },
];

test('the nearest room with a game running (a closer room with none is passed over)', () => {
  const s = suggestStart(board, here, []);
  assert.equal(s.room, 'Near Room');
  assert.deepEqual([s.game, s.stakes, s.tables], ['NLH', '1/3', 5], 'no history: its busiest game');
  assert.equal(s.miles, 3.5);
});

test('the player\'s usual stakes when they are running there, with the buy-in they last brought', () => {
  const sessions = [{ ended_at: 'x', stakes: '2/5', buy_in: 1500, rebuys: 2 }, { ended_at: 'x', stakes: '1/3', buy_in: 300, rebuys: 0 }];
  const s = suggestStart(board, here, sessions);
  assert.deepEqual([s.stakes, s.tables, s.buyIn], ['2/5', 2, 500]);
});

test('no game running anywhere, or no board: nothing to offer', () => {
  assert.equal(suggestStart([{ name: 'X', games: [{ stakes: '1-2', tablesRunning: 0 }] }], here, []), null);
  assert.equal(suggestStart([], here, []), null);
});
