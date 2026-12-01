// How a plan names the event it hangs on (utils.js planTarget, formatConditionBadge; 2026-11-30): never the feed's
// own id, never an emoji, the flight where two flights share a number, the room when it is another room's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = { location: { origin: 'http://test.local' }, dispatchEvent: () => true };
const { planTarget, formatConditionBadge } = await import('../utils.js');

const flightA = { id: 1, event_number: '26-306255-20261203', event_name: 'NLH Flight A', venue: 'DeepStack Extravaganza IV 2026', property: 'Venetian Las Vegas' };
const flightB = { id: 2, event_number: '26-306257-20261203', event_name: 'NLH Flight B', venue: 'DeepStack Extravaganza IV 2026', property: 'Venetian Las Vegas' };
const orleans = { id: 3, event_number: 'PA-306400-20261214', event_name: 'NLH Main Event Flight A', venue: '2026 Orleans Winter Open', property: 'The Orleans Casino' };
const unnumbered = { id: 4, event_number: 'PA-310111-20261203', event_name: 'NLH Seniors (50+)', venue: '2026 Aria Poker Open', property: 'Aria Casino' };

test('the number and the flight, never the feed id', () => {
  assert.equal(planTarget(flightA, flightB), '#26 Flight A');
  assert.doesNotMatch(formatConditionBadge({ type: 'IF_BUST', dependsOnId: 1 }, [flightA, flightB], flightB), /306255/);
  assert.equal(formatConditionBadge({ type: 'IF_BUST', dependsOnId: 1 }, [flightA, flightB], flightB), 'Only if I bust #26 Flight A');
});

test('no emoji in any plan', () => {
  for (const type of ['IF_BUST', 'IF_BAG', 'IF_WIN_SEAT', 'IF_NO_SEAT']) {
    assert.doesNotMatch(formatConditionBadge({ type, dependsOnId: 1 }, [flightA], flightB), /\p{Extended_Pictographic}/u);
  }
  assert.equal(formatConditionBadge({ type: 'PROFIT_THRESHOLD', profitThreshold: 5000 }, []), 'Only if up $5,000');
});

test('another room is named; an event with no number goes by its name', () => {
  assert.match(planTarget(flightA, orleans), /^\S.* #26 Flight A$/);
  assert.notEqual(planTarget(flightA, orleans), '#26 Flight A');
  assert.equal(planTarget(unnumbered, { ...unnumbered, id: 9 }), 'NLH Seniors (50+)');
  assert.equal(planTarget(null), 'the other event');
});

// Hide money keeps the space before a masked figure (2026-11-30: "14th · cashed$•••").
test('a masked figure keeps its leading space', async () => {
  const { maskMoneyText } = await import('../hide-money.js');
  assert.equal(maskMoneyText('14th · cashed $1,320'), '14th · cashed $•••');
  assert.equal(maskMoneyText('cost $1,200'), 'cost $•••');
  assert.equal(maskMoneyText('-$880'), '$•••');
});
