// The hero's name typed where the hand is typed (QuickAddView's Your name field): nameHero / cleanHeroName.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nameHero, cleanHeroName } from '../quick-add/seats.js';

const hand = (names, extra = {}) => ({ heroIdx: 1, players: names.map(name => ({ name, position: null })), ...extra });

test('cleanHeroName collapses spaces and keeps 20 characters', () => {
  assert.equal(cleanHeroName('  Ethan   Bennett '), 'Ethan Bennett');
  assert.equal(cleanHeroName('A'.repeat(25)), 'A'.repeat(20));
  assert.equal(cleanHeroName(null), '');
});

test('the hero takes the typed name, the others keep theirs', () => {
  const h = nameHero(hand(['Opp 1', 'Hero', 'Opp 2']), ' E. Bennett ');
  assert.deepEqual(h.players.map(p => p.name), ['Opp 1', 'E. Bennett', 'Opp 2']);
});

test('no hero index means the first seat', () => {
  const h = nameHero({ players: [{ name: 'Hero' }, { name: 'Opp 1' }] }, 'Ethan');
  assert.equal(h.players[0].name, 'Ethan');
});

test('unchanged: no name, a hand with no hero, a name another seat has, the same name', () => {
  const base = hand(['Alex', 'Hero']);
  assert.equal(nameHero(base, '  '), base);
  const watched = hand(['Alex', 'Ben'], { heroless: true });
  assert.equal(nameHero(watched, 'Ethan'), watched);
  assert.equal(nameHero(base, 'alex'), base);
  const same = hand(['Alex', 'Ethan']);
  assert.equal(nameHero(same, 'Ethan'), same);
});
