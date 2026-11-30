// Install attribution (utils/attribution.js; launch plan §12, handoff #279): the SKAdNetwork conversion value the app
// raises at each milestone in an install's first 48 hours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextAttribution, coarseFor, MILESTONE_BITS, WINDOW_MS } from '../attribution.js';

const T0 = 1_800_000_000_000;
const run = (kinds, start = null, at = T0) => {
  let state = start;
  const sent = [];
  for (const k of kinds) {
    const r = nextAttribution(state, k, at);
    state = r.state;
    if (r.send) sent.push(r.send);
  }
  return { state, sent };
};

test('the first open registers the install at 0, low; a second open sends nothing', () => {
  const { sent, state } = run(['open', 'open']);
  assert.deepEqual(sent, [{ fine: 0, coarse: 'low' }]);
  assert.equal(state.firstAt, T0);
});

test('each milestone raises the value once, by the plan\'s bits', () => {
  const { sent } = run(['open', 'account', 'account', 'setup', 'save', 'save', 'save', 'save', 'social', 'result']);
  assert.deepEqual(sent.map((s) => s.fine), [0, 1, 3, 7, 15, 31, 63]);
  assert.deepEqual(sent.map((s) => s.coarse), ['low', 'low', 'low', 'medium', 'high', 'high', 'high']);
});

test('coarse: low for an account, medium for a first save, high for three saves or a share', () => {
  assert.equal(coarseFor(0), 'low');
  assert.equal(coarseFor(MILESTONE_BITS.account | MILESTONE_BITS.setup | MILESTONE_BITS.result), 'low');
  assert.equal(coarseFor(MILESTONE_BITS.firstSave), 'medium');
  assert.equal(coarseFor(MILESTONE_BITS.firstSave | MILESTONE_BITS.threeSaves), 'high');
  assert.equal(coarseFor(MILESTONE_BITS.social), 'high');
});

test('nothing is sent after the first 48 hours, and an unknown moment changes nothing', () => {
  const { state } = run(['open', 'account']);
  const late = nextAttribution(state, 'save', T0 + WINDOW_MS + 1);
  assert.equal(late.send, null);
  assert.equal(late.state.bits, state.bits);
  const odd = nextAttribution(state, 'bagged', T0 + 1000);
  assert.equal(odd.send, null);
  assert.deepEqual(odd.state, state);
});
