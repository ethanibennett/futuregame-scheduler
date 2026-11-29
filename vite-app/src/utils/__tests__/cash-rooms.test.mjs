import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderRooms, milesBetween } from '../cash-rooms.js';

// Philadelphia, and three rooms around it.
const here = { lat: 39.9526, lng: -75.1652 };
const live = { name: 'Live! Casino Philadelphia', lat: 39.905, lon: -75.169, _totalTables: 3 };
const parx = { name: 'Parx Casino', lat: 40.118, lon: -74.953, _totalTables: 40 };
const borgata = { name: 'Borgata', lat: 39.379, lon: -74.433, _totalTables: 60 };
const names = (rs) => rs.map((v) => v.name);

test('nearest first, whatever is running', () => {
  assert.deepEqual(names(orderRooms([borgata, parx, live], here)), ['Live! Casino Philadelphia', 'Parx Casino', 'Borgata']);
});

test('a room with no coordinates goes after the placed ones, busiest first among them', () => {
  const a = { name: 'Alpha', _totalTables: 2 }, b = { name: 'Bravo Room', _totalTables: 9 };
  assert.deepEqual(names(orderRooms([a, borgata, b, live], here)), ['Live! Casino Philadelphia', 'Borgata', 'Bravo Room', 'Alpha']);
});

test('no location: the order before (most tables, then name)', () => {
  assert.deepEqual(names(orderRooms([live, parx, borgata], null)), ['Borgata', 'Parx Casino', 'Live! Casino Philadelphia']);
  const tie = [{ name: 'B', _totalTables: 1 }, { name: 'A', _totalTables: 1 }];
  assert.deepEqual(names(orderRooms(tie, null)), ['A', 'B']);
});

test('the input is left as it was', () => {
  const rs = [borgata, live];
  orderRooms(rs, here);
  assert.deepEqual(names(rs), ['Borgata', 'Live! Casino Philadelphia']);
});

test('miles are miles', () => {
  // Philadelphia to Atlantic City is about 55 miles as the crow flies.
  const m = milesBetween(here, { lat: 39.3643, lng: -74.4229 });
  assert.ok(m > 53 && m < 58, String(m));
});
