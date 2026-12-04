// The run of a result in one line (utils/run-line.js; docs/catalogues/bankroll-standard 11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLine } from '../run-line.js';

test('in and out, with the blinds and the stack in big blinds', () => {
  assert.equal(runLine({ entry_level: 6, bust_level: 14, bust_sb: 2000, bust_bb: 4000, bust_stack_bb: 22.4, cashed: 0 }),
    'In at level 6 · out at level 14 (2K/4K) with 22 BB');
});
test('a short stack keeps its tenth; a cash says only where it came in', () => {
  assert.equal(runLine({ bust_level: 20, bust_bb: 50000, bust_stack_bb: 3.5, cashed: 0 }), 'Out at level 20 (50K) with 3.5 BB');
  assert.equal(runLine({ entry_level: 2, bust_level: 30, cashed: 1 }), 'In at level 2');
});
test('nothing known: nothing said', () => {
  assert.equal(runLine({ cashed: 0 }), '');
  assert.equal(runLine(null), '');
});
