/**
 * Every card face, shipped inside the app's code (owner, 2026-11-15: "4d not rendering, this is really bad").
 *
 * A face was a request per card (/cards/cards_gui_<card>.svg, 21 places across the replayer, the solver views, the
 * camera overlay and the exports). All 52 files are sound (each decodes in WebKit, the live site serves each), yet on
 * a device a load can fail (a dropped request, one cancelled when the card's element was redrawn mid-load) and the
 * browser never retries it: the card showed as a broken image with its name beside it. From the bundle the face is
 * a data URI, which has nothing to fetch and so cannot fail. The files stay in public/cards, which
 * scripts/make-card-faces.mjs reads whenever Vite starts (the font all faces share is written once there).
 *
 * cardFaceSrc('Ah') -> the face; an unknown name falls back to its old URL.
 */
import { FACES, FONT, FONT_MARK } from '../card-faces.generated.js';

const built = new Map();

/* The deck (owner, 2026-11-29: "a standard white background four color deck option"). 'color' is the deck as it has
   always been, each suit's card in its own colour; 'white' is the same 52 faces (the rank, the corner pip and the
   large pip, where they always are) on a white card with each suit in its own ink: spades black, hearts red, diamonds
   blue, clubs green. The white faces are made from the coloured ones here (whiteFace), so public/cards stays the one
   source. A viewer preference, chosen in Replayer settings > Cards > Deck (localStorage 'replayerCardDeck'), and
   read by every face drawn: the replayer, saved rows, the trainers, the camera
   overlay and the exports. A shared link does not carry it, as it does not carry the card back. */
/* The labels (owner, 2026-11-30): never "Colored" beside "White", which together read as segregation-era signage.
   Filled is each card filled with its suit's colour; Standard the white card the owner asked for ("a standard white
   background four color deck"). The ids stay as stored. */
export const CARD_DECKS = [
  { id: 'color', label: 'Filled' },
  { id: 'white', label: 'Standard' },
];
export const CARD_DECK_KEY = 'replayerCardDeck';
/* Each measured against white for the rank's sake: 17.0, 5.4, 5.8 and 5.1 to 1. */
export const WHITE_INK = { s: '#1c1c1e', h: '#d1192e', d: '#1d5fd1', c: '#157f3b' };

export function normalizeCardDeck(v) { return v === 'white' ? 'white' : 'color'; }
/* The stored choice, read when this module first loads (before any face is drawn; not in main.jsx, which would pull
   the 52 faces into the app's first chunk). */
let deck = (() => {
  try { return normalizeCardDeck(localStorage.getItem(CARD_DECK_KEY)); } catch (e) { return 'color'; }   // storage blocked, or Node
})();
/** The deck every face drawn from now on wears. */
export function setCardDeck(v) { deck = normalizeCardDeck(v); return deck; }
export function cardDeck() { return deck; }

/* A coloured face to its white one. Every face is one card-sized rect in the suit's colour (its class's fill), the
   pips in a darker shade (one class), and the rank in white (cls-3): the rect goes white, the pips and the rank take
   the suit's ink, and a hairline edge is drawn over it all so the card keeps its shape on a white page. */
export function whiteFace(svg, suit) {
  const ink = WHITE_INK[suit];
  if (!ink || !svg) return svg;
  const bg = (/<rect class="(cls-\d+)"/.exec(svg) || [])[1];
  return svg
    .replace(/(\.(cls-\d+)\s*\{\s*fill:\s*)#[0-9a-fA-F]{3,8}/g, (m, pre, cls) => pre + (cls === bg ? '#fff' : ink))
    .replace(/<\/svg>\s*$/, '<rect x="1.5" y="1.5" width="177" height="249" rx="16.5" ry="16.5" fill="none" stroke="#c5c9cf" stroke-width="3"/></svg>');
}

/** The face of a card ('Ah') in the chosen deck, or in the one named (a settings thumbnail shows both). */
export function cardFaceSrc(key, which) {
  const d = which === 'white' || which === 'color' ? which : deck;
  const cacheKey = d + ':' + key;
  let uri = built.get(cacheKey);
  if (uri) return uri;
  let svg = FACES[key];
  if (!svg) return '/cards/cards_gui_' + key + '.svg';
  if (d === 'white') svg = whiteFace(svg, String(key).slice(-1));
  uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace(FONT_MARK, FONT));
  built.set(cacheKey, uri);
  return uri;
}

/* Faces decoded before they are first turned up (owner, 2026-11-30, of an eight-handed showdown: "One of the QQ in the
   top hand is a little slow/flickery to arrive, can't have that"). A face is an SVG that carries its own font, which
   the browser parses the first time that face paints; a card turned over at the showdown swaps its face in at the half
   turn (utils/replayer-card-moments.js turnOver), and a face not parsed by then drew nothing for a few frames, one card
   of a pair after the other. Decoding each face once, ahead of time, leaves only the paint for the turn. The Image is
   kept (the promise resolves to it) so its decoded copy stays in the browser's cache. */
const warmed = new Map();
const warm = new Set();
/** A face's image decoded once (by its URI), remembered as warm when done. */
export function warmFaceUri(uri) {
  if (typeof Image === 'undefined' || !uri) return Promise.resolve(null);
  let p = warmed.get(uri);
  if (!p) {
    const img = new Image();
    img.decoding = 'async';
    img.src = uri;
    p = (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).then(() => { warm.add(uri); return img; });
    warmed.set(uri, p);
  }
  return p;
}
/** Whether a face's image has been decoded already (its first paint will not wait on it). */
export function faceIsWarm(uri) { return warm.has(uri); }
export function warmFaces(keys, which) {
  if (typeof Image === 'undefined') return Promise.resolve([]);
  return Promise.all((keys || []).map((k) => warmFaceUri(cardFaceSrc(k, which))));
}
/** Every face name of the deck, "2c" to "As". */
export const ALL_FACES = [...'23456789TJQKA'].flatMap((r) => [...'cdhs'].map((su) => r + su));
/** The face names in a hand's card text ("AhKh", "QsQd", "Kd9h4c"; x and other marks skipped). */
export function faceNamesIn(text) {
  return [...new Set((String(text || '').match(/[2-9TJQKA][cdhs]/g) || []))];
}

/* A card whose rank was recorded and its suit not ("Kx": quick add writes one when a suit was not said; owner,
   2026-11-16: "the river is face down"). It was drawn as a back, which hid the rank the hand does have. Drawn instead
   as a face of the deck's own make (the same card, rank and font as cards_gui_*.svg) in slate, the colour of no
   suit, with a question mark where the suit's pip would be. */
const RANK_TEXT = { T: '10' };
export function rankOnlyFaceSrc(rank) {
  const r = String(rank || '').toUpperCase();
  const key = 'rank-only:' + r;
  let uri = built.get(key);
  if (uri) return uri;
  const text = RANK_TEXT[r] || r;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 252"><defs><style>'
    + "@font-face{font-family:'Univers Condensed';src:url('data:font/truetype;base64," + FONT_MARK + "') format('truetype');font-weight:700}"
    + ".r,.q{font-family:'Univers Condensed','Univers-Condensed-Bold',sans-serif;font-weight:700}"
    + '.r{fill:#fff;font-size:78px}.q{fill:#3a414d;font-size:150px}</style></defs>'
    + '<rect width="180" height="252" rx="18" ry="18" fill="#59616e"/>'
    + '<text class="r" transform="translate(' + (text.length > 1 ? '14.5' : '17.3') + ' 72)">' + text + '</text>'   // as the deck sets 10 (its ink from x 18.3, as 2, 9 and J)
    + '<text class="q" x="128" y="236" text-anchor="middle">?</text></svg>';
  uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace(FONT_MARK, FONT));
  built.set(key, uri);
  return uri;
}

/* A card a hand's run was dealt and the hand does not name ("run it twice, brick brick"): the slate face above with an
   X for the rank and no pip (owner, 2026-11-20: "The rivers can just be grey cards with an X for the rank"). */
export function unknownCardFaceSrc() {
  const key = 'unknown';
  let uri = built.get(key);
  if (uri) return uri;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 252"><defs><style>'
    + "@font-face{font-family:'Univers Condensed';src:url('data:font/truetype;base64," + FONT_MARK + "') format('truetype');font-weight:700}"
    + ".r{font-family:'Univers Condensed','Univers-Condensed-Bold',sans-serif;font-weight:700;fill:#fff;font-size:78px}</style></defs>"
    + '<rect width="180" height="252" rx="18" ry="18" fill="#59616e"/>'
    + '<text class="r" transform="translate(17.3 72)">X</text></svg>';
  uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace(FONT_MARK, FONT));
  built.set(key, uri);
  return uri;
}

/** How many faces the bundle carries (52 when the generator found them all). */
export const CARD_FACE_COUNT = Object.keys(FACES).length;
