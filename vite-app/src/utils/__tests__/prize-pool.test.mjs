// node --test src/utils/__tests__/prize-pool.test.mjs   (from vite-app/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poolPerEntry } from '../prize-pool.js';

test('the fee comes off once, however many ways the feed states it (owner, 2026-11-29: "205?")', () => {
  // The Orleans O8 Championship: $400, a $65 fee, given as the house fee, the rake in dollars and 16.3%.
  const o8 = { buyin: 400, house_fee: 65, rake_dollars: 65, rake_pct: 16.25 };
  assert.equal(poolPerEntry(o8), 335, 'the $335 the card shows as Prize Pool, not $204.80');
  // 32 entries: $10,720 of a $15,000 guarantee, 13 more to cover it.
  assert.equal(32 * poolPerEntry(o8), 10720);
  assert.equal(Math.ceil((15000 - 32 * poolPerEntry(o8)) / poolPerEntry(o8)), 13);
});

test('whichever the feed gives', () => {
  assert.equal(poolPerEntry({ buyin: 600, rake_dollars: 96 }), 504, 'the rake in dollars');
  assert.equal(poolPerEntry({ buyin: 400, rake_pct: 10 }), 360, 'the rake as a share');
  assert.equal(poolPerEntry({ buyin: 400, house_fee: 40, opt_add_on: 20 }), 340, 'the house fee and the staff fee');
  assert.equal(poolPerEntry({ buyin: 400, house_fee: 0 }), 400, 'no fee');
  assert.equal(poolPerEntry({ buyin: 400 }), null, 'nothing said: no figure');
  assert.equal(poolPerEntry({ buyin: 0, rake_dollars: 10 }), null);
});
