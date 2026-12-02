// The white four-colour deck (utils/card-faces.js whiteFace; owner, 2026-11-29: "a standard white background four
// color deck option"): every one of the 52 faces made white, each suit in its own ink, nothing else of the face moved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FACES } from '../../card-faces.generated.js';
import { whiteFace, WHITE_INK, CLASSIC_INK, CARD_DECKS, isWhiteDeck, cardFaceSrc, setCardDeck, cardDeck, normalizeCardDeck, faceNamesIn, ALL_FACES, warmFaces, rankOnlyFaceSrc, unknownCardFaceSrc } from '../card-faces.js';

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

// Owner, 2026-11-29: "make the diamond and spade closer in height to the heart and club", then "Try to get the suits as
// close to the same overall area as possible". Each suit's pips are scaled in public/cards itself (both decks), from
// the ink areas of the shapes as first drawn, measured in WebKit (rasterised, clipped to the card): large s 9754,
// h 7980, d 7754, c 6917; corner s 434.3, h 550.1, d 415.2, c 483.6 (in its 24-unit box, times 1.5 squared). Every
// large pip is brought to 6920 (their mean once the spade and diamond were made shorter), every corner pip to 471
// (their mean as first drawn); the diamond's large pip is drawn 0.88 as wide as it is tall (it was 0.75) so that it
// reaches that area short of the spade's height. Measured after: large 6909-6920, corner 470.2-471.5.
const AREA0 = { large: { s: 9754, h: 7980, d: 7754, c: 6917 }, corner: { s: 434.3, h: 550.1, d: 415.2, c: 483.6 } };
test('every suit\'s pips come to the same ink area', () => {
  for (const [key, svg] of Object.entries(FACES)) {
    const suit = key.slice(-1);
    const paths = [...svg.matchAll(/<path( transform="matrix\(([^)]*)\)")? class="[^"]+"(?! transform="translate)/g)].map((m) => (m[2] ? m[2].split(/[\s,]+/).map(Number) : [1, 0, 0, 1, 0, 0]));
    assert.equal(paths.length, 2, key);
    const [large, corner] = paths;
    assert.ok(Math.abs(AREA0.large[suit] * large[0] * large[3] / 6920 - 1) < 0.005, `${key} large pip`);
    assert.ok(Math.abs(AREA0.corner[suit] * corner[0] * corner[3] / 471 - 1) < 0.005, `${key} corner pip`);
    if (suit === 'd') assert.ok(Math.abs(large[0] / large[3] * 0.75 - 0.88) < 0.005, `${key} diamond's proportion`);
    else assert.equal(large[0], large[3], `${key} scaled evenly`);
  }
});

// A face holds no text (owner, 2026-12-01: the Q of hearts drawn with no rank, the Q of clubs in a fallback serif):
// WebKit paints an SVG image before a font inside it is ready, so every rank is its glyph's outline.
test('no face draws text or carries a font; each rank is one outline where the text was', () => {
  const noText = (svg, key) => assert.ok(!/<text|@font-face|font-family|font-size/.test(svg), key);
  // The 10 is its own (owner, 2026-12-01: "10 is too far to the right"): closed up, 0.92 as wide, its ink from x 10 to
  // 62 of 180, the A's right edge, so a fan shows all of it (scratch ten-rank.py wrote it).
  const want = { A: '14.42 72', Q: '13.7 72', K: '14.99 7', T: '6.48 72', J: '17.3 72', 2: '17.3 72', 9: '17.3 72' };
  for (const [key, svg] of Object.entries(FACES)) {
    noText(svg, key);
    const ranks = [...svg.matchAll(/<path class="cls-\d+" transform="translate\(([^)]*)\)" d="M/g)];
    assert.equal(ranks.length, 1, key);
    if (want[key[0]]) assert.ok(ranks[0][1].startsWith(want[key[0]]), key + ' ' + ranks[0][1]);
    noText(decodeURIComponent(cardFaceSrc(key, 'white')), key + ' white');
  }
  for (const r of ['2', '9', 'T', 'J', 'Q', 'K', 'A']) {
    const svg = decodeURIComponent(rankOnlyFaceSrc(r));
    noText(svg, 'rank-only ' + r);
    assert.equal((svg.match(/<path /g) || []).length, 2, 'rank-only ' + r + ': the rank and the ?');
  }
  noText(decodeURIComponent(unknownCardFaceSrc()), 'unknown');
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

// The two-colour white deck (owner, 2026-12-02: "Add the option of a white background deck with regular red/black suits"):
// the same white card, spades and clubs black, hearts and diamonds red; a third choice, kept as stored like the others.
test('Classic: the white card in two inks, red for hearts and diamonds, black for spades and clubs', () => {
  assert.deepEqual(CARD_DECKS.map((d) => d.id), ['color', 'white', 'classic']);
  assert.ok(CARD_DECKS.every((d) => !/colou?red|white/i.test(d.label)), 'never Colored beside White (owner, 2026-11-30)');
  assert.equal(normalizeCardDeck('classic'), 'classic');
  assert.deepEqual([isWhiteDeck('classic'), isWhiteDeck('white'), isWhiteDeck('color')], [true, true, false]);
  for (const key of ['Ah', 'Kd', 'Qs', '2c']) {
    const svg = decodeURIComponent(cardFaceSrc(key, 'classic'));
    const inks = new Set(fills(svg).map(([, f]) => f));
    const want = /[hd]$/.test(key) ? WHITE_INK.h : WHITE_INK.s;
    assert.deepEqual([...inks].sort(), ['#fff', want].sort(), key);
  }
  assert.equal(CLASSIC_INK.d, CLASSIC_INK.h);
  assert.equal(CLASSIC_INK.c, CLASSIC_INK.s);
  assert.notEqual(cardFaceSrc('Kc', 'classic'), cardFaceSrc('Kc', 'white'), 'a club is black here, green on Standard');
  assert.equal(cardFaceSrc('Ks', 'classic'), cardFaceSrc('Ks', 'white'), 'a spade is the same on both');
});

// The faces a replay decodes as it opens (owner, 2026-11-30: a queen "slow/flickery to arrive").
test('the faces named in a hand, and the whole deck', async () => {
  assert.deepEqual(faceNamesIn('{"hero":"AhKh","opponents":["","QsQd"],"board":"Kd9h4c"} 2s Xx 9x'), ['Ah', 'Kh', 'Qs', 'Qd', 'Kd', '9h', '4c', '2s']);
  assert.equal(ALL_FACES.length, 52);
  assert.ok(ALL_FACES.every((k) => FACES[k]), 'every name is a face');
  assert.deepEqual(await warmFaces(['Ah']), [], 'no Image in Node: nothing to decode, nothing thrown');
});
