// The white four-colour deck (utils/card-faces.js whiteFace; owner, 2026-11-29: "a standard white background four
// color deck option"): every one of the 52 faces made white, each suit in its own ink, nothing else of the face moved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FACES } from '../../card-faces.generated.js';
import { whiteFace, WHITE_INK, cardFaceSrc, setCardDeck, cardDeck, normalizeCardDeck } from '../card-faces.js';

const fills = (svg) => [...svg.matchAll(/\.(cls-\d+)\s*\{\s*fill:\s*(#[0-9a-fA-F]{3,8})/g)].map((m) => [m[1], m[2].toLowerCase()]);

test('all 52 faces are there to be made white', () => {
  assert.equal(Object.keys(FACES).length, 52);
});

test('each face: the card white, the rank and both pips in its suit\'s ink, the shapes untouched', () => {
  for (const [key, svg] of Object.entries(FACES)) {
    const suit = key.slice(-1);
    const out = whiteFace(svg, suit);
    const bg = /<rect class="(cls-\d+)"/.exec(svg)[1];
    for (const [cls, fill] of fills(out)) assert.equal(fill, cls === bg ? '#fff' : WHITE_INK[suit], `${key} ${cls}`);
    // The rank's class (cls-3) is in the suit's ink, not white.
    assert.ok(fills(out).some(([cls, f]) => cls === 'cls-3' && f === WHITE_INK[suit]), key);
    // Every path, text and transform is where it was: only fills changed, and the edge added at the end.
    const strip = (s) => s.replace(/fill:\s*#[0-9a-fA-F]{3,8}/g, '').replace(/<rect x="1\.5"[^>]*\/>/, '');
    assert.equal(strip(out), strip(svg), key);
    assert.match(out, /<rect x="1\.5" y="1\.5" width="177" height="249"[^>]*stroke="#c5c9cf"[^>]*\/><\/svg>\s*$/, key);
  }
});

// Owner, 2026-11-29: "On all decks, make the diamond and spade closer in height to the heart and club". Their large
// pip was 144 of the card's 252 to the heart's and club's 108: scaled to 120 about its own foot (the diamond 0.93
// wide), and their corner pip 0.92, in public/cards itself, so both decks have it.
test('every spade and diamond face carries its smaller pips; no heart or club does', () => {
  for (const [key, svg] of Object.entries(FACES)) {
    const t = [...svg.matchAll(/<path transform="matrix\(([^)]*)\)"/g)].map((m) => m[1].split(/[\s,]+/).map(Number));
    if (/[sd]$/.test(key)) {
      assert.equal(t.length, 2, key);
      assert.equal(t[0][3], 0.833, `${key} large pip height`);
      assert.equal(t[0][0], key.endsWith('d') ? 0.93 : 0.833, `${key} large pip width`);
      assert.deepEqual([t[1][0], t[1][3]], [0.92, 0.92], `${key} corner pip`);
    } else assert.equal(t.length, 0, key);
  }
});

test('the four inks are four suits, and each is readable on white (4.5:1 or more)', () => {
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = (h) => { const n = parseInt(h.slice(1), 16); return 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255); };
  assert.deepEqual(Object.keys(WHITE_INK).sort(), ['c', 'd', 'h', 's']);
  assert.equal(new Set(Object.values(WHITE_INK)).size, 4);
  for (const [s, h] of Object.entries(WHITE_INK)) assert.ok(1.05 / (L(h) + 0.05) >= 4.5, `${s} ${h}`);
});

test('the chosen deck is what cardFaceSrc draws; a deck named in the call wins; anything else is the coloured deck', () => {
  assert.equal(normalizeCardDeck('nonsense'), 'color');
  assert.equal(cardDeck(), 'color');   // nothing stored here
  const colour = cardFaceSrc('Ah');
  setCardDeck('white');
  const white = cardFaceSrc('Ah');
  assert.notEqual(white, colour);
  assert.ok(decodeURIComponent(white).includes(WHITE_INK.h));
  assert.equal(cardFaceSrc('Ah', 'color'), colour);
  assert.equal(cardFaceSrc('Ah', 0), white, 'an index from .map() is not a deck');
  setCardDeck('color');
  assert.equal(cardFaceSrc('Ah'), colour);
  assert.equal(cardFaceSrc('Ah', 'white'), white);
});
