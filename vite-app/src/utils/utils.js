import { seasonLabelOf } from './season-label.js';
// ── Utils ─────────────────────────────────────────────────
// Converted from public/js/utils.js — window globals removed, ES module exports added

import { SITE_VENUE_TIMEZONES, isSiteAvailable } from './online-sites.js';
import { placesOf } from './location-places.js';

// ── Haptic feedback ──
export function haptic(ms = 15) {
  try { if (navigator.vibrate) navigator.vibrate(ms); } catch(e) { /* ignore */ }
}

let _debugNow = localStorage.getItem('debugNow') || '';
export function getDebugNow() { return _debugNow; }
export function setDebugNow(v) { _debugNow = v || ''; localStorage.setItem('debugNow', _debugNow); }
export function getToday() {
  if (_debugNow) return _debugNow.slice(0, 10);
  // Use LOCAL date, not UTC. toISOString() returns the UTC date, which
  // returns tomorrow once it's late evening in any timezone west of UTC
  // (PDT users hit this any time after ~5pm). All "is this date in the
  // past" checks need local-date semantics.
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
export function getNow() { return _debugNow ? new Date(_debugNow).getTime() : Date.now(); }

// ── Variant Color Map ─────────────────────────────────────
export const VARIANT_COLORS = {
  'NLH':                '#808080',
  'PLO':                '#999999',
  'PLO8':               '#8a8a8a',
  'O8':                 '#7a7a7a',
  'Limit Hold\'em':     '#6a6a6a',
  'Big O':              '#909090',
  '7-Card Stud':        '#757575',
  'Stud 8':              '#858585',
  'Razz':               '#707070',
  'HORSE':              '#9a9a9a',
  'TORSE':              '#8f8f8f',
  '2-7 Triple Draw':    '#787878',
  'NL 2-7 Single Draw': '#888888',
  'Badugi':             '#959595',
  "Dealer's Choice":    '#a0a0a0',
  'Mixed':              '#7f7f7f',
  '9-Game Mix':         '#8b8b8b',
  '8-Game Mix':         '#868686',
  '8-Game Mix (Chainsaw)': '#868686',
  'Mixed Triple Draw':  '#7c7c7c',
  'Mixed Triple Draw (x5)': '#7c7c7c',
  'OE':                 '#858585',
  'TOE':                '#808080',
  '5-Card PLO':         '#999999',
  "Big Bet Dealer's Choice": '#a0a0a0',
  'PLO/NLH Mix':        '#8a8a8a',
  'Mixed PLO':          '#909090',
  '10-Game Mix':        '#8b8b8b',
};
export function getVariantColor(v) { return VARIANT_COLORS[v] ?? '#808080'; }

/* Variant strips, coloured by FAMILY so the colour carries information rather
   than just being different: a glance sorts flop games from stud from draw
   from mixed, and the shades separate variants inside a family. VARIANT_COLORS
   above is a grey ramp and codes nothing, which is fine where the venue is
   already doing the colouring — a saved hand has no venue.

   The abbreviation is what fits a 26px vertical strip, so it is the shortest
   form a player would actually say. */
const VARIANT_FAMILIES = {
  flop:  { hue: '#2E6F9E' },
  stud:  { hue: '#B07D2B' },
  draw:  { hue: '#3F8A5F' },
  mixed: { hue: '#7A5AA8' },
};
const VARIANT_STRIPS = {
  'NLH':                { abbr: 'NLH',    fam: 'flop',  shade: 1.00 },
  'PLH':                { abbr: 'PLH',    fam: 'flop',  shade: 0.86 },
  'LO Hi':              { abbr: 'LO',     fam: 'flop',  shade: 0.72 },
  'PLO':                { abbr: 'PLO',    fam: 'flop',  shade: 1.14 },
  'PLO8':               { abbr: 'PLO8',   fam: 'flop',  shade: 1.28 },
  'O8':                 { abbr: 'O8',     fam: 'flop',  shade: 0.79 },
  'Big O':              { abbr: 'BIG O',  fam: 'flop',  shade: 1.21 },
  'PLO5':               { abbr: 'PLO5',   fam: 'flop',  shade: 1.07 },
  'PLO6':               { abbr: 'PLO6',   fam: 'flop',  shade: 1.35 },
  'PLO6 8/b':           { abbr: 'PLO6 8/B', fam: 'flop', shade: 0.93 },
  'NLO8':               { abbr: 'NLO8',   fam: 'flop',  shade: 1.42 },
  'Short Deck':         { abbr: 'SHORT',  fam: 'flop',  shade: 0.65 },
  'Stud Hi':            { abbr: 'STUD',   fam: 'stud',  shade: 1.00 },
  'Stud 8':             { abbr: 'STUD 8', fam: 'stud',  shade: 1.16 },
  'Stud Hi-Lo':         { abbr: 'STUD 8', fam: 'stud',  shade: 1.16 },
  'Razz':               { abbr: 'RAZZ',   fam: 'stud',  shade: 0.84 },
  'Action Razz':        { abbr: 'ARAZZ',  fam: 'stud',  shade: 0.80 },
  '2-7 Razz':           { abbr: 'RAZZ 7', fam: 'stud',  shade: 0.72 },
  '2-7 TD':             { abbr: '2-7 TD', fam: 'draw',  shade: 1.00 },
  'L 2-7 TD':           { abbr: '2-7 TD', fam: 'draw',  shade: 1.00 },
  'PL 2-7 TD':          { abbr: '2-7 TD', fam: 'draw',  shade: 1.00 },
  'NL 2-7 SD':          { abbr: '2-7 SD', fam: 'draw',  shade: 0.84 },
  'PL 2-7 DD':          { abbr: '2-7 DD', fam: 'draw',  shade: 0.92 },
  'Badugi':             { abbr: 'BADUGI', fam: 'draw',  shade: 1.18 },
  'PL Badugi':          { abbr: 'BADUGI', fam: 'draw',  shade: 1.18 },
  'Badeucy':            { abbr: 'BADEUCY',fam: 'draw',  shade: 1.30 },
  'Badacy':             { abbr: 'BADACY', fam: 'draw',  shade: 1.24 },
  'PL 5CD Hi':          { abbr: '5CD',    fam: 'draw',  shade: 0.72 },
  'NL 5CD Hi':          { abbr: '5CD',    fam: 'draw',  shade: 0.72 },
  'L 5CD Hi':           { abbr: '5CD',    fam: 'draw',  shade: 0.72 },
  'PL DD Hi':           { abbr: 'DD HI',  fam: 'draw',  shade: 0.78 },
  'NL A-5 SD':          { abbr: 'A-5 SD', fam: 'draw',  shade: 0.90 },
  'NLO':                { abbr: 'NLO',    fam: 'flop',  shade: 1.14 },
  'NL Big O':           { abbr: 'BIG O',  fam: 'flop',  shade: 1.21 },
  'L Big O':            { abbr: 'BIG O',  fam: 'flop',  shade: 1.21 },
  'HORSE':              { abbr: 'HORSE',  fam: 'mixed', shade: 1.00 },
  'TORSE':              { abbr: 'TORSE',  fam: 'mixed', shade: 1.14 },
  "Dealer's Choice":    { abbr: 'DC',     fam: 'mixed', shade: 0.86 },
  'Mixed':              { abbr: 'MIX',    fam: 'mixed', shade: 0.93 },
  'OFC':                { abbr: 'OFC',    fam: 'mixed', shade: 1.24 },
  'OFC Pineapple':      { abbr: 'OFC P',  fam: 'mixed', shade: 1.30 },
  'NL Pineapple':       { abbr: 'PINE',   fam: 'flop',  shade: 0.93 },
  'PL Pineapple':       { abbr: 'PINE',   fam: 'flop',  shade: 0.93 },
  'L Pineapple':        { abbr: 'PINE',   fam: 'flop',  shade: 0.93 },
  'Courchevel':         { abbr: 'COUR',   fam: 'flop',  shade: 1.00 },
  'Dramaha Hi':         { abbr: 'DRAM',   fam: 'flop',  shade: 1.10 },
  'Dramaha 2-7':        { abbr: 'DRAM 7', fam: 'flop',  shade: 1.10 },
  'Dramaha 49':         { abbr: 'DRAM 49',fam: 'flop',  shade: 1.10 },
  'Dramaha 0':          { abbr: 'DRAM 0', fam: 'flop',  shade: 1.10 },
  'Dramadugi':          { abbr: 'DRAM D', fam: 'flop',  shade: 1.10 },
  'L Dramaha Hi':       { abbr: 'DRAM',   fam: 'flop',  shade: 1.10 },
  'L Dramaha 2-7':      { abbr: 'DRAM 7', fam: 'flop',  shade: 1.10 },
  'L Dramaha 49':       { abbr: 'DRAM 49',fam: 'flop',  shade: 1.10 },
  'L Dramaha 0':        { abbr: 'DRAM 0', fam: 'flop',  shade: 1.10 },
  'L Dramadugi':        { abbr: 'DRAM D', fam: 'flop',  shade: 1.10 },
  'Omajack':            { abbr: 'OMAJ',   fam: 'flop',  shade: 1.21 },
  'Stud Regular':       { abbr: 'STUD HL',fam: 'stud',  shade: 1.08 },
  'Razzdugi':           { abbr: 'RAZZD',  fam: 'stud',  shade: 0.90 },
  'Razzdeucy':          { abbr: 'RAZZD7', fam: 'stud',  shade: 0.78 },
  'Archie 99':          { abbr: 'ARCH 99',fam: 'draw',  shade: 1.08 },
  'Archie 66':          { abbr: 'ARCH 66',fam: 'draw',  shade: 1.08 },
  'Ari':                { abbr: 'ARI',    fam: 'draw',  shade: 0.96 },
};
/* Lighten or darken the family hue by the variant's shade, in sRGB. A shade of
   1 is the family colour itself. */
function shadeHex(hex, k) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  const ch = [1, 2, 3].map(i => {
    const v = parseInt(m[i], 16) * k;
    return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  });
  return '#' + ch.join('');
}
/* "Big Easy" was this app's name for six-card PLO hi-lo until 2026-10-14; the owner's name is
   "PLO6 8/b" (also what a room's board says). Hands saved before then, shared links and the
   favourites list still say the old one, so every place a game name comes IN canonicalises it
   (saved hand load, the hands list, decodeHand, the picker's history) and the old name appears
   nowhere else. Keys are exact; the code 'BE' in an encoded hand is handled in hand-shorthand.js. */
export const LEGACY_GAME_NAMES = { 'Big Easy': 'PLO6 8/b' };
export function canonicalGameType(gameType) {
  return typeof gameType === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_GAME_NAMES, gameType)
    ? LEGACY_GAME_NAMES[gameType] : gameType;
}
/* The same hand in today's shape; the hand itself when nothing changes. Beyond the game's name, the earliest saves
   keyed an action by `playerIdx` and a result as { winner: i | -1, ... }. The export has always read those
   (hand-history/prepare.js normalizeInput); the replay read `player` alone, so such a hand played with nobody acting:
   the blinds went in and never came back. */
export function canonicalHand(hand) {
  if (!hand || typeof hand !== 'object') return hand;
  let out = hand;
  const g = canonicalGameType(hand.gameType);
  if (g !== hand.gameType) out = { ...out, gameType: g };
  const oldKey = (o) => o && o.player == null && o.playerIdx != null;
  const rekey = (o) => {
    if (!oldKey(o)) return o;
    const { playerIdx, ...rest } = o;
    return { ...rest, player: Number(playerIdx), ...(o.amount != null ? { amount: Number(o.amount) || 0 } : {}) };
  };
  if (Array.isArray(hand.streets) && hand.streets.some(s => (s?.actions || []).some(oldKey) || (s?.draws || []).some(oldKey))) {
    out = { ...out, streets: hand.streets.map(s => (s ? { ...s, actions: (s.actions || []).map(rekey), draws: (s.draws || []).map(rekey) } : s)) };
  }
  const r = hand.result;
  if (r && typeof r === 'object' && !Array.isArray(r.winners) && 'winner' in r) {
    const w = Number(r.winner);
    // -1 was a split, with no record of who: an empty list leaves it to the showdown, as an unrecorded result does.
    out = { ...out, result: { winners: Number.isInteger(w) && w >= 0 ? [{ playerIdx: w, split: false }] : [] } };
  }
  return out;
}

export function getVariantStrip(gameType) {
  gameType = canonicalGameType(gameType);
  const v = VARIANT_STRIPS[gameType];
  if (!v) return { abbr: String(gameType || '').toUpperCase().slice(0, 7), color: '#6B7280', family: 'other' };
  return { abbr: v.abbr, color: shadeHex(VARIANT_FAMILIES[v.fam].hue, v.shade), family: v.fam };
}

// ── Multi-game variant expansion ─────────────────────────
export const MULTI_GAME_MAP = {
  'HORSE':            ['LHE', 'O8', 'Razz', 'Stud Hi', 'Stud 8'],
  'OE':               ['O8', 'Stud 8'],
  'TOE':              ['2-7 TD', 'O8', 'Stud 8'],
  'TORSE':            ['2-7 TD', 'O8', 'Razz', 'Stud Hi', 'Stud 8'],
  '8-Game Mix':       ['NLH', 'PLO', '2-7 TD', 'LHE', 'O8', 'Razz', 'Stud Hi', 'Stud 8'],
  '8-Game Mix (Chainsaw)': ['NLH', 'PLO', '2-7 TD', 'LHE', 'O8', 'Razz', 'Stud Hi', 'Stud 8', 'PLO8', 'Big O'],
  '9-Game Mix':       ['NLH', 'PLO', '2-7 TD', 'LHE', 'O8', 'Razz', 'Stud Hi', 'Stud 8', 'NL 2-7 SD'],
  'Mixed Triple Draw': ['2-7 TD', 'A-5 TD', 'Badugi'],
  'Mixed Triple Draw (x5)': ['2-7 TD', 'A-5 TD', 'Badugi', 'Badeucy', 'Badacy'],
  '10-Game Mix':      ['LHE', 'O8', 'Razz', 'Stud Hi', 'Stud 8', 'NLH', 'PLO', '2-7 TD', 'Badugi', 'NL 2-7 SD'],
  'Mixed PLO':        ['PLO', 'PLO8', 'Big O'],
  'PLO/NLH Mix':      ['PLO', 'NLH'],
  "Big Bet Dealer's Choice": ['NLH', 'PLO', 'PLO8', 'Big O', 'PL 2-7 TD', 'NL 2-7 SD', 'NL 5CD'],
  "Dealer's Choice":  [
    'NLH', 'LHE', 'Razz', 'Stud Hi', 'Stud 8', 'Stud Hi-Lo',
    'PLH', 'PLO', 'PLO8', 'PL 2-7 TD', 'Big O', 'LO Hi',
    'O8', 'L 2-7 TD', 'A-5 TD', 'Badugi', 'Badeucy', 'Badacy',
    'NL 2-7 SD', 'PL 5CD Hi', '2-7 Razz'
  ],
  // Named by the WSOP event title rather than by game_variant (which is just 'Mixed').
  'Poker Players Championship': ['NLH', 'PLO', '2-7 TD', 'LHE', 'O8', 'Razz', 'Stud Hi', 'Stud 8', 'NL 2-7 SD', 'PLO8'],
  'Mixed Big Bet':    ['NLH', 'PLO', 'PLO8', 'Big O', 'PL 2-7 TD', 'NL 2-7 SD', 'PL 5CD Hi'],
};

export const PILL_DISPLAY = {
  "Limit Hold'em": 'LHE', '7-Card Stud': 'Stud Hi',
  '2-7 Triple Draw': '2-7 TD', 'NL 2-7 Single Draw': 'NL 2-7 SD',
};
export function pillName(g) { return PILL_DISPLAY[g] || g; }

/* ── What game is this event? ONE answer for every shape the feeds send ──
   describeGame(game_variant, event_name) -> { label, games } | null
     label  the name to show: the mix's own name ("9-Game Mix", "HORSE", "Dealer's Choice")
            or the single game ("PLO", "NL 2-7 SD")
     games  the mix's component games, [] for a single game or a mix nobody has spelled out

   The feeds describe one mix many ways. game_variant may name it ('9-Game Mix'), or say only
   'Mixed' and leave the event title to name it ("9-Game Mixed Championship", "Mixed 8-Game
   Championship High Roller", "The Sunday Mixer (9-game)", "T.O.R.S.E.", "Big Bet Mixed Dealers
   Choice"), or list the games ("Mixed Triple Draw (2-7, A-5, Badugi)", "NLH/PLO Mix"). So the
   title is normalised once (dotted acronyms closed up, "N Game"/"N-game Mixed" -> "N-Game Mix",
   "Dealers" -> "Dealer's") and then matched against MULTI_GAME_MAP's own keys, longest first —
   a mix added to the map is recognised in titles with no new code. An N-game mix the map does
   not know ("7-Game Mix") keeps its name with whatever games the title lists. The old version
   special-cased a handful of titles and, for everything else, split the title after "Mixed" on
   commas — so "9-Game Mixed Championship" rendered as plain "MIXED" and "Mixed 8-Game
   Championship High Roller - Final" became one 40-character "game". */
const MIX_KEYS = Object.keys(MULTI_GAME_MAP).sort((a, b) => b.length - a.length);
/* Word-bounded, case-insensitive. A leading group rather than a lookbehind, which iOS 15's
   JavaScriptCore rejects at parse time. */
const MIX_KEY_RE = Object.fromEntries(MIX_KEYS.map(k =>
  [k, new RegExp("(^|[^\\w'])" + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "(?![\\w'])", 'i')]));

function canonMixTitle(name) {
  return String(name || '')
    .replace(/[‘’]/g, "'")
    .replace(/\b(?:[A-Za-z]\.){2,}[A-Za-z]?\.?/g, m => m.replace(/\./g, ''))     // H.O.R.S.E. -> HORSE
    .replace(/\b(\d{1,2})\s*-?\s*games?\b(?:\s+mix(?:ed)?\b)?/gi, '$1-Game Mix') // 9 Game Mixed -> 9-Game Mix
    .replace(/\bdealers\b/gi, "Dealer's")
    .replace(/\bmixed\s+(?=dealer's choice)/gi, '');                             // Big Bet Mixed Dealer's Choice
}

/* Every game a mix list names, and the long names the feeds also write, longest first, each word-bounded as
   MIX_KEY_RE is. */
const KNOWN_GAMES = [...new Set([
  ...Object.values(MULTI_GAME_MAP).flat(), ...Object.keys(PILL_DISPLAY),
  'PLO5', 'PLO6', '5-Card PLO', 'Omaha', "Hold'em", 'Stud', 'Short Deck',
])].sort((a, b) => b.length - a.length);
const KNOWN_GAME_RE = KNOWN_GAMES.map(g => [g, new RegExp("(^|[^\\w'])" + g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "(?![\\w'])", 'i')]);
/* The game one piece of a split title names (owner, 2026-11-30, of "High Roller PLO/NLH", whose open card listed
   "High Roller PLO" and "NLH": "This should just say PLO and NLH"): the piece itself when it is a game, else the
   longest game inside it, else the piece as it was. */
function gameIn(piece) {
  const t = String(piece || '').trim();
  if (!t) return t;
  const hit = KNOWN_GAME_RE.find(([g, re]) => g.toLowerCase() === t.toLowerCase() || re.test(t));
  return hit ? hit[0] : t;
}

/* The games a title spells out: "Mixed: A, B", "(A, B, C)", "A / B / C" or "A/B Mix", each piece the game it names. */
function listedGames(name) {
  // A buy-in in the title ("$25,000 High Roller PLO/NLH") goes first: its comma stopped every pattern below.
  const s = String(name || '').replace(/\$\s?\d[\d,]*(?:\.\d+)?\s*[kK]?(?![\w])/g, ' ').replace(/\s+/g, ' ').trim();
  const split = t => t.split(/\s*[,/]\s*/).map(x => pillName(gameIn(x))).filter(Boolean);
  for (const re of [/mixed:\s*(.+)$/i, /\(([^()]*[,/][^()]*)\)/, /^(?:mixed\s+)?([^():,]+?\/[^():,]+?)(?:\s+mix(?:ed)?)?$/i]) {
    const m = s.match(re);
    if (m) { const list = split(m[1]); if (list.length >= 2) return list; }
  }
  return [];
}

/* The games a structure sheet lists for the event (the feed's `mix_games`, owner 2026-11-21: "When we have a
   structure that says which games are in the mix the expanded card should show them in the same way horse does"):
   an array, or the JSON text the tournaments column stores; null unless it names two games or more. */
function sheetGames(mixGames) {
  let v = mixGames;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
  if (!Array.isArray(v)) return null;
  const games = [...new Set(v.map(g => String(g || '').trim()).filter(Boolean))];
  return games.length >= 2 ? games : null;
}

/* With `mixGames` (the sheet's list), the games are the sheet's, in its tables' order: Wynn's "Mixed Wynn
   Championship" is nine games no title or variant names, and its TORSE rows come with game_variant HORSE. The
   label is the mix the title names, else what the event is otherwise called ("Mixed"). */
export function describeGame(gameVariant, eventName, mixGames) {
  const listed = sheetGames(mixGames);
  const base = describeGameFromNames(gameVariant, eventName);
  if (!listed) return base;
  const key = MIX_KEYS.find(k => MIX_KEY_RE[k].test(canonMixTitle(eventName)));
  return { label: key || (base && base.label) || 'Mixed', games: listed };
}

function describeGameFromNames(gameVariant, eventName) {
  const variant = String(gameVariant || '').trim();
  if (MULTI_GAME_MAP[variant]) return { label: variant, games: MULTI_GAME_MAP[variant] };
  // The variant is a mix (or no answer at all) — the title gets to say which one.
  const mixVariant = !variant || variant === 'Mixed' || /mix|choice|\//i.test(variant);
  const title = canonMixTitle(eventName);
  // A title that declares an N-game mix outranks a single-game variant ("10 Game Mix (HORSE-NLH-
  // PLO-...)" is stored as PLO).
  const nGame = title.match(/\b(\d{1,2})-Game Mix\b/);
  // So does one that calls itself a mix: "Mixed Triple Draw (A-5, 2-7, Badugi)" is stored as
  // 2-7 Triple Draw. It only wins if it names or lists the games — "Mixed-Max NLH" stays NLH.
  const titleSaysMix = /\bmix(ed)?\b/i.test(title);
  if (mixVariant || nGame || titleSaysMix) {
    const key = MIX_KEYS.find(k => MIX_KEY_RE[k].test(title));
    if (key) return { label: key, games: MULTI_GAME_MAP[key] };
    if (nGame) return { label: `${nGame[1]}-Game Mix`, games: listedGames(eventName) };
    const games = listedGames(eventName);
    const ownName = mixVariant && variant && variant !== 'Mixed' ? variant : 'Mixed';
    if (games.length) return { label: ownName, games };
    if (mixVariant) return variant ? { label: ownName, games: [] } : null;
  }
  return { label: pillName(variant), games: [] };
}

/* The games to offer for an event: the component games of a mix, else its one game. */
export function getGamePills(gameVariant, eventName, mixGames) {
  const d = describeGame(gameVariant, eventName, mixGames);
  if (!d) return [];
  return d.games.length ? d.games : [d.label];
}

export const HAND_CONFIG_DEFAULT = { heroCards: 2, hasBoard: true, boardMax: 5, betting: 'nl', heroPlaceholder: 'AKhd', boardPlaceholder: 'QJ6hch' };

// Any structure for any game (owner, 2026-12-04): hand.betting and the readers' helpers (utils/betting-structure.js).
export { STRUCTURE_BETTING, bettingConfig, nameWithBetting } from './betting-structure.js';

export const HAND_CONFIG = {
  'NLH':      { heroCards: 2, hasBoard: true, boardMax: 5, betting: 'nl', heroPlaceholder: 'AKhd', boardPlaceholder: 'QJ6hch' },
  'LHE':      { heroCards: 2, hasBoard: true, boardMax: 5, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'AKhd', boardPlaceholder: 'QJ6hch' },
  'PLO':      { heroCards: 4, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'AKQ9hdcs', boardPlaceholder: 'J72hds' },
  'PLO8':     { heroCards: 4, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'A2KQhdcs', boardPlaceholder: 'J72hds' },
  'O8':       { heroCards: 4, hasBoard: true, boardMax: 5, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'A2KQhdcs', boardPlaceholder: 'J72hds' },
  'Big O':    { heroCards: 5, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'AK2Q9hdcsd', boardPlaceholder: 'J72hds' },
  // Five- and six-card Omaha. All Omaha games play exactly two hole cards (poker-engine.js).
  'PLO5':     { heroCards: 5, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'AKQ98hdcsd', boardPlaceholder: 'J72hds' },
  'PLO6':     { heroCards: 6, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'AKQ987hdcsdd', boardPlaceholder: 'J72hds' },
  // Six-card PLO hi-lo, 8-or-better low (the replayer's "Big Easy" until 2026-10-14).
  'PLO6 8/b': { heroCards: 6, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'A2KQ98hdcsdd', boardPlaceholder: 'J72hds' },
  // No-limit Omaha hi-lo, 8-or-better low.
  'NLO8':     { heroCards: 4, hasBoard: true, boardMax: 5, betting: 'nl', heroPlaceholder: 'A2KQhdcs', boardPlaceholder: 'J72hds' },
  // 6+ Hold'em: 36 cards (the twos to fives out), a flush beats a full house, A-6-7-8-9 is the
  // lowest straight (poker-engine.js SHORT_DECK_RULES). `shortDeck` is what the card pickers read.
  'Short Deck': { heroCards: 2, hasBoard: true, boardMax: 5, betting: 'nl', shortDeck: true, heroPlaceholder: 'AKhd', boardPlaceholder: 'J76hds' },
  'Razz':     { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, isStud: true, heroPlaceholder: 'A23x4567xhdscx' },
  // Action Razz (owner, 2026-11-28): Razz, but only a hand with a J, Q or K in its seven wins while anyone holds one.
  'Action Razz': { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, isStud: true, heroPlaceholder: 'A23x4567xhdscx' },
  'Stud Hi':  { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, isStud: true, heroPlaceholder: 'A9xxAKQJThdcsx' },
  'Stud 8':   { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, isStud: true, heroPlaceholder: 'A234567hdcshds' },
  '2-7 TD':   { heroCards: 5, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: '23457hdcss' },
  'NL 2-7 SD':{ heroCards: 5, hasBoard: false, boardMax: 0, betting: 'nl', heroPlaceholder: '23457hdcss' },
  'Badugi':   { heroCards: 4, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'A234hdcs' },
  'A-5 TD':   { heroCards: 5, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'A2345hdcss' },
  'OFC Pineapple': { heroCards: 13, hasBoard: false, boardMax: 0, betting: 'nl', heroPlaceholder: 'AKQ...' },
  'OFC':          { heroCards: 13, hasBoard: false, boardMax: 0, isStud: false, category: 'ofc', heroPlaceholder: '' },
  'PLH':      { heroCards: 2, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'AKhd', boardPlaceholder: 'QJ6hch' },
  'Stud Hi-Lo': { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, isStud: true, heroPlaceholder: 'A234567hdcshds' },
  'LO Hi':    { heroCards: 4, hasBoard: true, boardMax: 5, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'AKQ9hdcs', boardPlaceholder: 'J72hds' },
  'PL 2-7 TD':{ heroCards: 5, hasBoard: false, boardMax: 0, betting: 'pl', heroPlaceholder: '23457hdcss' },
  // The double draws (owner, 2026-11-27: "add Pot Limit 2-7 Double Draw and Pot Limit Double Draw Hi"): two draws.
  'PL 2-7 DD':{ heroCards: 5, hasBoard: false, boardMax: 0, betting: 'pl', heroPlaceholder: '23457hdcss' },
  'PL DD Hi': { heroCards: 5, hasBoard: false, boardMax: 0, betting: 'pl', heroPlaceholder: 'AKQJT hdcss' },
  // Limit 5-Card Draw: a small bet before the draw, a big bet after it. Pot Limit Badugi (owner, 2026-11-27).
  'L 5CD Hi': { heroCards: 5, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0], raiseCap: 4, heroPlaceholder: 'AKQJT hdcss' },
  'PL Badugi':{ heroCards: 4, hasBoard: false, boardMax: 0, betting: 'pl', heroPlaceholder: 'A234hdcs' },
  'L 2-7 TD': { heroCards: 5, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: '23457hdcss' },
  'Badeucy':  { heroCards: 5, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: '23457hdcss' },
  'Badacy':   { heroCards: 5, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'A2345hdcss' },
  'PL 5CD Hi':{ heroCards: 5, hasBoard: false, boardMax: 0, betting: 'pl', heroPlaceholder: 'AKQJT hdcss' },
  'NL 5CD Hi':{ heroCards: 5, hasBoard: false, boardMax: 0, betting: 'nl', heroPlaceholder: 'AKQJT hdcss' },
  'NL A-5 SD':{ heroCards: 5, hasBoard: false, boardMax: 0, betting: 'nl', heroPlaceholder: 'A2345hdcss' },
  'NLO':      { heroCards: 4, hasBoard: true, boardMax: 5, betting: 'nl', heroPlaceholder: 'AKQ9hdcs', boardPlaceholder: 'J72hds' },
  'NL Big O': { heroCards: 5, hasBoard: true, boardMax: 5, betting: 'nl', heroPlaceholder: 'AK2Q9hdcsd', boardPlaceholder: 'J72hds' },
  'L Big O':  { heroCards: 5, hasBoard: true, boardMax: 5, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'AK2Q9hdcsd', boardPlaceholder: 'J72hds' },
  '2-7 Razz': { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, isStud: true, heroPlaceholder: '23x45x7TKhdscx' },
  'NL Stud Hi':  { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'nl', isStud: true, heroPlaceholder: 'A9xxAKQJThdcsx' },
  'NL Stud 8':   { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'nl', isStud: true, heroPlaceholder: 'A234567hdcshds' },
  'NL Razz':     { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'nl', isStud: true, heroPlaceholder: 'A23x4567xhdscx' },
  'PL Stud Hi':  { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'pl', isStud: true, heroPlaceholder: 'A9xxAKQJThdcsx' },
  'PL Stud 8':   { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'pl', isStud: true, heroPlaceholder: 'A234567hdcshds' },
  'PL Razz':     { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'pl', isStud: true, heroPlaceholder: 'A23x4567xhdscx' },
  /* The games of 2026-11-05 (docs/replayer-hidden-games.md). Beyond the usual fields:
     drawAfter: the street whose betting a draw follows, in a game with a board too (Dramaha after the flop).
     discardOnly: that draw only throws cards away, nothing comes back (Pineapple); showCards is what is left to show.
     doorBoard: community cards dealt before the first bet (Courchevel's first flop card, Ari's one card). */
  'NL Pineapple': { heroCards: 3, showCards: 2, drawAfter: 0, discardOnly: true, hasBoard: true, boardMax: 5, betting: 'nl', heroPlaceholder: 'AKQhdc', boardPlaceholder: 'QJ6hch' },
  'PL Pineapple': { heroCards: 3, showCards: 2, drawAfter: 0, discardOnly: true, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'AKQhdc', boardPlaceholder: 'QJ6hch' },
  'L Pineapple':  { heroCards: 3, showCards: 2, drawAfter: 0, discardOnly: true, hasBoard: true, boardMax: 5, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'AKQhdc', boardPlaceholder: 'QJ6hch' },
  'Courchevel':   { heroCards: 5, doorBoard: 1, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'AKQ98hdcsd', boardPlaceholder: 'J7hd' },
  'Stud Regular': { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, isStud: true, heroPlaceholder: 'A234567hdcshds' },
  'Razzdugi':     { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, isStud: true, heroPlaceholder: 'A23x4567xhdscx' },
  'Razzdeucy':    { heroCards: 7, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, isStud: true, heroPlaceholder: '23x45x7TKhdscx' },
  'Archie 99':    { heroCards: 5, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'A2345hdcss' },
  'Archie 66':    { heroCards: 5, hasBoard: false, boardMax: 0, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'A2345hdcss' },
  'Ari':          { heroCards: 5, doorBoard: 1, hasBoard: false, boardMax: 1, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'A2345hdcss' },
  'Dramaha Hi':   { heroCards: 5, drawAfter: 1, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'AKQ98hdcsd', boardPlaceholder: 'J72hds' },
  'Dramaha 2-7':  { heroCards: 5, drawAfter: 1, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: '23457hdcsd', boardPlaceholder: 'J72hds' },
  'Dramaha 49':   { heroCards: 5, drawAfter: 1, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'TT998hdcsd', boardPlaceholder: 'J72hds' },
  'Dramaha 0':    { heroCards: 5, drawAfter: 1, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'KQJA2hdcsd', boardPlaceholder: 'J72hds' },
  'Dramadugi':    { heroCards: 5, drawAfter: 1, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'A234Khdcss', boardPlaceholder: 'J72hds' },
  // Limit Dramaha: the small bet before the flop and on it, the draw, the big bet on the turn and river.
  'L Dramaha Hi':  { heroCards: 5, drawAfter: 1, hasBoard: true, boardMax: 5, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'AKQ98hdcsd', boardPlaceholder: 'J72hds' },
  'L Dramaha 2-7': { heroCards: 5, drawAfter: 1, hasBoard: true, boardMax: 5, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: '23457hdcsd', boardPlaceholder: 'J72hds' },
  'L Dramaha 49':  { heroCards: 5, drawAfter: 1, hasBoard: true, boardMax: 5, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'TT998hdcsd', boardPlaceholder: 'J72hds' },
  'L Dramaha 0':   { heroCards: 5, drawAfter: 1, hasBoard: true, boardMax: 5, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'KQJA2hdcsd', boardPlaceholder: 'J72hds' },
  'L Dramadugi':   { heroCards: 5, drawAfter: 1, hasBoard: true, boardMax: 5, betting: 'fl', flSmallStreets: [0, 1], raiseCap: 4, heroPlaceholder: 'A234Khdcss', boardPlaceholder: 'J72hds' },
  'Omajack':      { heroCards: 5, hasBoard: true, boardMax: 5, betting: 'pl', heroPlaceholder: 'AKQ98hdcsd', boardPlaceholder: 'J72hds' },
};

// ── Venue Color + Abbreviation Map ───────────────────────
export const VENUE_MAP = {
  'Horseshoe / Paris Las Vegas': { abbr: 'WSOP',  color: '#a63030', longName: 'WSOP Horseshoe / Paris' },
  'Horseshoe Las Vegas':         { abbr: 'WSOP',  color: '#a63e30', longName: 'WSOP Horseshoe' },
  'Paris Las Vegas':             { abbr: 'PRS',   color: '#a64c30', longName: 'Paris Las Vegas' },
  'Wynn Las Vegas':              { abbr: 'WYNN',  color: '#ad1f1f', longName: 'Wynn Summer Classic' },
  'Wynn':                        { abbr: 'WYNN',  color: '#ad301f', longName: 'Wynn Summer Classic' },
  'Aria':                        { abbr: 'ARIA',  color: '#5730a4', longName: 'Aria Resort & Casino' },
  'Aria Resort & Casino':        { abbr: 'ARIA',  color: '#6530a4', longName: 'Aria Resort & Casino' },
  'Resorts World':               { abbr: 'RESORTS WORLD', color: '#a65930', longName: 'Resorts World Las Vegas' },
  'Venetian':                    { abbr: 'VENETIAN',   color: '#570f0f', longName: 'Venetian Poker Series' },
  'Venetian DeepStack Extravaganza': { abbr: 'VENETIAN', color: '#57170f', longName: 'Venetian DeepStack Extravaganza' },
  'Golden Nugget':               { abbr: 'GOLDEN NUGGET', color: '#856917', longName: 'Golden Nugget' },
  'South Point':                 { abbr: 'SOUTH POINT', color: '#704121', longName: 'South Point Hotel & Casino' },
  'Orleans':                     { abbr: 'ORLEANS', color: '#af491f', longName: 'The Orleans' },
  'MGM Grand':                   { abbr: 'MGM GRAND', color: '#167f3d', longName: 'MGM Grand' },
  'MGM National Harbor':         { abbr: 'MGM NH',    color: '#94711a', longName: 'MGM National Harbor' },
  'Irish Poker Open':            { abbr: 'IPO',       color: '#1a6b3c', longName: 'Irish Poker Open' },
  'Irish Poker Open 2027':       { abbr: 'IPO',       color: '#1a6b3c', longName: 'Irish Poker Open' },
  'Irish Open Marrakech 2026':   { abbr: 'MARRAKECH', color: '#9b1c1c', longName: 'Irish Open Marrakech' },
  'Personal':                    { abbr: 'PERSONAL',  color: '#2064b6', longName: 'Personal' },
  'Turning Stone Casino':        { abbr: 'TURNING STONE', color: '#761515', longName: 'WSOPC Turning Stone' },
  'Texas Card House':            { abbr: 'TCH', color: '#a0522d', longName: 'WSOPC Austin' },
  'Caesars Palace':              { abbr: 'CAESARS', color: '#8f721d', longName: 'Caesars Palace' },
  'Seminole Hard Rock':          { abbr: 'HARD ROCK', color: '#178383', longName: 'Seminole Hard Rock' },
  'WSOP Europe':                 { abbr: 'WSOPE', color: '#1a3c6e', longName: 'WSOP Europe' },
  'WSOP Online':                 { abbr: 'WSOP.COM', color: '#186e86', longName: 'WSOP Online' },
  'WSOP.com':                    { abbr: 'WSOP.COM', color: '#186186', longName: 'WSOP Online' },
  'Borgata':                     { abbr: 'BORGATA', color: '#6b21a8', longName: 'Borgata Spring Poker Open' },
  'Foxwoods':                    { abbr: 'FOXWOODS', color: '#482681', longName: 'Foxwoods Poker Classic' },
  'Thunder Valley':              { abbr: 'THUNDER VALLEY', color: '#93711a', longName: 'Thunder Valley Poker Series' },
  'Bellagio':                    { abbr: 'BELLAGIO', color: '#93712b', longName: 'Bellagio' },
  'Lodge Poker Club':            { abbr: 'LODGE', color: '#25641d', longName: 'Lodge Championship Series' },
  'bestbet Jacksonville':        { abbr: 'BESTBET', color: '#2061b6', longName: 'bestbet Jacksonville' },
  "Bally's Lake Tahoe":          { abbr: 'BALLY\'S', color: '#b52020', longName: 'WSOPC Lake Tahoe' },
  "Harrah's Cherokee":           { abbr: 'CHEROKEE', color: '#b62074', longName: 'WSOPC Cherokee' },
  'WSOPC Cherokee':              { abbr: 'CHEROKEE', color: '#b62063', longName: 'WSOPC Cherokee' },
  'Choctaw Casino':              { abbr: 'CHOCTAW', color: '#b62020', longName: 'WSOPC Choctaw' },
  'Horseshoe Tunica':            { abbr: 'TUNICA', color: '#205db6', longName: 'WSOPC Tunica' },
  'WSOPC Horseshoe Las Vegas':   { abbr: 'WSOPC-LV', color: '#9c6d1b', longName: 'WSOPC Horseshoe LV' },

  // ── MTT-feed series → their actual poker room ───────────
  // The watcher names each "venue" after the SERIES, so the raw feed value is a series
  // title ("Potomac Summer Poker Open '26"). The strip should say where you are playing,
  // so these map series → property. Property names come from the watcher's own
  // series_directory table (PokerAtlas venue_name), not from guessing at series titles —
  // which matters: "Hard Rock Fall Classic" is Cincinnati, not Seminole, and all four
  // Grind Series run at Borgata.
  //
  // Series at the same property deliberately share an abbreviation and color; that IS the
  // venue identity. Rooms the app already knew (Wynn, Borgata, Venetian, Cherokee, MGM NH,
  // Turning Stone, TCH, bestbet, Lodge, Tunica) keep their established colors.
  // longName keeps a "WSOPC " prefix for circuit stops — isRingEvent keys on it.
  "MSPT '26 Indiana Poker State Championship":              { abbr: 'AMERISTAR',        color: '#683d12', longName: 'Ameristar Casino East Chicago' },
  '2026 WPT bestbet Scramble':                              { abbr: 'BESTBET',          color: '#204fb6', longName: 'bestbet Jacksonville' },
  '2026-27 WSOP International Circuit Mexico':              { abbr: 'BIG BOLA',         color: '#188918', longName: 'WSOPC Big Bola Casinos Santa Fe' },
  'The Borgata Big, Big Series':                            { abbr: 'BORGATA',          color: '#7b21a8', longName: 'Borgata Hotel Casino & Spa' },
  // Hand-imported from Borgata's own schedule sheets (2026-10-09): PokerAtlas never listed it.
  'Borgata Fall Poker Open 2026':                           { abbr: 'BORGATA',          color: '#6b21a8', longName: 'Borgata Hotel Casino & Spa' },
  // Its BetMGM online companion schedule, imported alongside (is_online rows, site 'betmgm').
  'BetMGM Fall Poker Open 2026':                            { abbr: 'BETMGM',           color: '#a8874f', longName: 'BetMGM Poker' },
  "The Mini Grind Series - Aug. '26":                       { abbr: 'BORGATA',          color: '#8a21a8', longName: 'Borgata Hotel Casino & Spa' },
  "The Mini Grind Series - Sept. '26":                      { abbr: 'BORGATA',          color: '#9a21a8', longName: 'Borgata Hotel Casino & Spa' },
  "The Pure Grind Series: Alpha Stack Madness - Aug. '26":  { abbr: 'BORGATA',          color: '#a821a6', longName: 'Borgata Hotel Casino & Spa' },
  "The Pure Grind Series: Super Seat Re-Up - Sept. '26":    { abbr: 'BORGATA',          color: '#a82196', longName: 'Borgata Hotel Casino & Spa' },
  'RGPS: Golden Expedition-Louisville/S. Indiana':          { abbr: 'CAESARS SO IN',    color: '#121b68', longName: 'Caesars Southern Indiana' },
  '2026-27 WSOPC Virgnia':                                  { abbr: 'CAESARS VA',       color: '#5f1c52', longName: 'WSOPC Caesars Virginia' },
  "Battle For The Chalice - Aug. '26":                      { abbr: 'CAESARS VA',       color: '#5f1c4a', longName: 'Caesars Virginia' },
  "Deep NLH - Aug. '26":                                    { abbr: 'CANTERBURY',       color: '#2c1268', longName: 'Canterbury Park' },
  '2026-27 WSOP International Circuit Slovakia':            { abbr: 'BRATISLAVA',       color: '#841f55', longName: 'WSOPC Card Casino Bratislava' },
  '2026-27 WSOP International Circuit Malta':               { abbr: 'CASINO MALTA',     color: '#248097', longName: 'WSOPC Casino Malta' },
  '2026 Summer Poker Open':                                 { abbr: 'CHAMPIONS',        color: '#772245', longName: 'Champions Club' },
  'Queens & Cards Weekend':                                 { abbr: 'CHAMPIONS',        color: '#77223b', longName: 'Champions Club' },
  'CSOP 2026':                                              { abbr: 'CHICAGO CHAR',     color: '#b6204d', longName: 'Chicago Charitable Games' },
  '$250,000 Multi-Room Mayhem IV Part 1':                   { abbr: 'DAYTONA',          color: '#26837a', longName: 'Daytona Beach Racing and Card Club' },
  '2026 RUNGOOD AND THE GOLDEN EXPEDITION SERIES':          { abbr: 'DOWNSTREAM',       color: '#207ab6', longName: 'Downstream Casino' },
  'Elite 20K GTD':                                          { abbr: 'ELITE MCALLEN',    color: '#717b16', longName: 'Elite Poker Lounge Mcallen' },
  '2026 Great Lakes Poker Classic - Summer':                { abbr: 'FIREKEEPERS',      color: '#295dad', longName: 'FireKeepers Casino' },
  "MSPT '26 Spade Poker Championship":                      { abbr: 'FIREKEEPERS',      color: '#294ead', longName: 'FireKeepers Casino' },
  '2026-27 WSOP International Circuit Liechtenstein':       { abbr: 'LIECHTENSTEIN',    color: '#268370', longName: 'WSOPC Grand Casino Liechtenstein' },
  'Série Estivale':                                         { abbr: 'WOLINAK',          color: '#188925', longName: 'Grand Royal Wolinak Casino' },
  'RunGood Events: NorCal Poker Championships':             { abbr: 'GRATON',           color: '#1c4a5f', longName: 'Graton Resort & Casino' },
  'Hard Rock Fall Classic':                                 { abbr: 'HR CINCINNATI',    color: '#b6206c', longName: 'Hard Rock Casino Cincinnati' },
  '2026-27 WSOPC Tulsa-Summer':                             { abbr: 'HR TULSA',         color: '#268183', longName: 'WSOPC Hard Rock Tulsa' },
  '2026-27 WSOPC Atlantic City':                            { abbr: 'HARRAHS AC',       color: '#9c1c5c', longName: "WSOPC Harrah's Atlantic City" },
  '2026-27 WSOPC Cherokee-Summer':                          { abbr: 'CHEROKEE',         color: '#b62051', longName: "WSOPC Harrah's Cherokee" },
  "Columbus Quarterly Series - Sept. '26":                  { abbr: 'HC COLUMBUS',      color: '#188932', longName: 'Hollywood Casino Columbus' },
  '2026 Louisiana State Poker Championship':                { abbr: 'BOSSIER CITY',     color: '#1e7fa9', longName: 'Horseshoe Casino Bossier City' },
  '2026-27 WSOPC Tunica-Summer':                            { abbr: 'TUNICA',           color: '#204bb6', longName: 'WSOPC Horseshoe Casino Tunica' },
  "MSPT '26 Cleveland-Summer":                              { abbr: 'JACK CLEVELAND',   color: '#681212', longName: 'JACK Cleveland Casino' },
  "$100K Road to Riches - Aug. '26":                        { abbr: 'LIVE! PHILLY',     color: '#4a1c5f', longName: 'Live! Casino Philadelphia' },
  "$200K Multi-Flight - Aug. '26":                          { abbr: 'LIVE! PHILLY',     color: '#521c5f', longName: 'Live! Casino Philadelphia' },
  '2026 MEGA Monster $1.5 MIllion Guaranteed':              { abbr: 'LODGE',            color: '#1d641d', longName: 'Lodge Card Club Austin' },
  '2026 Maryland State Poker Championship':                 { abbr: 'MD LIVE!',         color: '#ad2992', longName: 'Maryland Live! Casino at Arundel Mills' },
  'MSPC Warm-Up':                                           { abbr: 'MD LIVE!',         color: '#ad2983', longName: 'Maryland Live! Casino at Arundel Mills' },
  "Potomac Summer Poker Open '26":                          { abbr: 'MGM NH',           color: '#877518', longName: 'MGM National Harbor' },
  "Summer Showdown '26":                                    { abbr: 'MOHEGAN SUN',      color: '#2020b6', longName: 'Mohegan Sun' },
  'SUMMER SIZZLE SERIES 2':                                 { abbr: 'OCALABETS',        color: '#1c425f', longName: 'OcalaBetS' },
  '2026 Summer Showdown':                                   { abbr: 'ONE-EYED JACKS',   color: '#b65c20', longName: 'One-Eyed Jacks' },
  '$250,000 Multi-Room Mayhem IV Part 2':                   { abbr: 'ORANGE CITY',      color: '#174d82', longName: 'Orange City Racing & Card Club' },
  'AUGUST CLASSIC':                                         { abbr: 'OXFORD DOWNS',     color: '#824d17', longName: 'Oxford Downs Poker Room' },
  '2026 RunGood Golden Expedition':                         { abbr: 'PALACE POKER',     color: '#774d22', longName: 'Palace Poker' },
  'RunGood Main Event Satellite':                           { abbr: 'PALACE POKER',     color: '#775722', longName: 'Palace Poker' },
  'RunGood Mystery Bounty Satellite':                       { abbr: 'PALACE POKER',     color: '#776122', longName: 'Palace Poker' },
  '2026 Legends of Poker':                                  { abbr: 'THE BIKE',         color: '#b620b6', longName: 'Parkwest Bicycle Casino' },
  'Big Stax XXXIX':                                         { abbr: 'PARX',             color: '#126812', longName: 'Parx Casino' },
  'MSPT Canadian Poker Championship':                       { abbr: 'PLAYGROUND',       color: '#677d16', longName: 'Playground Poker Club' },
  'WSOP Super Circuit Canada':                              { abbr: 'PLAYGROUND',       color: '#5b7d16', longName: 'WSOPC Playground Poker Club' },
  'The Wild West Poker Tour 2026':                          { abbr: 'PORTLAND',         color: '#174182', longName: 'Portland Meadows' },
  "August '26 Deep Stack Special":                          { abbr: 'HARD ROCK',        color: '#177683', longName: 'Seminole Hard Rock Hollywood' },
  "Seminole Hard Rock Poker Open '26":                      { abbr: 'HARD ROCK',        color: '#176a83', longName: 'Seminole Hard Rock Hollywood' },
  'Tampa Deepstacks Challenge August 2026':                 { abbr: 'HR TAMPA',         color: '#1e6fa9', longName: 'Seminole Hard Rock Tampa' },
  '2026 Deadwood Shootout':                                 { abbr: 'SILVERADO',        color: '#3120b6', longName: 'Silverado Franklin Casino' },
  '2026 Wild West Outlaw Series':                           { abbr: 'SILVERADO',        color: '#4320b6', longName: 'Silverado Franklin Casino' },
  'WPT Australia-Sydney':                                   { abbr: 'STAR SYDNEY',      color: '#188840', longName: 'Star Casino Sydney' },
  '2026 Arizona State Poker Championship':                  { abbr: 'TALKING STICK',    color: '#204db6', longName: 'Talking Stick Resort' },
  "Anniversary Weekend At TCH Austin '26":                  { abbr: 'TCH AUSTIN',       color: '#927022', longName: 'TCH Social Austin' },
  "Deaf Poker Tour At TCH Austin '26":                      { abbr: 'TCH AUSTIN',       color: '#897520', longName: 'TCH Social Austin' },
  'Trailblazer Satellite Leaderboard':                      { abbr: 'TCH DALLAS',       color: '#445f1c', longName: 'Texas Card House Dallas' },
  'Trailblazer Tour Season III':                            { abbr: 'TCH DALLAS',       color: '#3c5f1c', longName: 'Texas Card House Dallas' },
  'Trailblazer Tour Season III':                            { abbr: 'TCH DALLAS',       color: '#345f1c', longName: 'Texas Card House Dallas' },
  '2026 RGPS Golden Expedition':                            { abbr: 'THE BARREL',       color: '#954523', longName: 'The Barrel Social Club' },
  'Dania $100K Multi Flight August 2026':                   { abbr: 'DANIA BEACH',      color: '#208748', longName: 'The Casino @ Dania Beach' },
  'FINAL SIEGE 1OK GTD':                                    { abbr: 'WAR ROOM',         color: '#121268', longName: 'The War Room' },
  '2026-27 WSOPC Upstate NY-Fall':                          { abbr: 'TURNING STONE',    color: '#762015', longName: 'WSOPC Turning Stone Casino' },
  'DeepStack Extravaganza III 2026':                        { abbr: 'VENETIAN',         color: '#57200f', longName: 'Venetian Las Vegas' },
  'DeepStack Showdown (August) 2026':                       { abbr: 'VENETIAN',         color: '#57280f', longName: 'Venetian Las Vegas' },
  '2026 Summer Poker Round Up':                             { abbr: 'WILDHORSE',        color: '#a630a6', longName: 'Wildhorse Casino' },
  '2026 Wynn Fall Classic':                                 { abbr: 'WYNN',             color: '#ad401f', longName: 'Wynn Las Vegas' },
  'Wynn Signature Series August 2026':                      { abbr: 'WYNN',             color: '#ad511f', longName: 'Wynn Las Vegas' },
  // WPT World Championship at Wynn (Nov 27 – Dec 21, 2026). Added manually as a bridge from the
  // published festival schedule ahead of PokerAtlas listing it; the mtt-feed supersedes the bridge
  // once PokerAtlas carries the series (see server.js supersedeBridge). Same string is what the feed
  // will file it under ("2026 <series>"), so this entry keeps working after the handoff.
  '2026 WPT World Championship':                            { abbr: 'WYNN WPT',         color: '#ad621f', longName: 'Wynn Las Vegas' },

  // WSOP Circuit stops (wsop-circuit source, not PokerAtlas — no series_directory row,
  // so the room comes from the series title itself). Rooms the map already knows reuse
  // their abbreviation and color; Gran Vía, Grand Victoria, Partouche and The Reserve are
  // new. longName keeps the WSOPC prefix so isRingEvent fires.
  'WSOP Circuit Big Bola Casinos 2026':         { abbr: 'BIG BOLA',        color: '#18884c', longName: 'WSOPC Big Bola Casinos Santa Fe' },
  'WSOP Circuit Casino Gran Via 2026':          { abbr: 'GRAN VIA',        color: '#188758', longName: 'WSOPC Casino Gran Vía Madrid' },
  'WSOP Circuit Casino Malta 2026':             { abbr: 'CASINO MALTA',    color: '#247397', longName: 'WSOPC Casino Malta' },
  'WSOP Circuit Grand Victoria 2026':           { abbr: 'GRAND VICTORIA',  color: '#188564', longName: 'WSOPC Grand Victoria Elgin' },
  'WSOP Circuit Hard Rock Tulsa 2026':          { abbr: 'HR TULSA',        color: '#267683', longName: 'WSOPC Hard Rock Tulsa' },
  "WSOP Circuit Harrah's Atlantic City 2026":   { abbr: 'HARRAHS AC',      color: '#9c1c4d', longName: "WSOPC Harrah's Atlantic City" },
  'WSOP Circuit Horseshoe Tunica 2026':         { abbr: 'TUNICA',          color: '#203ab6', longName: 'WSOPC Horseshoe Tunica' },
  'WSOP Circuit Partouche Pasino Club 2026':    { abbr: 'PARTOUCHE',       color: '#236795', longName: 'WSOPC Partouche Casino Club Paris' },
  'WSOP Circuit Texas Card House 2026':         { abbr: 'TCH AUSTIN',      color: '#7f781e', longName: 'WSOPC Texas Card House Austin' },
  'WSOP Circuit The Reserve Poker Club 2026':   { abbr: 'THE RESERVE',     color: '#5520b6', longName: 'WSOPC The Reserve Poker Club' },
  'WSOP Circuit Thunder Valley 2026':           { abbr: 'THUNDER VALLEY',  color: '#887618', longName: 'WSOPC Thunder Valley' },
  'WSOP Circuit Turning Stone 2026':            { abbr: 'TURNING STONE',   color: '#762c15', longName: 'WSOPC Turning Stone' },
};

// ── Auto-derived venue identity (unmapped series) ─────────
// The MTT feed's forward window rotates: series age out and brand-new ones appear
// between releases. Without this, a new series falls back to slice(0,4) + gray —
// which is why ~20 series all rendered as an identical gray "2026" strip. Derivation
// gives every future arrival a readable abbreviation and a stable distinct color
// until (or unless) someone adds a curated entry above.
const DERIVE_STOPWORDS = new Set([
  'poker', 'the', 'of', 'at', 'and', 'a', 'an', 'gtd', 'guaranteed', 'series',
  'presents', 'event', 'events', 'tour', 'part',
  // Generic room words: with `property` (the poker room's own name) feeding the strip,
  // "Horseshoe Casino Tunica" should read HORSESHOE TUNICA, not HORSESHOE CASINO.
  'casino', 'resort', 'hotel', 'room', 'club', 'cardroom',
]);
function hashVenueName(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// Derived colors are generated rather than drawn from a fixed list. A fixed list
// was the original approach and it was wrong: its entries were reused from the
// curated colors above, so a derived series reliably collided with a curated one
// (RUNGOOD SAN landed on DS SHOWDOWN's purple, MSPT on DEEP NLH's olive).
// Hue comes from the name so a series keeps its color across reloads; saturation
// and lightness are fixed at values whose worst case over all 360 hues is
// 4.54:1 against the strip's white text. The old comment here claimed 3.96:1,
// which was the figure for PURE white — the strip actually painted its text at
// 85% alpha, so every derived series was below AA. The alpha is gone (it cost
// 0.6:1 and bought nothing) and the lightness is tuned against the real value.
const DERIVE_SAT = 0.62;
const DERIVE_LIGHT = 0.295;
function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return '#' + [r, g, b].map(v => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('');
}
// Colors already spoken for by a curated entry, so derivation can step around them.
const CURATED_COLORS = new Set(Object.keys(VENUE_MAP).map(k => VENUE_MAP[k].color.toLowerCase()));
function deriveColor(name) {
  const base = hashVenueName(name) % 360;
  for (let i = 0; i < 52; i++) {          // 52 * 7deg walks the whole wheel
    const hex = hslToHex((base + i * 7) % 360, DERIVE_SAT, DERIVE_LIGHT);
    if (!CURATED_COLORS.has(hex)) return hex;
  }
  return hslToHex(base, DERIVE_SAT, DERIVE_LIGHT);
}
export function deriveVenueInfo(v) {
  const raw = String(v || '');
  if (!raw) return { abbr: '?', color: '#808080', longName: '' };
  const cleaned = raw
    .replace(/\$[\d,.]+\s*(k|m|mil|million)?/gi, ' ')   // "$250,000", "$100K"
    .replace(/\b(19|20)\d{2}(\s*-\s*\d{2})?\b/g, ' ')   // "2026", "2026-27"
    .replace(/['’]\d{2}\b/g, ' ')                   // "'26"
    .replace(/(\w)['’](\w)/g, '$1$2')               // "King's" is KINGS, not KING S
    .replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\b/gi, ' ')
    .replace(/[^\w\s&-]/g, ' ');
  // A lone "&" or "-" is not a word: "Borgata Hotel Casino & Spa" derived "BORGATA &", which is
  // also the coordinate lookup key, so every uncurated Borgata series fell out of the location
  // filters. Only tokens with a letter or digit count.
  const words = cleaned.split(/\s+/).filter(Boolean)
    .filter(w => /[a-z0-9]/i.test(w))
    .filter(w => !DERIVE_STOPWORDS.has(w.toLowerCase()));
  // Take whole words while they fit the strip (existing entries top out ~14 chars).
  let abbr = '';
  for (const w of words) {
    const next = abbr ? `${abbr} ${w}` : w;
    if (next.length > 11) break;
    abbr = next;
    if (abbr.split(' ').length >= 2) break;
  }
  abbr = (abbr || words[0] || raw).toUpperCase().slice(0, 11) || '?';
  // The strip shows longName; a series title's trailing year ("… 2026", "… 2026-27", "… '26") is
  // noise on the strip, so drop it. Curated VENUE_MAP longNames already carry no year.
  const longName = raw
    .replace(/\s*\b(19|20)\d{2}(\s*-\s*\d{2})?\b/g, '')
    .replace(/\s*['’]\d{2}\b/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim() || raw;
  return { abbr, color: deriveColor(raw), longName };
}

// Strip display names. The abbr doubles as a lookup key (PROPERTY_COORDS,
// VENUE_BRAND_VAR, COLOR_BY_ABBR), so it cannot be shortened in place without
// dropping venues out of the location filters. These are display-only: at 10px
// with caps tracking, a 14-character rotated string needs ~95px of strip and
// the collapsed row is 64px, so the long ones had nowhere to go but smaller.
export const STRIP_ABBR = {
  'ONE-EYED JACKS': 'ONE-EYED',
  'GRAND VICTORIA': 'GRAND VIC',
  'JACK CLEVELAND': 'JACK CLEV',
  'THUNDER VALLEY': 'THUNDER V',
  'CAESARS SO IN':  'CAESARS SI',
  'TALKING STICK':  'TALKING',
  'TURNING STONE':  'TURNING',
  'ELITE MCALLEN':  'ELITE MCA',
  'LIECHTENSTEIN':  'LIECHT',
  'RESORTS WORLD':  'RESORTS',
  'GOLDEN NUGGET':  'NUGGET',
  'HR CINCINNATI':  'HR CINCY',
  'CHICAGO CHAR':   'CHI CHAR',
  'OXFORD DOWNS':   'OXFORD',
  'PALACE POKER':   'PALACE',
  'CASINO MALTA':   'MALTA',
  'BOSSIER CITY':   'BOSSIER',
  'LIVE! PHILLY':   'LIVE PHILLY',
  'LODGE':          'THE LODGE',
};
export function getStripAbbr(abbr) {
  return STRIP_ABBR[abbr] || abbr;
}

// Derived entries are cached by abbr so getVenueBrandColor() can resolve their
// fallback color the same way it resolves a curated one.
const DERIVED_BY_ABBR = new Map();
// venue string -> the hosting room's name, learned from feed rows that carry `property`.
// Remembered so call sites WITHOUT the row in hand (filter lists, live updates) still render
// the same strip identity for that series as the event rows do.
const PROPERTY_BY_VENUE = new Map();
/* Per-ROOM corrections to a derived strip, keyed by the feed's `property` so every series the
   room runs inherits them (VENUE_MAP is per series title and would need an entry per series).
   - longName: the expanded strip's full name where the feed's label is a short brand
     ("ACR" is Americas Cardroom). The collapsed strip keeps the short abbr.
   - abbr: join a room to an existing curated abbr, which carries its brand colour and its
     PROPERTY_COORDS entry. "Lodge Card Club Austin" derived "LODGE CARD", which had no
     coordinate, so every event there fell out of both location filters. */
const PROPERTY_OVERRIDES = {
  'ACR':                    { longName: 'Americas Cardroom' },
  'Phenom':                 { longName: 'Phenom Poker' },
  'Lodge Card Club Austin': { abbr: 'LODGE' },
  // Borgata's uncurated series (Lions of the East '26, ...) derived "BORGATA &" / "BORGATA SPA" from
  // the room name; join them to the curated BORGATA, its colour and its coordinate.
  'Borgata Hotel Casino & Spa': { abbr: 'BORGATA' },
  // "Big Poker Oktober" (130 events) derived "PARKWEST", with no coordinate; the Legends of
  // Poker entry in VENUE_MAP already used THE BIKE.
  'Parkwest Bicycle Casino': { abbr: 'THE BIKE' },
};

// Derived strips, kept once worked out: deriveVenueInfo is nine regex passes (about 4 µs a call,
// against a map lookup for a curated venue), and rows ask for their strip on every render. Keyed by
// the room when there is one, else by the venue string, since that is what the strip derives from.
const DERIVED_BY_KEY = new Map();
export function getVenueInfo(v, property) {
  const mapped = VENUE_MAP[v];
  if (mapped) return mapped;
  // WSOP Paradise is labelled as the series, never as its room (owner, 2026-11-28: "The baha mar WSOP series should be
  // labeled WSOP paradise"): the feed's title ("2026 WSOP Paradise") changes every year and the room derivation said
  // "Baha Mar".
  if (isWsopParadiseSeries({ venue: v })) return WSOP_PARADISE_INFO;
  // An uncurated series derives its strip from the ROOM when the feed names one — the venue
  // string is the series title by contract, and abbreviating that shows tours and cities.
  if (property) PROPERTY_BY_VENUE.set(v, property);
  const room = PROPERTY_BY_VENUE.get(v);
  const key = room ? `room|${room}` : `venue|${v}`;
  const known = DERIVED_BY_KEY.get(key);
  if (known) return known;
  let derived = deriveVenueInfo(room || v);
  if (room && PROPERTY_OVERRIDES[room]) derived = { ...derived, ...PROPERTY_OVERRIDES[room] };
  DERIVED_BY_ABBR.set(derived.abbr, derived);
  DERIVED_BY_KEY.set(key, derived);
  return derived;
}

// Actual branded pill colors for mini late-reg bar
export const VENUE_BRAND_VAR = {
  'WSOP':          '--venue-wsop',
  'IPO':           '--venue-ipo',
  'PERSONAL':      '--venue-personal',
  'WYNN':          '--venue-wynn',
  'WYNN WPT':      '--venue-wynn',
  'ARIA':          '--venue-aria',
  'GOLDEN NUGGET': '--venue-golden-nugget',
  'RESORTS WORLD': '--venue-resorts-world',
  'SOUTH POINT':   '--venue-south-point',
  'ORLEANS':       '--venue-orleans',
  'MGM GRAND':     '--venue-mgm-grand',
  'MGM NH':        '--venue-mgm-nh',
  'TURNING STONE': '--venue-ts',
  'TCH':           '--venue-tch',
  'CAESARS':        '--venue-caesars',
  'HARD ROCK':      '--venue-hardrock',
  'WSOPE':          '--venue-wsope',
  'WSOP.COM':       '--venue-wsop-online',
  'VENETIAN':       '--venue-venetian',
  'BORGATA':        '--venue-borgata',
  'FOXWOODS':       '--venue-foxwoods',
  'THUNDER VALLEY': '--venue-thunder-valley',
  'BELLAGIO':       '--venue-bellagio',
  'LODGE':          '--venue-lodge',
  'BESTBET':        '--venue-bestbet',
  'BALLY\'S':       '--venue-ballys',
  'CHEROKEE':       '--venue-cherokee',
  'CHOCTAW':        '--venue-choctaw',
  'TUNICA':         '--venue-tunica',
  'PRS':            '--venue-prs',
  'WSOPC-LV':       '--venue-wsopc-lv',
};
// abbr → curated color, built once. First entry wins so the legacy venue names above
// stay authoritative for shared abbrs (e.g. both Wynn keys resolve to WYNN's red).
const COLOR_BY_ABBR = (() => {
  const m = new Map();
  for (const k of Object.keys(VENUE_MAP)) {
    const e = VENUE_MAP[k];
    if (!m.has(e.abbr)) m.set(e.abbr, e.color);
  }
  return m;
})();

export function getVenueBrandColor(abbr) {
  let cssVar = VENUE_BRAND_VAR[abbr];
  if (!cssVar) {
    cssVar = `--venue-${abbr.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+$/, '')}`;
    VENUE_BRAND_VAR[abbr] = cssVar;
  }
  const fallback = COLOR_BY_ABBR.get(abbr)
    || (DERIVED_BY_ABBR.get(abbr) || {}).color
    || '#808080';
  return `var(${cssVar}, ${fallback})`;
}

// ── Bracelet Event Detection ──────────────────────────────
export const NON_BRACELET_KEYWORDS = ['satellite', 'mega sat', 'super sat', 'qualifier', 'freeroll', 'charity', 'side event'];
// The advertised guarantee. NOTE: the column is prize_pool - there is no
// "guarantee" column in the schema, though TournamentsView's admin form and
// export.js both reference one, so those two are writing/reading a field that
// does not exist. Verified against the live DB: 1,416 of 2,548 rows carry
// prize_pool.
// The guarantee is the number a player uses first to decide whether an event is
// worth entering, and the PDF export has always printed it - but it appeared
// nowhere on the surface whose entire purpose is choosing tournaments, while
// House Fee and Staff Fee each had a full cell in the detail grid.
/* The stage of a multi-flight event — "Flight A", "Day 2B", "Round 3" — belongs
   under the title rather than in it. CalendarEventRow and DashboardView each
   carried their own formatEventName, whose regex required the token to be
   dash-separated AND at the very end. That is true of only part of the feed:
   measured across the 1,000 stored titles carrying a stage token, 259 did not
   split. The shapes it missed, all real rows:

     NLH Flight A Canada Circuit Championship        stage leads the title
     NLH $150k Multi-day - Flight E (Turbo)          qualifier trails the stage
     NLH Motherlode Flight - Flight A (WWOS)         bare "Flight" left behind
     NLH Bullet Flight - Flight B (WWOS) Wyoming...  stage mid-title
     NLH Mini Mega Millions XI - Day 2B              lettered day

   One splitter, used by both views and mirrored by the server's normaliser.
   Parenthesised text is masked before matching, because "(Final Table - if
   necessary)" is a note about the event, not the stage of it. */
const STAGE_TOKEN = /\b(Flight\s+[A-Z0-9]{1,2}|Day\s+\d+[A-Z]?|Round\s+\d+)\b/gi;
const TRAILING_FINAL = /\s*[-–]?\s*\b(Quarter[-\s]?Final|Semi[-\s]?Final|Final(?:\s+Day)?)\s*$/i;
/* A printable sentinel rather than a control character: the base is cleaned by
   matching the holes the stage tokens leave behind, and anything that can occur
   in a real title — a space above all — would match every gap in it. */
const HOLE = '{{S}}';
const HOLE_RE = /\{\{S\}\}/g;

function tidyStage(t) {
  return t.replace(/\s+/g, ' ').trim()
    .replace(/^(flight|day|round)\b/i, w => w[0].toUpperCase() + w.slice(1).toLowerCase())
    // Only a STANDALONE trailing letter — "flight a" -> "Flight A". Matching any
    // trailing lowercase turned "Final" into "FinaL".
    .replace(/\s([a-z])$/, c => c.toUpperCase());
}

function cleanStageBase(b) {
  return b
    /* "Motherlode Flight - Flight A" leaves a bare "Flight" in the base, and
       the dash between the word and the hole has to be allowed for or the word
       survives — which it did, as "Motherlode Flight (WWOS)". */
    .replace(/\bFlights?\s*[-–]?\s*\{\{S\}\}/gi, HOLE)
    .replace(/\s*[-–]?\s*\{\{S\}\}\s*/g, ' ')
    .replace(HOLE_RE, ' ')
    .replace(/\s*[-–]\s*[-–]\s*/g, ' - ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s*[-–]\s*$/, '')
    .replace(/^\s*[-–]\s*/, '')
    .trim();
}

export function splitEventStage(name) {
  if (!name) return { base: name || '', stage: null };
  const s = String(name);
  const masked = s.replace(/\([^)]*\)/g, m => 'x'.repeat(m.length));
  const hits = [];
  STAGE_TOKEN.lastIndex = 0;
  let m;
  while ((m = STAGE_TOKEN.exec(masked)) !== null) hits.push([m.index, m.index + m[0].length]);
  if (!hits.length) {
    const f = masked.match(TRAILING_FINAL);
    if (f && f.index > 0) {
      return {
        base: cleanStageBase(s.slice(0, f.index)),
        stage: tidyStage(s.slice(f.index).replace(/^\s*[-–]\s*/, '')),
      };
    }
    return { base: s, stage: null };
  }
  let base = s;
  for (let i = hits.length - 1; i >= 0; i--) {
    base = base.slice(0, hits[i][0]) + HOLE + base.slice(hits[i][1]);
  }
  base = cleanStageBase(base);
  const stage = hits.map(h => tidyStage(s.slice(h[0], h[1]))).join(' - ');
  /* A title that is nothing BUT a stage keeps it: "Flight E" alone is not
     improved by being emptied out. */
  if (!base) return { base: s, stage: null };
  return { base, stage };
}

export function formatGuarantee(v, venue) {
  const n = Number(v);
  if (!n || !isFinite(n)) return '';
  const sym = typeof currencySymbol === 'function' ? currencySymbol(venue) : '$';
  const abbr = n >= 1000000
    ? (n % 1000000 === 0 ? `${n / 1000000}M` : `${(n / 1000000).toFixed(1)}M`)
    : n >= 1000
      ? (n % 1000 === 0 ? `${n / 1000}K` : `${(n / 1000).toFixed(1)}K`)
      : String(n);
  return `${sym}${abbr} GTD`;
}

// Feed rows carry a composite event_number - 1-272685-20260815 is event 1
// plus a source id and a date, and stripping only the alpha prefix left all
// three on screen. As a coloured badge that was merely ugly; as a meta line
// it is the first thing under the title, so it gets trimmed to the part a
// player would say out loud. Short forms like WYNN-4-D2 keep their suffix.
/** The event number to SHOW, or null when the source never published one.
 *
 *  Both feeds build event_number as "<base>-<id>-<YYYYMMDD>" — the trailing id
 *  and date exist to make the value unique per instance, because multi-flight
 *  events share both an event number and a tournament id and differ only by
 *  date (mtt-series-watcher, emit/snbwsop.ts). Only `base` is the event number.
 *
 *  Crucially, that watcher writes the literal string 'PA' as the base WHEN
 *  POKERATLAS PUBLISHED NO NUMBER. So "PA-283635-20260816" does not mean event
 *  283635 — it means this event has no number, and 283635 is a PokerAtlas
 *  tournament id. Rendering it as "#283635" invents an event number out of an
 *  internal key. The same goes for "ACR-35922782-…": that is ACR's tournament
 *  id, and ACR does not number its events either.
 *
 *  Null means the caller renders no pill, which is the honest answer for the
 *  rooms and series that simply do not number their events. */
export function shortEventNumber(v) {
  const raw = String(v == null ? '' : v).trim();
  if (!raw) return null;

  /* The WSOP.com Online Circuit is the one CONSTRUCTED id that carries a real
     event number — its events are "Event #1".."#12" and the id shape is this
     codebase's own (the watcher's wsop-circuit source). Worth unpacking. */
  const circuit = raw.match(/-circuit-\d{6}-(\d+)-\d{8}$/);
  if (circuit) return circuit[1];

  /* Phenom SERIES events (online-poker-watcher phenom-series) carry a real event number as the
     last segment of their id: "PHENOM-psop-i-37-20261101" → 37. The recurring daily schedule
     (phenom.ts) ends in a game slug, not a number, so it does not match. */
  const phenomSeries = raw.match(/^PHENOM-.+-(\d+)-\d{8}$/i);
  if (phenomSeries) return phenomSeries[1];

  // Strip the "-<id>-<YYYYMMDD>" uniqueness suffix to leave the base.
  const m = raw.match(/^(.+)-[^-]+-\d{8}$/);
  const base = m ? m[1] : raw;

  /* A number, optionally with a short flight/day suffix ("12", "12H", "1A"), or
     a comma-separated LIST of them: 333 live rows are combined-flight events
     numbered "2, 6, 8, 10", and the list is exactly what that row covers. */
  return /^\d{1,8}[A-Za-z]{0,2}(?:\s*,\s*\d{1,8}[A-Za-z]{0,2})*$/.test(base) ? base : null;
}


/* Is this a side event?
   The Side Events filter tested `category === 'side'` and appeared to do
   nothing, because the MTT feed never sets category — measured on the live DB:
   of 1,759 events dated today or later, 36 are literally titled "Side Event …"
   and ALL 36 carry category null. The 270 rows that do carry 'side' are older
   manual imports, every one of them dated March-July 2026 and therefore behind
   the window the schedule shows. So the filter was correct and had nothing to
   act on.
   The title is the evidence the feed does give us, so it counts too. category
   stays the primary test, since a row that declares itself is better than a
   row we infer. */
/* A room's daily (owner, 2026-12-01: "we need to add dailies and other non-series events to the schedule"): a
   PokerAtlas tournament in no series, which the MTT watcher emits as category 'daily' under the venue
   "<Room> Dailies", the room as its property. */
export function isDaily(t) {
  return !!t && String(t.category || '').toLowerCase() === 'daily';
}

export function isSideEvent(t) {
  if (!t) return false;
  if ((t.category || '').toLowerCase() === 'side') return true;
  return /\bside event\b/i.test(t.event_name || '');
}

/* Is this event played online?
   The column is authoritative; the venue-name test is the fallback for rows that
   predate it (WSOP Online was the only online venue that ever existed here, and
   the string compare below is what used to answer this question everywhere). */
export function isOnline(t) {
  if (!t) return false;
  if (t.is_online) return true;
  const v = (t.venue || '').toLowerCase();
  return v === 'wsop online' || v === 'wsop.com';
}

/* WSOP's own online room, specifically — NOT "played online".
   These are separate questions and conflating them put a bracelet icon on every
   ACR event: isBraceletEvent used to ask "is this online", which was a safe
   shorthand while WSOP Online was the only online venue that existed, and became
   wrong the moment a second site arrived. */
export function isWsopOnline(t) {
  if (!t) return false;
  if (t.site) return t.site === 'wsop_com';
  const v = (t.venue || '').toLowerCase();
  return v === 'wsop online' || v === 'wsop.com';
}

/** WSOP.com runs TWO trophy series and they award different hardware: the annual
 *  Online Bracelet series (May–July) and a twelve-day Online CIRCUIT series most
 *  months, which awards gold RINGS. Both carry site='wsop_com', so "is this
 *  WSOP.com online" cannot tell them apart — and answering it put a bracelet on
 *  every ring event the moment the Circuit adapter shipped.
 *
 *  The signal is the series, which the emitter writes into the venue as
 *  "WSOP.com <Month> <Year> Online Circuit" against the bracelet series'
 *  "WSOP.com <Year> Online Bracelet". Read here rather than guessed from the
 *  event name, because the names are stripped of their series prefix by the time
 *  they reach a card — "NLH Main Event" says nothing about which series it is.
 *  This and the watcher's circuitSeries() must change together. */
export function isWsopOnlineCircuit(t) {
  if (!isWsopOnline(t)) return false;
  return /\bonline circuit\b/i.test(String((t && t.venue) || ''));
}

/* Is this row's SERIES a live WSOP Circuit stop? Every WSOPC event awards a ring
 * (owner, 2026-11-27: "WSOPC always rings (except for non-ring side events)"),
 * and none awards a bracelet. Read from the series title the feed writes into
 * `venue` ("WSOPC Horseshoe Las Vegas 2027", "WSOP Circuit Harrah's Cherokee
 * 2026", "2026-27 WSOP International Circuit Italy", "WSOP Super Circuit LATAM
 * 2027"), or a curated VENUE_MAP row whose name says WSOPC ('Turning Stone
 * Casino' → 'WSOPC Turning Stone'). Never from getVenueInfo(t.venue) alone: once
 * any card has asked with the row's property, that answer is the ROOM's
 * ("Horseshoe Las Vegas"), so the WSOPC test failed and the January Horseshoe
 * stop showed bracelets and no rings. Not "EuroPoker Circuit" or "Samurai
 * Circuit": the word has to follow WSOP. */
const WSOP_CIRCUIT_TITLE = /\bWSOPC\b|\b(?:WSOP|World Series of Poker)[- ](?:International |Super )?Circuit\b/i;
/* Is this row's SERIES WSOP Paradise (Baha Mar, the Bahamas)? Every numbered event there awards a bracelet (owner,
 * 2026-11-28: "should have bracelet icons where applicable"; wsop.com and WSOP+ list 20, its Event #1 the "Circuit
 * Championship Mystery Bounty"); side events, satellites and later days do not. Read from the series title the feed
 * writes into `venue` ("2026 WSOP Paradise"). */
const WSOP_PARADISE_TITLE = /\bWSOP Paradise\b/i;
export function isWsopParadiseSeries(t) {
  return WSOP_PARADISE_TITLE.test(String((t && t.venue) || ''));
}
export const WSOP_PARADISE_INFO = { abbr: 'WSOP PARADISE', color: '#a63030', longName: 'WSOP Paradise' };
export function isWsopCircuitSeries(t) {
  const v = String((t && t.venue) || '');
  if (WSOP_CIRCUIT_TITLE.test(v)) return true;
  const curated = VENUE_MAP[v];
  return !!(curated && /^WSOPC/.test(curated.longName || ''));
}

export function isBraceletEvent(t) {
  if (t.is_satellite) return false;
  if (t.is_restart) return false;
  if ((t.category || '').toLowerCase() === 'side') return false;
  const v = (t.venue || '').toLowerCase();
  // A ring is not a bracelet. WSOP.com's Circuit series is online and is not a
  // bracelet series, so it has to be excluded before the online test admits it.
  if (isWsopOnlineCircuit(t)) return false;
  if (isWsopCircuitSeries(t)) return false;
  // WSOP Paradise: its numbered events, not a side event or a satellite (which carry no event number). Before the
  // name tests below: its Event #1 is the "Circuit Championship Mystery Bounty", a bracelet event.
  if (isWsopParadiseSeries(t)) {
    if (!/^\d+/.test(String(t.event_number || '').trim())) return false;
    const pname = (t.event_name || '').toLowerCase();
    return !NON_BRACELET_KEYWORDS.some(kw => pname.includes(kw));
  }
  const online = isWsopOnline(t);
  /* The summer series is at Horseshoe and Paris LAS VEGAS: a Horseshoe in Bossier City or
     a club in Paris, France is not a bracelet venue. */
  const summer = (v.includes('horseshoe') || v.includes('paris')) && v.includes('las vegas');
  if (!summer && v !== 'wsop europe' && !online) return false;
  const name = (t.event_name || '').toLowerCase();
  if (name.includes('circuit') && v !== 'wsop europe' && !online) return false;
  return !NON_BRACELET_KEYWORDS.some(kw => name.includes(kw));
}

/**
 * Ring events are the numbered WSOP Circuit schedule. Side events at a circuit
 * stop do not award a ring.
 *
 * This matters because several properties run their OWN series under a WSOPC
 * longName — 'Turning Stone Casino' → 'WSOPC Turning Stone', 'Texas Card House'
 * → 'WSOPC Austin' — and those schedules mix ring events and side events
 * together. Keying on the longName alone put a ring on all of them.
 *
 * Two different signals are needed, because the feeds disagree. Properties
 * running their own series set category='side' (Turning Stone, TCH). The
 * `WSOPC …` feed series leave category null and say it in the name instead —
 * "NLH Side Event - Nightly" at Cherokee, Atlantic City and Virginia. Keying
 * on either alone leaves rings on roughly half of them, so this reuses
 * NON_BRACELET_KEYWORDS, which already carries 'side event' for the bracelet
 * check and keeps the two definitions of "not a trophy event" in one place.
 */
export function isRingEvent(t) {
  if (!t) return false;
  if (t.is_satellite) return false;
  if (!t.event_number) return false;
  if ((t.category || '').toLowerCase() === 'side') return false;
  /* The ONLINE Circuit awards rings exactly as the live stops do, but its venue
     is not a property and so has no "WSOPC …" longName to key on. Admitted
     directly, before the longName test that only the live stops can pass. */
  if (isWsopOnlineCircuit(t)) {
    const n = (t.event_name || '').toLowerCase();
    return !NON_BRACELET_KEYWORDS.some(kw => n.includes(kw));
  }
  if (!isWsopCircuitSeries(t)) return false;
  const name = (t.event_name || '').toLowerCase();
  return !NON_BRACELET_KEYWORDS.some(kw => name.includes(kw));
}

// ── Venue CSS class map ──────
export const VENUE_CLASS_MAP = {
  'Horseshoe / Paris Las Vegas': 'venue-hs',
  'Horseshoe Las Vegas':         'venue-hs',
  'Paris Las Vegas':             'venue-hs',
  'Wynn Las Vegas':              'venue-wynn',
  'Wynn':                        'venue-wynn',
  'Aria':                        'venue-aria',
  'Aria Resort & Casino':        'venue-aria',
  'Golden Nugget':               'venue-gn',
};
export function getVenueClass(t) {
  return VENUE_CLASS_MAP[t.venue] || '';
}

/* Re-entry policies (owner, 2026-11-20, the Wynn WPT: "Unless an event explicitly says a number of maximum entries it
   is always unlimited"). The feeds name a policy for about a third of events and nothing for the rest (all 149 WPT
   World Championship events came with none); a missing or wordy policy ("Re-Entry", "Bust A Play B", "until level 8")
   is unlimited. A stated number limits it: "1", "2 Per Flight" and "Single" are re-entries (one more entry than
   that), "3 entries" is entries; a stated freezeout ('N/A', 'Freezeout', 'None') is one entry. */
export function reentryKnown(reentry) {
  return String(reentry == null ? '' : reentry).trim() !== '';
}
export function isFreezeout(reentry) {
  return /^(n\/a|none|no|freeze-?out|no re-?entr(y|ies))$/i.test(String(reentry == null ? '' : reentry).trim());
}
export function getMaxEntries(reentry) {
  if (isFreezeout(reentry)) return 1;
  const r = String(reentry == null ? '' : reentry).trim();
  if (/unlimited/i.test(r)) return 99;
  if (/^single\b/i.test(r)) return 2;
  const entries = r.match(/(\d+)\s*(?:total\s+)?entries\b/i);
  if (entries) return Math.max(1, Number(entries[1]));
  const re = r.match(/^(\d+)\b/) || r.match(/(\d+)\s*re-?entr/i);
  if (re) return Number(re[1]) + 1;
  return 99;
}
/** What the Re-enter button says after "Re-enter": "unlimited" or "2 left". */
export function reentriesLeftText(reentry, used) {
  const max = getMaxEntries(reentry);
  return max >= 99 ? 'unlimited' : `${Math.max(0, max - used)} left`;
}

// ── Venue Timezone Mapping ─────────────────────────────
/* The zone each online site's events are DISPLAYED in. The watcher currently
   converts every site to Eastern before emitting, so these agree; a site emitted
   in its own advertised zone would change its entry here and there together. */
export const ONLINE_SITE_TIMEZONES = SITE_VENUE_TIMEZONES;

export function onlineVenueTimezone(venue) {
  const v = String(venue || '');
  for (const site of Object.keys(ONLINE_SITE_TIMEZONES)) {
    if (v === site || v.startsWith(site + ' ')) return ONLINE_SITE_TIMEZONES[site];
  }
  return null;
}

export const VENUE_TIMEZONES = {
  // Vegas (Pacific)
  'Horseshoe / Paris Las Vegas': 'America/Los_Angeles',
  'Caesars Palace': 'America/Los_Angeles',
  'Aria': 'America/Los_Angeles',
  'Aria Resort & Casino': 'America/Los_Angeles',
  'Wynn Las Vegas': 'America/Los_Angeles',
  'Wynn': 'America/Los_Angeles',
  'Venetian': 'America/Los_Angeles',
  'Venetian DeepStack Extravaganza': 'America/Los_Angeles',
  'Orleans': 'America/Los_Angeles',
  'South Point': 'America/Los_Angeles',
  'Golden Nugget': 'America/Los_Angeles',
  'Resorts World': 'America/Los_Angeles',
  'MGM Grand': 'America/Los_Angeles',
  'WSOPC Horseshoe Las Vegas': 'America/Los_Angeles',
  'Thunder Valley': 'America/Los_Angeles',
  'Bellagio': 'America/Los_Angeles',
  "Bally's Lake Tahoe": 'America/Los_Angeles',
  // Eastern
  'Seminole Hard Rock': 'America/New_York',
  'Turning Stone Casino': 'America/New_York',
  'Foxwoods': 'America/New_York',
  'bestbet Jacksonville': 'America/New_York',
  "Harrah's Cherokee": 'America/New_York',
  'WSOPC Cherokee': 'America/New_York',
  'Borgata': 'America/New_York',
  'MGM National Harbor': 'America/New_York',
  // Central
  'Texas Card House': 'America/Chicago',
  'Lodge Poker Club': 'America/Chicago',
  'Choctaw Casino': 'America/Chicago',
  'Horseshoe Tunica': 'America/Chicago',
  // International
  'Irish Poker Open': 'Europe/Dublin',
  'Irish Poker Open 2027': 'Europe/Dublin',
  'Irish Open Marrakech 2026': 'Africa/Casablanca',
  'WSOP Europe': 'Europe/Prague',
  // Online (advertised in Pacific)
  'WSOP Online': 'America/Los_Angeles',
};

// Cache the browser's local TZ once — avoids the Intl lookup every call
let _browserTz = null;
function getBrowserTimezone() {
  if (_browserTz) return _browserTz;
  try { _browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Los_Angeles'; }
  catch { _browserTz = 'America/Los_Angeles'; }
  return _browserTz;
}

// Region code → IANA zone, so a venue's time zone follows from the same region we
// already store for the location filters. VENUE_TIMEZONES only ever covered the legacy
// venue names, so every feed series fell through to the Pacific default — an Atlantic
// City event displayed "10:00 AM PDT".
const REGION_TZ = {
  // Pacific
  NV: 'America/Los_Angeles', CA: 'America/Los_Angeles', WA: 'America/Los_Angeles', OR: 'America/Los_Angeles',
  // Mountain (AZ keeps its own zone — no DST)
  AZ: 'America/Phoenix', CO: 'America/Denver', UT: 'America/Denver', NM: 'America/Denver',
  MT: 'America/Denver', WY: 'America/Denver', SD: 'America/Denver', ID: 'America/Denver',
  // Central
  TX: 'America/Chicago', OK: 'America/Chicago', IL: 'America/Chicago', MN: 'America/Chicago',
  MS: 'America/Chicago', LA: 'America/Chicago', MO: 'America/Chicago', KS: 'America/Chicago',
  IA: 'America/Chicago', WI: 'America/Chicago', AR: 'America/Chicago', NE: 'America/Chicago',
  AL: 'America/Chicago', TN: 'America/Chicago', ND: 'America/Chicago',
  // Eastern
  FL: 'America/New_York', NY: 'America/New_York', NJ: 'America/New_York', PA: 'America/New_York',
  MD: 'America/New_York', DE: 'America/New_York', CT: 'America/New_York', MA: 'America/New_York',
  RI: 'America/New_York', VT: 'America/New_York', NH: 'America/New_York', ME: 'America/New_York',
  NC: 'America/New_York', SC: 'America/New_York', GA: 'America/New_York', VA: 'America/New_York',
  WV: 'America/New_York', OH: 'America/New_York', MI: 'America/New_York',
  IN: 'America/New_York', KY: 'America/New_York',   // both split — see overrides below
  // Outside the US
  IE: 'Europe/Dublin', CZ: 'Europe/Prague', ES: 'Europe/Madrid', FR: 'Europe/Paris',
  SK: 'Europe/Bratislava', LI: 'Europe/Vaduz', MX: 'America/Mexico_City',
  AU: 'Australia/Sydney', 'CA-QC': 'America/Toronto',
};
// Malta's ISO code collides with the Montana abbreviation above, so it is resolved by
// abbreviation instead of region.
const ABBR_TZ = {
  'CASINO MALTA': 'Europe/Malta',
  // Indiana and Kentucky straddle Central/Eastern; these three rooms sit on the side
  // their state default gets wrong.
  'AMERISTAR': 'America/Chicago',        // East Chicago IN — Lake County is Central
  'CAESARS SO IN': 'America/New_York',   // Elizabeth IN — Louisville metro, Eastern
  'THE BARREL': 'America/Chicago',       // Franklin KY — Bowling Green area, Central
};

/* The zone each feed venue's rows DECLARE (tournaments.timezone): the IANA zone the watcher wrote
   their date/time in — the room's own where PokerAtlas names it, Eastern otherwise. It is a fact
   about the data, so it wins over every guess below: before it existed the watcher wrote every
   event in Eastern while this file read `time` as venue-local, and a 2:15 PM Central start in
   Austin showed as "3:15 PM PDT" (the unknown-venue fallback). Filled from each tournament list as
   it arrives (registerRowTimezones); rows that predate the column declare nothing. */
const ROW_TZ = new Map();
export function registerRowTimezones(rows) {
  if (!Array.isArray(rows)) return;
  let changed = false;
  for (const t of rows) {
    if (t && t.venue && t.timezone && ROW_TZ.get(t.venue) !== t.timezone) {
      ROW_TZ.set(t.venue, t.timezone);
      changed = true;
    }
  }
  if (changed) parseDateTimeInTzCache.clear();
}

export function getVenueTimezone(venue) {
  // "Personal" events (travel days, days off, user-created entries) live in
  // the user's own time zone — they aren't tied to any physical venue.
  // WSOP Online events advertise PT start times, so default for both
  // "WSOP Online" and any unknown venue is PT.
  if (venue === 'Personal') return getBrowserTimezone();
  const declared = ROW_TZ.get(venue);
  if (declared) return declared;
  const explicit = VENUE_TIMEZONES[venue];
  if (explicit) return explicit;
  /* Online venues are named "<Site> <Series>" by the watcher and are open-ended,
     so they cannot each have a VENUE_TIMEZONES row. The site prefix carries it.
     This has to agree with the zone the watcher EMITS in: it writes Eastern, and
     without this the unknown-venue fallback below labelled those same Eastern
     times "PDT" — a three-hour lie on the card. Change one and change the other. */
  const onlineTz = onlineVenueTimezone(venue);
  if (onlineTz) return onlineTz;
  const info = VENUE_MAP[venue];
  if (info) {
    if (ABBR_TZ[info.abbr]) return ABBR_TZ[info.abbr];
    const coords = COORDS_BY_ABBR.get(info.abbr);
    if (coords && REGION_TZ[coords.region]) return REGION_TZ[coords.region];
  }
  return 'America/Los_Angeles';
}

// ── Venue GPS Coordinates ─────────────────────────────────
export const VENUE_COORDS = {
  'Horseshoe / Paris Las Vegas': { lat: 36.1162, lng: -115.1745, region: 'NV' },
  'Horseshoe Las Vegas':         { lat: 36.1162, lng: -115.1745, region: 'NV' },
  'Paris Las Vegas':             { lat: 36.1162, lng: -115.1745, region: 'NV' },
  'Wynn Las Vegas':              { lat: 36.1267, lng: -115.1624, region: 'NV' },
  'Wynn':                        { lat: 36.1267, lng: -115.1624, region: 'NV' },
  'Aria':                        { lat: 36.1073, lng: -115.1765, region: 'NV' },
  'Aria Resort & Casino':        { lat: 36.1073, lng: -115.1765, region: 'NV' },
  'Resorts World':               { lat: 36.1247, lng: -115.1697, region: 'NV' },
  'Venetian':                    { lat: 36.1212, lng: -115.1696, region: 'NV' },
  'Venetian DeepStack Extravaganza': { lat: 36.1212, lng: -115.1696, region: 'NV' },
  'WSOPC Horseshoe Las Vegas':   { lat: 36.1162, lng: -115.1745, region: 'NV' },
  'Golden Nugget':               { lat: 36.1711, lng: -115.1447, region: 'NV' },
  'South Point':                 { lat: 36.0118, lng: -115.1720, region: 'NV' },
  'Orleans':                     { lat: 36.1020, lng: -115.2013, region: 'NV' },
  'MGM Grand':                   { lat: 36.1024, lng: -115.1696, region: 'NV' },
  'MGM National Harbor':         { lat: 38.7828, lng: -77.0189, region: 'MD' },
  'Irish Poker Open':            { lat: 53.3438, lng: -6.2530, region: 'IE' },
  'Irish Poker Open 2027':       { lat: 53.3438, lng: -6.2530, region: 'IE' },
  // Casino de Marrakech at the Es Saadi resort, Hivernage. MOROCCO, not MA: MA is Massachusetts.
  'Irish Open Marrakech 2026':   { lat: 31.6247, lng: -8.0102, region: 'MOROCCO' },
  'Turning Stone Casino':        { lat: 43.1215, lng: -75.5130, region: 'NY' },
  'Texas Card House':            { lat: 30.3553, lng: -97.7069, region: 'TX' },
  'Caesars Palace':              { lat: 36.1162, lng: -115.1745, region: 'NV' },
  'Seminole Hard Rock':          { lat: 26.0512, lng: -80.2109, region: 'FL' },
  'WSOP Europe':                 { lat: 50.0880, lng: 14.4208, region: 'CZ' },
  'Borgata':                     { lat: 39.3772, lng: -74.4378, region: 'NJ' },
  'Foxwoods':                    { lat: 41.4719, lng: -71.9699, region: 'CT' },
  'Thunder Valley':              { lat: 38.8023, lng: -121.2268, region: 'CA' },
  'Bellagio':                    { lat: 36.1129, lng: -115.1765, region: 'NV' },
  'Lodge Poker Club':            { lat: 30.6023, lng: -97.8603, region: 'TX' },
  'bestbet Jacksonville':        { lat: 30.3568, lng: -81.6085, region: 'FL' },
  "Bally's Lake Tahoe":          { lat: 38.9574, lng: -119.9459, region: 'CA' },
  "Harrah's Cherokee":           { lat: 35.4617, lng: -83.3225, region: 'NC' },
  'WSOPC Cherokee':              { lat: 35.4617, lng: -83.3225, region: 'NC' },
  'Choctaw Casino':              { lat: 34.0289, lng: -96.3931, region: 'OK' },
  'Horseshoe Tunica':            { lat: 34.6965, lng: -90.3398, region: 'MS' },

  // ── Feed PROPERTY strings for rooms that have never had a curated series ──
  // getVenueCoords also looks the feed row's `property` up here by its exact name, so these
  // keys must match the watcher's spelling verbatim. City-level entries follow the same
  // standard as PROPERTY_COORDS below: town centre, within a few miles, fine for the 100-mile
  // default radius. (Rooms whose property has EVER appeared as a curated longName resolve via
  // ABBR_BY_PROPERTY instead and don't need a row.)
  'Ameristar Casino St. Charles':   { lat: 38.7687, lng: -90.4796, region: 'MO', approx: true },  // city-level
  'Aria Casino':                    { lat: 36.1073, lng: -115.1765, region: 'NV' },
  "Bally's Black Hawk Casino":      { lat: 39.7972, lng: -105.4917, region: 'CO', approx: true }, // city-level
  'Bay 101 Casino':                 { lat: 37.3697, lng: -121.9223, region: 'CA', approx: true }, // city-level
  'Caesars New Orleans':            { lat: 29.9490, lng: -90.0765, region: 'LA' },
  'Casino Gran Via Madrid':         { lat: 40.4203, lng: -3.7058, region: 'ES' },
  'Casino Middelkerke betFirst':    { lat: 51.1856, lng: 2.8203, region: 'BE', approx: true },    // city-level
  'Celebrity Card Club Odessa':     { lat: 31.8457, lng: -102.3676, region: 'TX', approx: true }, // city-level
  'Chamada Prestige Hotel & Spa':   { lat: 35.3417, lng: 33.3186, region: 'CY', approx: true },   // city-level (Kyrenia)
  'Chances Casino Kelowna':         { lat: 49.8880, lng: -119.4960, region: 'BC', approx: true }, // city-level
  'Chinook Winds Casino':           { lat: 44.9713, lng: -124.0179, region: 'OR', approx: true }, // city-level
  'Commerce Casino':                { lat: 33.9963, lng: -118.1537, region: 'CA' },
  'Elite Poker Lounge Brownsville': { lat: 25.9017, lng: -97.4975, region: 'TX', approx: true },  // city-level
  'Foxwoods Casino':                { lat: 41.4719, lng: -71.9699, region: 'CT' },
  'Grand Victoria Casino':          { lat: 42.0354, lng: -88.2826, region: 'IL', approx: true },  // city-level (Elgin)
  'Hard Rock Hotel & Casino Bristol': { lat: 36.5951, lng: -82.1887, region: 'VA', approx: true }, // city-level
  "Harrah's Pompano Beach":         { lat: 26.2379, lng: -80.1248, region: 'FL', approx: true },  // city-level
  'Horseshoe Casino Council Bluffs':{ lat: 41.2619, lng: -95.8608, region: 'IA', approx: true },  // city-level
  'Inspire Entertainment Resort':   { lat: 37.4438, lng: 126.4494, region: 'KR', approx: true },  // city-level (Incheon)
  'MGM Cotai':                      { lat: 22.1470, lng: 113.5590, region: 'MACAU', approx: true }, // city-level
  'Potawatomi Hotel & Casino':      { lat: 43.0192, lng: -87.9370, region: 'WI' },
  'Pure Casino Yellowhead':         { lat: 53.5726, lng: -113.4938, region: 'AB', approx: true },  // city-level (Edmonton)
  'Rivers Casino Philadelphia':     { lat: 39.9606, lng: -75.1417, region: 'PA' },
  'Rivers Casino Schenectady':      { lat: 42.8266, lng: -73.9276, region: 'NY' },
  'Spades Poker House Baytown':     { lat: 29.7355, lng: -94.9774, region: 'TX', approx: true },   // city-level
  'Sycuan Casino':                  { lat: 32.7357, lng: -116.8697, region: 'CA', approx: true },  // city-level (El Cajon)
  'Texas Card House Houston':       { lat: 29.7604, lng: -95.3698, region: 'TX', approx: true },   // city-level
  'Texline Card House':             { lat: 36.3790, lng: -103.0197, region: 'TX', approx: true },  // city-level
};

// ── Property GPS coordinates (keyed by venue abbreviation) ──
// VENUE_COORDS above is keyed by the raw venue string, which only ever covered the
// legacy venues. Feed rows carry a SERIES title, so none of them resolved — and the two
// location filters then disagreed: the distance filter KEPT an un-located event (so
// "within 50 miles" quietly listed events across the country) while the region filter
// DROPPED it (so picking "Texas" hid every feed event, including the Texas ones).
//
// Keying by abbreviation means every series at a property inherits one coordinate, the
// same way they share a strip color. Coordinates were geocoded through Nominatim — the
// service the app's own /api/geocode already uses — from the watcher's venue_name +
// city_state, then sanity-checked against the expected state. Entries marked city-level
// are small card rooms OSM has no record for by name; they resolve to the town centre,
// which is within a few miles and fine for the 100-mile default radius. Replace any of
// them with exact coordinates when it matters. Each carries `approx: true` (here and in
// VENUE_COORDS) so the venue map says "Approximate location" instead of pinning the room
// on a town square; drop the flag with the comment when an exact coordinate replaces it.
export const PROPERTY_COORDS = {
  'AMERISTAR':        { lat: 41.65264, lng: -87.43455, region: 'IN' },  
  'BESTBET':          { lat: 30.3568, lng: -81.6085, region: 'FL' },   
  'BIG BOLA':         { lat: 19.37721, lng: -99.25453, region: 'MX', approx: true },     // city-level
  'BORGATA':          { lat: 39.37853, lng: -74.43493, region: 'NJ' },  
  'BOSSIER CITY':     { lat: 32.5153, lng: -93.73822, region: 'LA' },  
  'BRATISLAVA':       { lat: 48.1517, lng: 17.10931, region: 'SK', approx: true },      // city-level
  'CAESARS SO IN':    { lat: 38.17941, lng: -85.90355, region: 'IN' },  
  'CAESARS VA':       { lat: 36.57095, lng: -79.42819, region: 'VA' },  
  'CANTERBURY':       { lat: 44.78731, lng: -93.48137, region: 'MN' },  
  'CASINO MALTA':     { lat: 35.92069, lng: 14.49359, region: 'MT', approx: true },      // city-level
  'CHAMPIONS':        { lat: 29.98425, lng: -95.53042, region: 'TX' },  
  'CHEROKEE':         { lat: 35.46987, lng: -83.30399, region: 'NC' },  
  'CHICAGO CHAR':     { lat: 41.85003, lng: -88.31257, region: 'IL', approx: true },     // city-level
  'DANIA BEACH':      { lat: 26.05338, lng: -80.13719, region: 'FL' },  
  'DAYTONA':          { lat: 29.21081, lng: -81.02283, region: 'FL', approx: true },     // city-level
  'DOWNSTREAM':       { lat: 36.99676, lng: -94.62685, region: 'OK' },  
  'ELITE MCALLEN':    { lat: 26.19347, lng: -98.26734, region: 'TX' },  
  'FIREKEEPERS':      { lat: 42.29724, lng: -85.07504, region: 'MI' },  
  'GRATON':           { lat: 38.3601, lng: -122.72263, region: 'CA' }, 
  'HARD ROCK':        { lat: 26.05173, lng: -80.21124, region: 'FL' },  
  'HARRAHS AC':       { lat: 39.38472, lng: -74.42738, region: 'NJ' },  
  'HC COLUMBUS':      { lat: 39.94729, lng: -83.10746, region: 'OH' },  
  'HR CINCINNATI':    { lat: 39.1082, lng: -84.50677, region: 'OH' },  
  'HR TAMPA':         { lat: 27.99365, lng: -82.37105, region: 'FL' },  
  'HR TULSA':         { lat: 36.16536, lng: -95.76544, region: 'OK' },  
  'JACK CLEVELAND':   { lat: 41.49828, lng: -81.69299, region: 'OH' },  
  'LIECHTENSTEIN':    { lat: 47.20517, lng: 9.50263, region: 'LI' },    
  'LIVE! PHILLY':     { lat: 39.9098, lng: -75.16483, region: 'PA' },  
  'LODGE':            { lat: 30.6023, lng: -97.8603, region: 'TX' },   
  'MD LIVE!':         { lat: 39.19289, lng: -76.72414, region: 'MD', approx: true },     // city-level
  'MGM NH':           { lat: 38.79506, lng: -77.00916, region: 'MD' },  
  'MOHEGAN SUN':      { lat: 41.49236, lng: -72.08971, region: 'CT' },  
  'OCALABETS':        { lat: 29.1872, lng: -82.14009, region: 'FL', approx: true },     // city-level
  'ONE-EYED JACKS':   { lat: 27.33658, lng: -82.53085, region: 'FL', approx: true },     // city-level
  'ORANGE CITY':      { lat: 28.94888, lng: -81.29867, region: 'FL', approx: true },     // city-level
  'OXFORD DOWNS':     { lat: 29.00859, lng: -82.03481, region: 'FL', approx: true },     // city-level
  'PALACE POKER':     { lat: 32.74596, lng: -96.99778, region: 'TX', approx: true },     // city-level
  'PARX':             { lat: 40.11853, lng: -74.95271, region: 'PA' },  
  'PLAYGROUND':       { lat: 45.37676, lng: -73.70632, region: 'CA-QC' },  
  'PORTLAND':         { lat: 45.56237, lng: -122.5792, region: 'OR' },  
  'SILVERADO':        { lat: 44.37438, lng: -103.72907, region: 'SD', approx: true },    // city-level
  'STAR SYDNEY':      { lat: -33.86792, lng: 151.19505, region: 'AU' },  
  'TALKING STICK':    { lat: 33.54081, lng: -111.86967, region: 'AZ' }, 
  'TCH AUSTIN':       { lat: 30.44562, lng: -97.79045, region: 'TX' },  
  'TCH DALLAS':       { lat: 32.77627, lng: -96.79686, region: 'TX', approx: true },     // city-level
  'THE BARREL':       { lat: 36.74653, lng: -86.56505, region: 'KY' },  
  'THE BIKE':         { lat: 33.96946, lng: -118.1504, region: 'CA', approx: true },     // city-level
  'TUNICA':           { lat: 34.84728, lng: -90.33075, region: 'MS' },  
  'TURNING STONE':    { lat: 43.11505, lng: -75.58879, region: 'NY' },  
  'VENETIAN':         { lat: 36.12171, lng: -115.16934, region: 'NV' }, 
  'WAR ROOM':         { lat: 31.84571, lng: -102.36769, region: 'TX', approx: true },    // city-level
  'WILDHORSE':        { lat: 45.64762, lng: -118.6796, region: 'OR' },  
  'WOLINAK':          { lat: 46.32897, lng: -72.42083, region: 'CA-QC' },  
  'WYNN':             { lat: 36.12662, lng: -115.1654, region: 'NV' },
  'WYNN WPT':         { lat: 36.12662, lng: -115.1654, region: 'NV' },   // WPT World Championship strip; same building as WYNN

  'GRAN VIA':         { lat: 40.42015,   lng: -3.70103,    region: 'ES' },
  'GRAND VICTORIA':   { lat: 42.03132,   lng: -88.27965,   region: 'IL' },
  'PARTOUCHE':        { lat: 48.87146,   lng: 2.307,       region: 'FR' },
  'THE RESERVE':      { lat: 41.60464,   lng: -83.663,     region: 'OH' },
};

// abbr → coordinates, merging both tables. PROPERTY_COORDS wins; legacy VENUE_COORDS
// entries fill in the rest by resolving each legacy venue name to its abbreviation.
// That second half matters: a room the app has only ever known by name (Thunder Valley,
// Foxwoods, Choctaw…) has no PROPERTY_COORDS row, so when the feed later carries a series
// there, the series would resolve to an abbr with no coordinate and drop out of both
// location filters. Merging here fixes that for every such room at once.
const COORDS_BY_ABBR = (() => {
  const m = new Map(Object.entries(PROPERTY_COORDS));
  for (const name of Object.keys(VENUE_COORDS)) {
    const info = VENUE_MAP[name];
    if (info && !m.has(info.abbr)) m.set(info.abbr, VENUE_COORDS[name]);
  }
  return m;
})();

// property name → abbr, built from the curated entries' longNames. By convention a curated
// series entry's longName IS the hosting room's property string (it comes from the watcher's
// series_directory), so any room that has EVER had a curated series resolves every FUTURE
// uncurated series at that room through its `property` — "Big Stax XL" arrives with property
// "Parx Casino", which "Big Stax XXXIX"'s curated row already binds to PARX and its coordinates.
// The "WSOPC " longName prefix is display-only (isRingEvent keys on it) and is stripped here.
// NOTE: this must NOT guess by derived abbreviation — "Hard Rock Casino Cincinnati" derives to
// the same 'HARD ROCK' abbr as Seminole Hollywood, 900 miles away. Exact property names only.
const ABBR_BY_PROPERTY = (() => {
  const m = new Map();
  for (const info of Object.values(VENUE_MAP)) {
    const prop = (info.longName || '').replace(/^WSOPC\s+/, '');
    if (prop && !m.has(prop)) m.set(prop, info.abbr);
  }
  return m;
})();

// Resolve a venue string to coordinates: an explicit legacy entry first, then the curated
// venue entry's abbr, then the hosting room named by the feed's `property` (pass it from the
// row when you have it — the PROPERTY_BY_VENUE fallback only knows venues something already
// rendered). Returns null when the location is genuinely unknown — callers must decide what
// that means rather than assuming a match. Before the property arm existed, every uncurated
// feed series lacked coordinates and BOTH location filters silently hid it — 110 of 194 feed
// venues, including entire series the watcher had just added (Big Stax XL, the 2026 RRPO).
//
// Last comes RESOLVED_COORDS: what the server placed from the sources themselves (PokerAtlas's own
// venue coordinates, or the room and town a WSOP.com stop page names — server.js
// resolveVenueCoords). It is a fallback, never an override: a curated entry above always wins.
// Without it every room nobody had hand-added was invisible to both location filters — 32 of 92
// live venues, 423 events, on 2026-10-08.
export function getVenueCoords(venue, property) {
  const direct = VENUE_COORDS[venue];
  if (direct) return direct;
  const info = VENUE_MAP[venue];
  const byAbbr = info && COORDS_BY_ABBR.get(info.abbr);
  if (byAbbr) return byAbbr;
  const prop = property || PROPERTY_BY_VENUE.get(venue);
  if (prop) {
    if (VENUE_COORDS[prop]) return VENUE_COORDS[prop];
    const abbr = ABBR_BY_PROPERTY.get(prop);
    const byProp = abbr && COORDS_BY_ABBR.get(abbr);
    if (byProp) return byProp;
  }
  return RESOLVED_COORDS.get(venue) || null;
}

// venue string → { lat, lng, region } from GET /api/venue-coords. Registered before the
// tournament list renders (App.jsx fetchTournaments), the same way registerRowTimezones is,
// so a filter never runs against a list whose coordinates have not arrived.
const RESOLVED_COORDS = new Map();
export function registerVenueCoords(map) {
  if (!map || typeof map !== 'object') return;
  for (const [venue, c] of Object.entries(map)) {
    const lat = Number(c && c.lat), lng = Number(c && c.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const e = { lat, lng, region: (c.region && String(c.region)) || null };
    // A town-centre placement (nominatim-city): the venue map says so.
    if (c.approx) e.approx = true;
    RESOLVED_COORDS.set(venue, e);
  }
}

// ── Location Regions ─────────────────────────────────────
// State-code tests, not bounding boxes. No rectangle fits Texas: the old box
// (lng -106.6..-93.5) also swallowed Bossier City in Louisiana and Hard Rock Tulsa in
// Oklahoma. That went unnoticed while feed venues had no coordinates at all — nothing
// could match any region. Coordinates still drive Las Vegas (a metro, not a state) and
// Europe (a continent), where a radius and a box are the honest shapes.
const NORTHEAST_STATES = new Set(['NY', 'NJ', 'PA', 'CT', 'MA', 'RI', 'VT', 'NH', 'ME', 'MD', 'DE']);
export const LOCATION_REGIONS = {
  lasvegas: { label: 'Las Vegas', test: (c) => haversineDistance(36.115, -115.17, c.lat, c.lng) <= 30 },
  texas: { label: 'Texas', test: (c) => c.region === 'TX' },
  florida: { label: 'Florida', test: (c) => c.region === 'FL' },
  europe: { label: 'Europe', test: (c) => c.lng >= -25 && c.lng <= 40 && c.lat >= 35 && c.lat <= 72 },
  northeast: { label: 'Northeast US', test: (c) => NORTHEAST_STATES.has(c.region) },
};

/* The US state a region implies, for the online availability question: a player who picks Las
   Vegas is in Nevada. Northeast US spans eleven states and Europe none, so they imply nothing.
   Used by first-run setup (utils/onboarding.js) and the location menu (LocationDropdown.jsx). */
export const REGION_JURISDICTION = { lasvegas: 'NV', texas: 'TX', florida: 'FL' };

/* The game and buy-in tests of the Schedule list, moved here unchanged from TournamentsView's
   filter so first-run setup's live count (utils/onboarding.js countSetup) runs the same code and
   the two cannot disagree. Mixed is every game that is not NLH or PLO. */
export function matchesGames(t, filters) {
  if (!filters) return true;
  const selected = filters.selectedGames || [];
  if (selected.length > 0 || filters.mixedOnly) {
    const isMixed = t.game_variant !== 'NLH' && t.game_variant !== 'PLO';
    const matchesGame = selected.length > 0 && selected.includes(t.game_variant);
    const matchesMixed = filters.mixedOnly && isMixed;
    if (!matchesGame && !matchesMixed) return false;
  }
  return true;
}

export function matchesBuyin(t, filters) {
  if (!filters) return true;
  if (filters.buyinRanges && filters.buyinRanges.length > 0) {
    const b = Number(t.buyin) || 0;
    const matches = filters.buyinRanges.some(r => {
      if (r === '0-500') return b < 500;
      if (r === '500-1500') return b >= 500 && b < 1500;
      if (r === '1500-5000') return b >= 1500 && b < 5000;
      if (r === '5000-10000') return b >= 5000 && b < 10000;   // every band holds its lower edge only (App improvements 7)
      if (r === '10000+') return b >= 10000;
      return true;
    });
    if (!matches) return false;
  }
  return true;
}

// ── Haversine distance (miles) ────────────────────────────
export function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 3958.8;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon/2) * Math.sin(dLon/2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// The abbreviation in force ON THE EVENT'S DAY, not today's: a November event read in October
// said "EDT" when daylight time would be over by then. Noon UTC of that day sits inside the same
// calendar day in every US zone, clear of the 2 AM switch. No date (or an unreadable one) falls
// back to now.
export function getVenueTzAbbr(venue, date) {
  var tz = getVenueTimezone(venue);
  try {
    var iso = date ? normaliseDate(date) : null;
    var at = iso ? new Date(iso + 'T12:00:00Z') : new Date();
    if (isNaN(at.getTime())) at = new Date();
    var parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(at);
    var tzPart = parts.find(function(p) { return p.type === 'timeZoneName'; });
    return tzPart ? tzPart.value : '';
  } catch(e) { return ''; }
}

// Result cache: (isoDate|h|min|venue) → timestamp. Many tournaments share
// the same date+time+venue (heats/flights), and Array.sort on ~2500 events
// would otherwise invoke toLocaleString 9000+ times. Memoising drops the
// per-call cost from ~0.1ms to a Map lookup.
var parseDateTimeInTzCache = new Map();

export function parseDateTimeInTz(date, time, venue) {
  if (!date) return NaN;
  var t = (time && time !== 'TBD') ? time : '12:00 AM';
  var tz = getVenueTimezone(venue);
  var isoDate = normaliseDate(date);
  if (!isoDate) return NaN;
  var m = t.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  var h, min;
  if (m) {
    h = parseInt(m[1]);
    if (m[3].toUpperCase() === 'PM' && h !== 12) h += 12;
    if (m[3].toUpperCase() === 'AM' && h === 12) h = 0;
    min = m[2];
  } else {
    var m24 = t.match(/^(\d{1,2}):(\d{2})$/);
    h = m24 ? parseInt(m24[1]) : 12;
    min = m24 ? m24[2] : '00';
  }
  var cacheKey = isoDate + '|' + h + '|' + min + '|' + tz;
  var cached = parseDateTimeInTzCache.get(cacheKey);
  if (cached !== undefined) return cached;
  var dtStr = isoDate + 'T' + String(h).padStart(2, '0') + ':' + min + ':00';
  var result;
  try {
    var naive = new Date(dtStr + 'Z');
    var utcStr = naive.toLocaleString('en-US', { timeZone: 'UTC' });
    var tzStr = naive.toLocaleString('en-US', { timeZone: tz });
    var utcMs = new Date(utcStr).getTime();
    var tzMs = new Date(tzStr).getTime();
    var offset = utcMs - tzMs;
    result = naive.getTime() + offset;
  } catch(e) {
    result = new Date(dtStr).getTime();
  }
  parseDateTimeInTzCache.set(cacheKey, result);
  return result;
}

// ── Helpers ──────────────────────────────────────────────
/* Does this event pass the chosen location?
   One predicate, used both by the list's own filter and by the panel that
   builds its option lists — so the options can never offer a venue, variant or
   buy-in band that the list would then refuse to show. A venue with no
   coordinates is excluded by both location modes, which is the existing
   behaviour and is deliberate: an unknown position cannot be said to be near
   anything.

   An ONLINE event is the one case where that rule is wrong rather than strict.
   It has no coordinates because it has no place, not because we failed to look
   one up — so every location filter would hide all of it, with nothing on screen
   to say why. Online is answered by its own predicate (matchesOnline) instead,
   and location abstains here.

   Several places (owner, 2026-11-26; utils/location-places.js): the event passes when it is near
   ANY of them, each point with its own radius. A place that narrows nothing (a point with no
   radius, a region this build does not know) lets everything through, as one alone always did. */
export function matchesLocation(t, filters) {
  if (!filters) return true;
  if (isOnline(t)) return true;
  const places = placesOf(filters);
  if (!places.length) return true;
  if (places.some(p => p.locationRegion ? !LOCATION_REGIONS[p.locationRegion] : !p.maxDistance)) return true;
  const coords = getVenueCoords(t.venue, t.property);
  if (!coords) return false;   // an unknown position is near nothing
  return places.some(p => p.locationRegion ? LOCATION_REGIONS[p.locationRegion].test(coords)
    : haversineDistance(p.userLocation.lat, p.userLocation.lng, coords.lat, coords.lng) <= Number(p.maxDistance));
}

/* Should this event show, given the Online toggle?
   Separate from matchesLocation on purpose: one answers "is it near you", the
   other "do you want to see online play at all", and an online event has to pass
   the second whatever the first says. Defaults to showing — an absent filters
   object, or a filter set saved before this existed, must not hide events. */
export function matchesOnline(t, filters) {
  if (!filters) return true;
  if (!isOnline(t)) return true;
  if (filters.showOnline === false) return false;
  /* "Only what I can play." Removes online events on a site we KNOW is
     unavailable in the user's state, and nothing else — an offshore site
     publishes no state list, and dropping those would silently empty half the
     online schedule while appearing to answer a question about licensing.
     Without a jurisdiction the toggle cannot mean anything, so it abstains
     rather than filtering on a blank. */
  if (filters.onlyAvailableOnline && filters.jurisdiction) {
    if (!isSiteAvailable(t.site, filters.jurisdiction)) return false;
  }

  /* Per-site rules. One buy-in floor across every online room says the wrong
     thing everywhere: ACR runs to $25,500 and Phenom tops out at $500, so a
     figure that trims ACR sensibly switches Phenom off, and one that keeps
     Phenom's schedule drowns the list in GGPoker micros. Same for series: the
     rooms that matter for a series are not the rooms worth watching daily.
     Absent rules mean no restriction, so a saved filter set from before this
     existed behaves exactly as it did. */
  const rule = filters.siteRules && t.site ? filters.siteRules[t.site] : null;
  return passesSiteRule(t, rule);
}

/** One room's rule against one online event. Shared by matchesOnline and
    CalendarView's filter block so the two views cannot drift. */
export function passesSiteRule(t, rule) {
  if (!rule) return true;
  /* A room switched off is off outright — checked before the other rules,
     which are refinements WITHIN a room the user still wants to see. */
  if (rule.hidden) return false;
  if (rule.seriesOnly && !isSeriesEvent(t)) return false;
  const buyin = Number(t.buyin || 0);
  const floor = Number(rule.minBuyin);
  if (Number.isFinite(floor) && floor > 0 && buyin < floor) return false;
  const ceiling = Number(rule.maxBuyin);
  if (Number.isFinite(ceiling) && ceiling > 0 && buyin > ceiling) return false;
  return true;
}

/** A rule that restricts nothing. Dropped from siteRules rather than kept, so
    the "N set" count stays honest and a cleared field really is cleared. */
export function siteRuleIsEmpty(r) {
  return !r || (!r.hidden && !r.seriesOnly && !(Number(r.minBuyin) > 0) && !(Number(r.maxBuyin) > 0));
}

/** Is this online event part of a SERIES, as opposed to the room's standing
 *  schedule?
 *
 *  The emitter names an online venue either "<Site> <Series>" or, for a
 *  non-series event, "<Site> Schedule" — see venueFor() in the watcher's
 *  emit/online-feed.ts. That convention is the only signal in the row, so it is
 *  read here rather than guessed at from the event name, and the two must change
 *  together. A live (non-online) event is not answered by this at all. */
export function isSeriesEvent(t) {
  if (!t || !isOnline(t)) return false;
  return !/\sSchedule$/.test(String(t.venue || '').trim());
}

export function normaliseDate(d) {
  if (!d) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
  var dt = new Date(d + ' 12:00:00');
  if (isNaN(dt.getTime())) return '';
  var y = dt.getFullYear();
  var m = String(dt.getMonth() + 1).padStart(2, '0');
  var day = String(dt.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

/**
 * The header subtitle: the span the UPCOMING events cover, rather than a
 * hardcoded season that goes stale as the feed window moves.
 *
 *   same month      → "august 2026"
 *   same year       → "august-november 2026"
 *   across new year → "december 2026-february 2027"
 *
 * Upcoming, not everything: the feed keeps events well after they are played
 * (the DB currently reaches back to March), and a label starting five months
 * in the past describes nothing anyone is looking at. Cutoff is getToday(),
 * so debug time-travel moves the label too.
 *
 * The stored `date` is human-readable ("April 1, 2026"), so every value goes
 * through normaliseDate first — after that they are ISO and min/max is a
 * string comparison, with no Date parsing and no timezone rollover.
 *
 * Returns '' when there is nothing to describe. The pre-login screens have no
 * tournament data of their own: the server writes the same range into the page
 * (lib/season-label.js), which getStoredSeasonLabel() reads.
 */
export function formatSeasonLabel(tournaments) {
  if (!Array.isArray(tournaments) || tournaments.length === 0) return '';
  return seasonLabelOf(tournaments.map((t) => normaliseDate(t && t.date)), getToday());
}

/**
 * The wording when no date range is to be had: no events upcoming, or the native
 * app's first launch, whose page ships in the app. Kept in step with the same
 * literal inlined in index.html, which the server replaces when it has a range.
 */
export const SEASON_FALLBACK = 'the poker calendar';

/**
 * The season label for screens that render before tournaments exist: the login
 * screen, the shared-schedule states, and the splash. On the web the server has
 * written the current range into the page. The native app's page ships in the
 * app, so there it is the previous run's answer, which App.jsx persists on every
 * load and AuthScreen refreshes from the server.
 */
export function getStoredSeasonLabel() {
  const meta = typeof document !== 'undefined' && document.querySelector('meta[name="season-label"]');
  return (meta && meta.content) || localStorage.getItem('seasonLabel') || SEASON_FALLBACK;
}

export function daysBetween(a, b) { return Math.round((new Date(b) - new Date(a)) / 86400000); }
// addDays returns YYYY-MM-DD using LOCAL date components, not toISOString
// (which would force UTC and roll the date over for users east of UTC).
export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T12:00:00');
  d.setDate(d.getDate() + n);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
export function fmtShortDate(d) { const dt = new Date(d + 'T12:00:00'); return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); }

// parseTournamentTime — venue-timezone aware. An event labelled "6:10
// PM" at a Vegas venue happens at 6:10 PM PDT regardless of where the
// user is sitting, so we resolve the timestamp through the venue's
// timezone instead of the user's local clock. Without this, "is this
// event in the future?" / time-remaining math was wrong by exactly
// (user_tz_offset - venue_tz_offset) hours.
export function parseTournamentTime(t) {
  const time = (t.time && t.time !== 'TBD') ? t.time : '12:00 AM';
  if (t.venue) {
    const ms = parseDateTimeInTz(t.date, time, t.venue);
    if (!isNaN(ms)) return ms;
  }
  return parseDateTime(t.date, time);
}

export function parseDateTime(date, time) {
  if (!date) return NaN;
  const t = (time && time !== 'TBD') ? time : '12:00 AM';
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const m24 = t.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (m24) {
      let h = parseInt(m24[1]);
      if (m24[3].toUpperCase() === 'PM' && h !== 12) h += 12;
      if (m24[3].toUpperCase() === 'AM' && h === 12) h = 0;
      return new Date(`${date}T${String(h).padStart(2,'0')}:${m24[2]}:00`).getTime();
    }
    return new Date(`${date}T${t}:00`).getTime();
  }
  return new Date(`${date} ${t}`).getTime();
}

/**
 * When late registration closes, as a timestamp (NaN when nobody can say).
 *   an instant ("2026-11-10T22:45:00Z", a room clock's figure)  as given;
 *   a clock time ("19:45", "7:45 PM")  in the ROOM's zone, as the start is (App improvements 1): read in the
 *     phone's zone it closed three hours early on an East Coast phone looking at a Las Vegas room; a close
 *     earlier than the start is the next day's;
 *   a bare level ("12", "Level 12")  as the room-clock path reads it (live-clocks.js clockRegEnd): it closes as
 *     level 12 starts, or as it ends when the re-entry text says "end of level" (App improvements 2, 102, 103;
 *     read as an hour it closed at noon, or not at all). Breaks are not in the feed, so it can be early by one.
 * `venue` gives the zone; `ctx` { startMs, levelMin, endOf } the start, the level length and that rule.
 */
/**
 * A server stamp as a time (App improvements 353): SQLite's CURRENT_TIMESTAMP is UTC with no zone
 * ("2026-11-10 16:04:48"), which a browser reads as LOCAL time: five hours ahead in New York, so every group
 * message read "just now" for five hours. A stamp with a zone or a T is read as written.
 */
export function parseServerStamp(ts) {
  if (ts == null || ts === '') return NaN;
  if (typeof ts === 'number') return ts;
  const s = String(ts).trim();
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(s);
  if (m) return Date.parse(`${m[1]}T${m[2]}Z`);
  return Date.parse(s);
}

/** A start time that is not announced: empty or "TBD" (App improvements 9). */
export function isTbd(time) { return !time || /^\s*tbd\s*$/i.test(String(time)); }

/* How much of late registration is left, 0..1, for the bar under a card (owner, 2026-12-01: "I don't understand why this
   late reg bar is mostly over when the tournament is in level 1"). Measured against the event's own window, its start to
   the close: it was the time left over a fixed 12 hours, so a 4-hour window 23 minutes in drew 30% (3h 38m of 12h).
   With no start to measure from (no time, or a close at or before it) it falls back to that 12-hour scale. */
export const LATE_REG_FALLBACK_MS = 12 * 60 * 60 * 1000;
export function lateRegShare(endMs, startMs, now) {
  const left = endMs - now;
  if (!(left > 0)) return 0;
  const span = Number.isFinite(startMs) && endMs > startMs ? endMs - startMs : LATE_REG_FALLBACK_MS;
  return Math.min(1, Math.max(0, left / span));
}

export function parseLateRegEnd(lateRegEnd, eventDate, venue = null, ctx = null) {
  if (lateRegEnd == null || lateRegEnd === '') return NaN;
  const s = String(lateRegEnd).trim();
  if (s.length > 10 && !/^level/i.test(s)) return new Date(s).getTime();
  const isoDate = normaliseDate(eventDate);
  const hm = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
  if (hm && isoDate) {
    let h = parseInt(hm[1], 10);
    const ap = hm[3] ? hm[3].toUpperCase() : null;
    if (ap === 'PM' && h !== 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    if (h > 23) return NaN;
    let ms = NaN;
    if (venue) {
      const t12 = `${h % 12 === 0 ? 12 : h % 12}:${hm[2]} ${h < 12 ? 'AM' : 'PM'}`;
      ms = parseDateTimeInTz(isoDate, t12, venue);
    }
    if (isNaN(ms)) ms = new Date(`${isoDate}T${String(h).padStart(2, '0')}:${hm[2]}:00`).getTime();
    if (ctx && ctx.startMs && !isNaN(ms) && ms < ctx.startMs) ms += 86400000;
    return ms;
  }
  const lv = s.match(/^(?:level\s*|lvl\s*|l)?(\d{1,2})$/i);
  if (lv && ctx && ctx.startMs && ctx.levelMin > 0) {
    const levels = Math.max(0, parseInt(lv[1], 10) - 1 + (ctx.endOf ? 1 : 0));
    return ctx.startMs + levels * ctx.levelMin * 60000;
  }
  return NaN;
}

/** A late-reg value that is a level number: the level, else null ("12", "Level 12"). */
export function lateRegLevel(lateRegEnd) {
  const m = String(lateRegEnd == null ? '' : lateRegEnd).trim().match(/^(?:level\s*|lvl\s*|l)?(\d{1,2})$/i);
  return m ? parseInt(m[1], 10) : null;
}

/** The start and level length parseLateRegEnd needs for a level, from an event's fields. */
export function lateRegCtx(t) {
  if (!t) return null;
  const startMs = parseTournamentTime(t);
  const levelMin = parseInt(String(t.level_duration == null ? '' : t.level_duration), 10) || 0;
  const endOf = /(end of|through)\s*level/i.test(t.reentry || '');
  return { startMs: isNaN(startMs) ? null : startMs, levelMin, endOf };
}

/** An event's late-reg close: the real clock's figure when given, else its own (zone and level aware). */
export function lateRegCloseOf(t, end = t && t.late_reg_end) {
  if (!t || !end) return NaN;
  return parseLateRegEnd(end, t.date, t.venue, lateRegCtx(t));
}

/** A close printed in the room's zone with its label ("7:45 PM PST"), as the start is printed. */
export function fmtCloseInRoom(ms, venue, date) {
  if (isNaN(ms)) return '';
  let tz = null;
  try { tz = venue ? getVenueTimezone(venue) : null; } catch (e) { tz = null; }
  const opts = { hour: 'numeric', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) };
  let clock;
  try { clock = new Date(ms).toLocaleTimeString('en-US', opts); } catch (e) { clock = new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }
  const abbr = venue ? getVenueTzAbbr(venue, date) : '';
  return abbr ? `${clock} ${abbr}` : clock;
}

export function findClosestFlight(flights, satTimestamp) {
  if (flights.length === 0) return null;
  const withTime = flights
    .map(f => ({ id: f.id, date: normaliseDate(f.date), ts: parseTournamentTime(f) }))
    .sort((a, b) => a.ts - b.ts);
  const after = withTime.find(f => f.ts > satTimestamp);
  if (after) return after;
  return withTime[withTime.length - 1];
}

export function getIfIBustEvents(event, allTournaments, scheduleIds) {
  if (!event || !allTournaments || !scheduleIds) return [];
  var eventStart = parseDateTime(event.date, event.time);
  if (isNaN(eventStart)) return [];
  var sameDate = normaliseDate(event.date);
  return allTournaments.filter(function(t) {
    if (t.id === event.id) return false;
    if (t.venue !== event.venue) return false;
    if (!scheduleIds.has(t.id)) return false;
    var tDate = normaliseDate(t.date);
    if (tDate !== sameDate) return false;
    var tStart = parseDateTime(t.date, t.time);
    if (isNaN(tStart)) return false;
    if (tStart >= eventStart) return false;
    return true;
  }).sort(function(a, b) {
    return parseTournamentTime(a) - parseTournamentTime(b);
  });
}

// Candidates for an "If I Bag" condition: scheduled events ending on or
// before this event's date that have a corresponding restart (Day 2). The
// idea is that you'd commit to playing this event only if you bagged from a
// prior multi-day event and now have time/energy to play.
export function getIfIBagEvents(event, allTournaments, scheduleIds) {
  if (!event || !allTournaments || !scheduleIds) return [];
  var thisDate = normaliseDate(event.date);
  // Identify event_numbers that are known multi-day (have a restart row)
  var restartNumbers = new Set();
  for (var i = 0; i < allTournaments.length; i++) {
    var t = allTournaments[i];
    if (t.is_restart && t.event_number) restartNumbers.add(String(t.event_number));
  }
  return allTournaments.filter(function(t) {
    if (t.id === event.id) return false;
    if (!scheduleIds.has(t.id)) return false;
    if (t.is_restart) return false; // candidate is the Day 1, not the restart
    if (!t.event_number || !restartNumbers.has(String(t.event_number))) return false;
    var tDate = normaliseDate(t.date);
    if (!tDate || tDate > thisDate) return false;
    return true;
  }).sort(function(a, b) {
    return parseTournamentTime(a) - parseTournamentTime(b);
  });
}

export function formatBuyin(val, venue) {
  if (!val && val !== 0) return '\u2014';
  // Sign OUTSIDE the symbol. Concatenating symbol-then-number produced
  // $-4,250 for a negative, while formatCurrencyAmount produced -$4,250 \u2014 two
  // money grammars in one product, and the staking backer summary, the
  // settlement net line and the group leaderboard all used the broken one.
  const n = Number(val) || 0;
  return (n < 0 ? MINUS : '') + currencySymbol(venue || '') + Math.abs(n).toLocaleString();
}

export function calculateCountdown(date, time, venue) {
  const d = venue ? parseDateTimeInTz(date, time, venue) : parseDateTime(date, time);
  const diff = d - getNow();
  if (diff < 0) return null;
  const days = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  const mins = Math.floor((diff % 3600000) / 60000);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

// ── POY Points ────────────────────────────────────────────
export const NON_POY_KEYWORDS = ['senior', 'super senior', 'ladies', 'tag team',
                            'industry', 'employees', 'online'];

export function isPOYEligible(t) {
  if (!isBraceletEvent(t)) return false;
  const name = (t.event_name || '').toLowerCase();
  return !NON_POY_KEYWORDS.some(kw => name.includes(kw));
}

export function isSixMax(eventName) {
  return /6[- ]?handed|6[- ]?max/i.test(eventName || '');
}

export function calculatePOYPoints(buyin, finishPlace, totalEntries, cashed, eventName) {
  if (!totalEntries || totalEntries < 1) return null;
  if (cashed && !finishPlace) return null;

  let rankRatio;
  if (!cashed) {
    rankRatio = 1;
  } else {
    rankRatio = finishPlace / totalEntries;
    if (rankRatio <= 0) rankRatio = 1 / totalEntries;
    if (rankRatio > 1) rankRatio = 1;
  }

  let C;
  if (!cashed) {
    C = 1;
  } else if (finishPlace === 1) {
    C = 6;
  } else {
    const ftCutoff = isSixMax(eventName) ? 6 : 9;
    C = finishPlace <= ftCutoff ? 4 : 2;
  }

  const buyinRoot = Math.pow(buyin, 1 / 4.5);
  const lnAbs = Math.abs(Math.log(rankRatio));
  const lnPow = Math.pow(lnAbs, 1.7);
  return Math.round(C * buyinRoot * lnPow * 10) / 10;
}

export function extractConditions(t, sharedView) {
  if (!t.conditions_json) return [];
  const isPublic = !!t.condition_is_public;
  if (sharedView && !isPublic) return [];
  try {
    const conditions = JSON.parse(t.conditions_json);
    return Array.isArray(conditions) ? conditions : [];
  } catch(e) { return []; }
}

/* The event a plan names, as a player says it (owner, 2026-11-30, from the App Store screenshots: a plan read "If bust
   from #26-306255-20261203", the feed's own id, after an emoji): its number where the room numbers it, and its
   flight or day where it has one, since two flights of one event share the number ("#26 Flight A"); else the
   event's name. No emoji (the owner's rule, 2026-11-27). */
export function planTarget(dep, self) {
  if (!dep) return 'the other event';
  const n = shortEventNumber(dep.event_number);
  const { base, stage } = splitEventStage(dep.event_name || '');
  const ref = stage ? (n ? `#${n} ${stage}` : stage) : n ? `#${n}` : (base || dep.event_name || 'the other event');
  // At another series or room, which room: its strip's name, as the card's strip reads ("Venetian #26 Flight A").
  if (self && (dep.venue || '') !== (self.venue || '')) {
    const abbr = (getVenueInfo(dep.venue, dep.property) || {}).abbr || '';
    const room = abbr.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Wpt|Wsop|Wsopc|Ept|Msp|Mspt|Rgps|Hpt|Dsto)\b/g, (m) => m.toUpperCase());
    if (room) return `${room} ${ref}`;
  }
  return ref;
}

export function formatConditionLabel(c, allTournaments, self) {
  if (c.type === 'PROFIT_THRESHOLD') return `If up $${Number(c.profitThreshold).toLocaleString()}`;
  const ref = planTarget(allTournaments && allTournaments.find(t => t.id === c.dependsOnId), self);
  if (c.type === 'IF_WIN_SEAT') return `If seat in ${ref}`;
  if (c.type === 'IF_NO_SEAT') return `If no seat in ${ref}`;
  if (c.type === 'IF_BUST') return `If bust ${ref}`;
  if (c.type === 'IF_BAG') return `If bag ${ref}`;
  return '';
}

export function formatConditionBadge(c, allTournaments, self) {
  if (c.type === 'PROFIT_THRESHOLD') return `Only if up $${Number(c.profitThreshold).toLocaleString()}`;
  const ref = planTarget(allTournaments && allTournaments.find(t => t.id === c.dependsOnId), self);
  if (c.type === 'IF_WIN_SEAT') return `Only if I win a seat in ${ref}`;
  if (c.type === 'IF_NO_SEAT') return `Only if I miss a seat in ${ref}`;
  if (c.type === 'IF_BUST') return `Only if I bust ${ref}`;
  if (c.type === 'IF_BAG') return `Only if I bag ${ref}`;
  return '';
}

export function detectConflicts(schedule) {
  const conflicts = new Set();
  const expectedConflicts = new Set();
  /* Two events clash when they start at the same INSTANT. Comparing the time text made
     4:00 PM EDT and 4:00 PM PDT a clash (they are three hours apart) and missed 4:00 PM EDT
     against 1:00 PM PDT (the same moment). */
  const sorted = [...schedule].filter(t => t.venue !== 'Personal')
    .map(t => ({ t, ts: parseTournamentTime(t) }))
    .filter(x => Number.isFinite(x.ts))
    .sort((a, b) => a.ts - b.ts);
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i].t, b = sorted[j].t;
      if (sorted[j].ts !== sorted[i].ts) break;
      if (extractConditions(a).length > 0 || extractConditions(b).length > 0) {
        expectedConflicts.add(a.id);
        expectedConflicts.add(b.id);
      } else {
        conflicts.add(a.id);
        conflicts.add(b.id);
      }
    }
  }
  return { conflicts, expectedConflicts };
}

// ── Currency helpers ────────────────────────────────────────
export const VENUE_CURRENCY = { 'Irish Poker Open': 'EUR', 'Irish Poker Open 2027': 'EUR', 'Irish Open Marrakech 2026': 'EUR', 'WSOP Europe': 'EUR' };
/* venue → the ISO currency its feed rows DECLARE (tournaments.currency). The watcher keeps amounts
   in the room's own units, and with only the four curated venues above every other one fell to
   USD: Middelkerke's €550 Knockout showed "$550", Liechtenstein's Swiss-franc prices likewise.
   Learned as the list arrives (registerRowCurrencies), the same way registerRowTimezones learns
   zones, so every caller that knows only the venue string — buy-in labels, the bankroll and tax
   conversions — gets the right currency without passing the row. A declared currency outranks
   the curated table; rows that predate the column declare nothing.
   A series can MIX currencies — the APT Championship in Taipei prices its Natural8 Cup events in
   USD beside 232 TWD events — so the venue-level answer is its MAJORITY currency, and callers
   that hold the row pass its own currency (second argument), which wins. */
const ROW_CURRENCY = new Map();
export function registerRowCurrencies(rows) {
  if (!Array.isArray(rows)) return;
  const counts = new Map();
  for (const t of rows) {
    if (!t || !t.venue || !t.currency) continue;
    const c = counts.get(t.venue) || counts.set(t.venue, new Map()).get(t.venue);
    c.set(t.currency, (c.get(t.currency) || 0) + 1);
  }
  for (const [venue, c] of counts) ROW_CURRENCY.set(venue, [...c].sort((a, b) => b[1] - a[1])[0][0]);
}
export function nativeCurrency(venue, currency) {
  return currency || ROW_CURRENCY.get(venue) || VENUE_CURRENCY[venue] || 'USD';
}
export const CURRENCY_CONFIG = {
  USD: { symbol: '$', pos: 'pre', label: 'US Dollar' },
  EUR: { symbol: '\u20ac', pos: 'pre', label: 'Euro' },
  GBP: { symbol: '\u00a3', pos: 'pre', label: 'British Pound' },
  CAD: { symbol: 'C$', pos: 'pre', label: 'Canadian Dollar' },
  AUD: { symbol: 'A$', pos: 'pre', label: 'Australian Dollar' },
  JPY: { symbol: '\u00a5', pos: 'pre', label: 'Japanese Yen' },
  CHF: { symbol: 'CHF', pos: 'pre', label: 'Swiss Franc' },
  SEK: { symbol: 'kr', pos: 'suf', label: 'Swedish Krona' },
  DKK: { symbol: 'kr', pos: 'suf', label: 'Danish Krone' },
  NOK: { symbol: 'kr', pos: 'suf', label: 'Norwegian Krone' },
  CZK: { symbol: 'K\u010d', pos: 'suf', label: 'Czech Koruna' },
  PLN: { symbol: 'z\u0142', pos: 'suf', label: 'Polish Z\u0142oty' },
  HKD: { symbol: 'HK$', pos: 'pre', label: 'Hong Kong Dollar' },
  SGD: { symbol: 'S$', pos: 'pre', label: 'Singapore Dollar' },
  BRL: { symbol: 'R$', pos: 'pre', label: 'Brazilian Real' },
  MXN: { symbol: 'MX$', pos: 'pre', label: 'Mexican Peso' },
  INR: { symbol: '\u20b9', pos: 'pre', label: 'Indian Rupee' },
  CNY: { symbol: '\u00a5', pos: 'pre', label: 'Chinese Yuan' },
  // Currencies the feed declares for the Asian tour stops and Oceania (PokerStars Live APPT, the
  // Asian Poker Tour); without an entry here they would fall back to "$".
  PHP: { symbol: '\u20b1', pos: 'pre', label: 'Philippine Peso' },
  KRW: { symbol: '\u20a9', pos: 'pre', label: 'South Korean Won' },
  TWD: { symbol: 'NT$', pos: 'pre', label: 'New Taiwan Dollar' },
  MOP: { symbol: 'MOP$', pos: 'pre', label: 'Macanese Pataca' },
  NZD: { symbol: 'NZ$', pos: 'pre', label: 'New Zealand Dollar' },
  HUF: { symbol: 'Ft', pos: 'suf', label: 'Hungarian Forint' },
};
export function currencySymbol(venue, currency) { return (CURRENCY_CONFIG[nativeCurrency(venue, currency)] || CURRENCY_CONFIG.USD).symbol; }
// U+2212 MINUS SIGN, not the ASCII hyphen. Measured from the bundled faces:
// the hyphen advances 313 units in Baskerville where the plus advances 667 and
// digits 500; in Univers Condensed it is 333 against 500. So a losing row's
// leading glyph was a third of an em narrower than a winning row's, and every
// P&L column shifted horizontally depending on whether you won. U+2212 is
// exactly plus-width in all three faces, so the signs align by construction
// with no padding hack. The ASCII hyphen stays in aria-labels and filenames.
export const MINUS = '\u2212';

export function formatCurrencyAmount(val, currCode) {
  if (!val && val !== 0) return '\u2014';
  const cfg = CURRENCY_CONFIG[currCode] || CURRENCY_CONFIG.USD;
  const num = Math.round(Math.abs(val)).toLocaleString();
  const sign = val < 0 ? MINUS : '';
  return cfg.pos === 'suf' ? sign + num + ' ' + cfg.symbol : sign + cfg.symbol + num;
}

// `day` (YYYY-MM-DD, optional): the amount's own date. With rates that carry the history (utils/fx.js), the amount goes
// into USD at that day's rate and on to the display currency at today's, as the server books it (2026-12-04).
export function convertAmount(amount, fromCurr, toCurr, rates, day) {
  if (!amount || !rates || fromCurr === toCurr) return amount;
  const then = day && typeof rates.on === 'function' ? (rates.on(day) || rates) : rates;
  const inUSD = fromCurr === 'USD' ? amount : amount / (then[fromCurr] || 1);
  return toCurr === 'USD' ? inUSD : inUSD * (rates[toCurr] || 1);
}

// ── Venue to Series name ────────────────────────────────
export const VENUE_TO_SERIES = {
  'Aria Resort & Casino': 'Aria Poker Classic',
  'Golden Nugget': 'Golden Nugget Grand',
  'Horseshoe / Paris Las Vegas': 'WSOP',
  'Irish Poker Open': 'Irish Poker Open',
  'Irish Poker Open 2027': 'Irish Poker Open',
  'Irish Open Marrakech 2026': 'Irish Open Marrakech',
  'MGM Grand': 'MGM Grand Championship',
  'Orleans': 'Orleans Open',
  'Resorts World': 'Resorts World Summer Series',
  'South Point': 'South Point Summer Poker',
  'Texas Card House': 'WSOPC Austin',
  'Turning Stone Casino': 'WSOPC Turning Stone',
  'Borgata': 'Borgata Spring Poker Open',
  'Venetian': 'Venetian Poker Series',
  'Wynn Las Vegas': 'Wynn Summer Classic',
  'Foxwoods': 'Foxwoods Poker Classic',
  'Thunder Valley': 'Thunder Valley Poker Series',
  'Bellagio': 'Bellagio',
  'Lodge Poker Club': 'Lodge Championship Series',
  'bestbet Jacksonville': 'bestbet Jacksonville',
  "Bally's Lake Tahoe": 'WSOPC Lake Tahoe',
  "Harrah's Cherokee": 'WSOPC Cherokee',
  'WSOPC Cherokee': 'WSOPC Cherokee',
  'Choctaw Casino': 'WSOPC Choctaw',
  'Horseshoe Tunica': 'WSOPC Tunica',
  'Caesars Palace': 'Caesars Palace',
  'Seminole Hard Rock': 'Seminole Hard Rock',
  'WSOP Europe': 'WSOP Europe',
  'MGM National Harbor': 'MGM National Harbor'
};

// ── Format chips ──
export function formatChips(n) {
  if (n == null) return '';
  n = Number(n);
  if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (n >= 1000) return (n / 1000).toFixed(n % 1000 === 0 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return String(n);
}

// ── Estimate blind level ──
export function estimateBlindLevel(startTime, levelDurationMins) {
  const now = getNow();
  if (!startTime || isNaN(startTime) || now < startTime) return null;

  const elapsedMs = now - startTime;
  const levelMs = (levelDurationMins || 40) * 60 * 1000;
  const currentLevel = Math.floor(elapsedMs / levelMs) + 1;
  const elapsedInLevel = elapsedMs % levelMs;
  const remainingInLevel = Math.max(0, levelMs - elapsedInLevel);

  const blindStructure = [
    { sb: 100,   bb: 200,    ante: 200 },
    { sb: 200,   bb: 300,    ante: 300 },
    { sb: 200,   bb: 400,    ante: 400 },
    { sb: 300,   bb: 600,    ante: 600 },
    { sb: 400,   bb: 800,    ante: 800 },
    { sb: 500,   bb: 1000,   ante: 1000 },
    { sb: 600,   bb: 1200,   ante: 1200 },
    { sb: 800,   bb: 1600,   ante: 1600 },
    { sb: 1000,  bb: 2000,   ante: 2000 },
    { sb: 1200,  bb: 2400,   ante: 2400 },
    { sb: 1500,  bb: 3000,   ante: 3000 },
    { sb: 2000,  bb: 4000,   ante: 4000 },
    { sb: 2500,  bb: 5000,   ante: 5000 },
    { sb: 3000,  bb: 6000,   ante: 6000 },
    { sb: 4000,  bb: 8000,   ante: 8000 },
    { sb: 5000,  bb: 10000,  ante: 10000 },
    { sb: 6000,  bb: 12000,  ante: 12000 },
    { sb: 8000,  bb: 16000,  ante: 16000 },
    { sb: 10000, bb: 20000,  ante: 20000 },
    { sb: 15000, bb: 30000,  ante: 30000 },
    { sb: 20000, bb: 40000,  ante: 40000 },
    { sb: 25000, bb: 50000,  ante: 50000 },
    { sb: 30000, bb: 60000,  ante: 60000 },
    { sb: 40000, bb: 80000,  ante: 80000 },
    { sb: 50000, bb: 100000, ante: 100000 },
  ];

  const idx = Math.min(currentLevel - 1, blindStructure.length - 1);
  const blinds = blindStructure[idx];

  return {
    level: currentLevel,
    sb: blinds.sb,
    bb: blinds.bb,
    ante: blinds.ante,
    remainingMs: remainingInLevel,
    remainingMin: Math.floor(remainingInLevel / 60000),
    remainingSec: Math.floor((remainingInLevel % 60000) / 1000),
  };
}

// ── Parse shorthand like "275k" -> 275000, "1.2M" -> 1200000 ──
export function parseShorthand(str) {
  if (!str) return '';
  str = String(str).trim().replace(/,/g, '');
  const m = str.match(/^(\d+\.?\d*)\s*([kKmM]?)$/);
  if (!m) return str;
  let num = parseFloat(m[1]);
  const suffix = m[2].toLowerCase();
  if (suffix === 'k') num *= 1000;
  else if (suffix === 'm') num *= 1000000;
  return String(Math.round(num));
}

// ── Ordinal suffix ──
export function ordinalSuffix(n) {
  const s = ['th','st','nd','rd'], v = n % 100;
  return (s[(v-20)%10] || s[v] || s[0]);
}

// ── Format live update ──
export function formatLiveUpdate(u) {
  if (!u) return '';
  const parts = [];
  if (u.stack) {
    let s = formatChips(u.stack);
    if (u.sb || u.bb) {
      const blindParts = [u.sb ? formatChips(u.sb) : null, u.bb ? formatChips(u.bb) : null].filter(Boolean);
      if (u.bb_ante || u.bbAnte) blindParts.push(formatChips(u.bb_ante || u.bbAnte));
      if (blindParts.length) s += ' @ ' + blindParts.join('/');
    }
    const bbVal = Number(u.bb || 0);
    if (bbVal > 0) {
      const bbCount = (Number(u.stack) / bbVal).toFixed(1).replace(/\.0$/, '');
      s += ' (' + bbCount + 'bb)';
    }
    parts.push(s);
  }
  const bub = u.bubble;
  if (bub && !(u.is_itm || u.isItm)) parts.push(bub + ' from money');
  if (u.is_itm || u.isItm) {
    const locked = u.locked_amount || u.lockedAmount;
    parts.push('ITM' + (locked ? ' ($' + Number(locked).toLocaleString() + ' locked)' : ''));
  }
  const ft = u.is_final_table || u.isFinalTable;
  if (ft) {
    let ftStr = 'FT';
    const pl = u.places_left || u.placesLeft;
    if (pl) ftStr += ' (' + pl + ' left)';
    const fp = u.first_place_prize || u.firstPlacePrize;
    if (fp) ftStr += ' 1st: $' + Number(fp).toLocaleString();
    parts.push(ftStr);
  }
  const deal = u.is_deal || u.isDeal;
  if (deal) {
    let dStr = 'Deal';
    const dp = u.deal_place || u.dealPlace;
    if (dp) dStr += ' ' + dp + ordinalSuffix(dp);
    const dpay = u.deal_payout || u.dealPayout;
    if (dpay) dStr += ' $' + Number(dpay).toLocaleString();
    parts.push(dStr);
  }
  if (u.is_busted || u.isBusted) parts.push('Busted');
  const entries = u.total_entries || u.totalEntries;
  if (entries) parts.push(Number(entries).toLocaleString() + ' entries');
  const bagged = u.is_bagged || u.isBagged;
  const day = u.bag_day || u.bagDay;
  if (bagged) parts.push('Bagged' + (day ? ' Day ' + day : ''));
  return parts.join(' · ');
}

// ── Theme constants ──
// Defined in theme.js (pure, so node can test it, and shared with the backer page); re-exported here.
export { THEME_ORDER, isDarkTheme, THEME_ICON, THEME_LABEL, THEME_META } from './theme.js';

// Display-font options. SERIF_FONTS is every value that still resolves to real
// CSS (helvetica keeps its [data-serif] rules but is not in the toggle cycle);
// SERIF_ORDER is what the Settings button actually cycles through.
// helvetica is gone: it was in the accepted-values set but never in the
// toggle cycle, so its two CSS blocks could only ever fire for someone
// carrying a stale localStorage value. Helvetica Neue is a system fallback
// inside --font-sans anyway, so nothing is lost.
// gothic: Century Gothic, for the Parx players (owner, 2026-11-16): the face installed with Office where there is one,
// else FG Gothic, a free lookalike the app ships (styles.css [data-serif="gothic"]).
export const SERIF_FONTS = ['baskerville', 'univers', 'gothic'];
export const SERIF_ORDER = ['baskerville', 'univers', 'gothic'];
export const SERIF_LABEL = { baskerville: 'Baskerville', univers: 'Univers', gothic: 'Century Gothic' };
export const SERIF_STACK = {
  baskerville: "'Libre Baskerville', Georgia, serif",
  univers: "'Univers', sans-serif",
  gothic: "'FG Century Gothic', 'Century Gothic', Futura, 'Trebuchet MS', sans-serif",

};
