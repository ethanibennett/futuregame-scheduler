// The Table Scanner's readings (lib/scan-table.js): a seating list's rows, as PokerStars Live lists them or as a redraw
// is posted ("354-1  George Antonakos  -  88,000"), and WSOP Live's felt. No model here: the answers are written out.
//
//   npm run test:scan-table
'use strict';
const assert = require('assert');
const { test } = require('node:test');
const scan = require('../lib/scan-table');

test('a seat is "table-seat" however it is written; a third number is no seat', () => {
  assert.strictEqual(scan.seatOf('354-1'), '354-1');
  assert.strictEqual(scan.seatOf('354 - 1'), '354-1');
  assert.strictEqual(scan.seatOf('T12 S5'), '12-5');
  assert.strictEqual(scan.seatOf('Table 012, Seat 05'), '12-5');
  assert.strictEqual(scan.seatOf(5), '5');
  assert.strictEqual(scan.seatOf('5'), '5');
  assert.strictEqual(scan.seatOf(null), null);
  assert.strictEqual(scan.seatOf('none'), null);
  assert.strictEqual(scan.seatOf('1-2-3'), null);
});

test('a redraw list: every row, seats as table-seat, chips as shown, no hero', () => {
  const r = scan.readList({ source: 'list', players: [
    { name: 'George Antonakos', chips: '88,000', seat: '354-1', isHero: false },
    { name: 'Christopher Green', chips: '101,000', seat: '354-2', isHero: false },
    { name: 'Amir Ait Abdelmalek -', chips: '100,000', seat: '354 - 4', isHero: false },
    { name: 'Simon Turner', chips: '363,000', seat: 'T354 S8' },
  ] });
  assert.strictEqual(r.kind, 'list');
  assert.strictEqual(r.source, 'list');
  assert.deepStrictEqual(r.players.map((p) => [p.name, p.chips, p.seat, p.isHero]), [
    ['George Antonakos', '88,000', '354-1', false],
    ['Christopher Green', '101,000', '354-2', false],
    ['Amir Ait Abdelmalek', '100,000', '354-4', false],
    ['Simon Turner', '363,000', '354-8', false],
  ]);
});

test('a PokerStars list, old answer or new: one hero kept; two heroes are none', () => {
  const old = scan.readList([
    { name: 'John Smith', chips: '30,000', seat: '12-5', isHero: false },
    { name: 'Jane Doe', chips: '32,700', seat: '13-7', isHero: true },
  ]);
  assert.strictEqual(old.source, 'pokerstars');
  assert.deepStrictEqual(old.players.map((p) => p.isHero), [false, true]);
  const two = scan.readList({ source: 'pokerstars', players: [
    { name: 'John Smith', chips: '30,000', seat: '12-5', isHero: true },
    { name: 'Jane Doe', chips: '32,700', seat: '13-7', isHero: true },
  ] });
  assert.deepStrictEqual(two.players.map((p) => p.isHero), [false, false]);
});

test('rows with no name or junk are dropped; chips with no digit are none', () => {
  const r = scan.readList({ players: [{ name: ' ', seat: '1-1' }, null, 'x', { name: 'Al', chips: '—', seat: null }] });
  assert.deepStrictEqual(r.players, [{ name: 'Al', chips: null, seat: null, isHero: false }]);
  assert.deepStrictEqual(scan.readList({}).players, []);
});

test('the felt: the table number and seats as numbers; a list sent as a table says so', () => {
  const t = scan.readTable({ table: 57, table_size: 8, players: [{ name: 'A Player', chips: '215.5K', seat: 8 }, { name: 'B Player', chips: null, seat: '1' }] });
  assert.deepStrictEqual(t, { kind: 'table', tableNumber: 57, players: [
    { name: 'A Player', chips: '215.5K', seat: 8 }, { name: 'B Player', chips: null, seat: 1 },
  ] });
  assert.deepStrictEqual(scan.readTable({ notTable: true }), { notTable: true });
  assert.strictEqual(scan.readTable({ table: null, players: [] }).tableNumber, null);
});

test('the JSON is found behind fences or a sentence; none is null', () => {
  assert.deepStrictEqual(scan.jsonOf('```json\n{"notTable": true}\n```'), { notTable: true });
  assert.deepStrictEqual(scan.jsonOf('Here it is: [{"name":"Al"}]'), [{ name: 'Al' }]);
  assert.strictEqual(scan.jsonOf('I cannot read this image.'), null);
});

test('the prompts: the list asks table-seat and allows no hero; the felt check comes first', () => {
  assert.ok(scan.LIST_PROMPT.includes('"354-1"') && scan.LIST_PROMPT.includes('When no row stands out, every row is false'));
  assert.ok(scan.NOT_TABLE.startsWith('FIRST:') && scan.NOT_TABLE.includes('{"notTable": true}'));
  assert.strictEqual(scan.isTableFormat('wsop'), true);
  for (const f of ['pokerstars', 'list', undefined]) assert.strictEqual(scan.isTableFormat(f), false);
});
