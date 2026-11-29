'use strict';
/* One game, said once, as its short name (owner, 2026-11-29: "Need to work harder on normalizing event names more
   consistently, this is redundant and we should have figured this out a long time ago", of the Orleans' "O8 Omaha 8 or
   Better Championship").

   The MTT watcher's normalizer puts the game's short name in front of a name, but took out only "No Limit Hold'em" and
   "Pot Limit Omaha" when it did, so every other game was said twice ("O8 Omaha 8 or Better", "7-Card Stud Stud 8",
   "PLO Omaha"); and most of its sources (Bravo, CardPlayer, PokerNews, PokerStars Live, RunGood, Triton, the venue
   series) and the online watcher never pass through it ("No Limit Hold'em Bounty", "PL Omaha High", "NLHE Main Event").
   Of the 3,886 names in the MTT feed on 29 Nov, 356 named a game in words.

   So every feed row passes through here where it enters this app (ingestFeed, both feeds, and production's feed-sync
   receiver). What it does, and nothing else (the words around the game stay where the source put them):
     - each spelled-out game becomes its short name (NLH, PLO, PLO8, O8, Stud8, 7-Card Stud, Big O, 2-7 Triple Draw,
       NL 2-7 Single Draw, HORSE); "No Limit" alone on a hold'em event is NLH;
     - a game said twice in a row is said once ("O8 O8", "PLO PLO", "PLO Omaha", "7-Card Stud Stud8" is "Stud8"), and a
       later repeat is dropped, except inside a list of games (brackets, or joined by / , & +), which keeps every game;
     - a single game in front of a mix that lists its games or counts them ("O8 SORBET (Stud, Omaha 8, Razz, …)", "2-7
       Triple Draw 5-Game Draw Mix") goes, since the mix is not that game;
     - a game alone before a day or flight takes no dash ("NLH - Day 2" is "NLH Day 2"), as the watcher writes it.
   Hold'em games of their own (Super, Swap, Showtime Hold'em) and "Limit Hold'em" keep their names. Idempotent: a name
   that has been through it comes out the same. Pure: test/game-names.test.js. */

const AP = "['’`]?";
const SEP = '[\\s-]*';
const HOLDEM = `hold\\s*${AP}\\s*em`;
// "8" as hi-lo, never a table size, an 8-game or a number ("PLO 8-Max", "8-Game", "Omaha 800", "8,000").
const EIGHT = '8(?!\\d|[,.]\\d|\\s*-?\\s*(?:max|handed|game)\\b)';
const HILO = `(?:hi${SEP}(?:\\/\\s*)?low?(?:\\s*\\/?\\s*${EIGHT}(?:\\s*or\\s*better)?)?|\\/?\\s*${EIGHT}(?:\\s*or\\s*better)?|eight\\s+or\\s+better)`;
const NOTNO = '(?<!\\b(?:no|pot)[\\s-]*)';

// Spelled-out games, most specific first: [pattern, short name, only on an event of this game].
const PHRASES = [
  // Omaha and Stud, both hi-lo ("Omaha & Stud 8 or Better", "Omaha/Stud 8 or Better").
  [`${'(?<!\\b(?:no|pot)[\\s-]*)'}\\b(?:limit\\s+)?omaha\\s*&\\s*stud\\s*${'(?:hi[\\s-]*(?:\\/\\s*)?low?|\\/?\\s*8(?:\\s*or\\s*better)?|eight\\s+or\\s+better)'}`, 'O8 & Stud8'],
  [`${'(?<!\\b(?:no|pot)[\\s-]*)'}\\b(?:limit\\s+)?omaha\\s*\\/\\s*stud\\s*${'(?:hi[\\s-]*(?:\\/\\s*)?low?|\\/?\\s*8(?:\\s*or\\s*better)?|eight\\s+or\\s+better)'}`, 'O8/Stud8'],
  [`\\b(?:pot${SEP}limit|PL)\\s*[-–]?\\s*omaha\\s*(?:[-–]\\s*)?${HILO}`, 'PLO8'],
  [`\\bPLO\\s*${HILO}`, 'PLO8'],
  [`${NOTNO}\\b(?:(?:fixed\\s+)?limit\\s+)?omaha\\s*${HILO}`, 'O8'],
  [`\\b(?:(?:seven|7)${SEP}card\\s+)?stud\\s*${HILO}`, 'Stud8'],
  [`\\b(?:seven|7)${SEP}card\\s+stud\\b`, '7-Card Stud'],
  [`\\b(?:no${SEP}limit|NL)\\s*[-–]?\\s*(?:texas\\s+)?${HOLDEM}\\b`, 'NLH'],
  ['\\bNLHE\\b', 'NLH'],
  // PL Omaha High is PLO; the High of "High Roller" stays.
  [`\\b(?:pot${SEP}limit|PL)\\s*[-–]?\\s*omaha(?:\\s+(?:high|hi)\\b(?!${SEP}lo|\\s+roller))?\\b`, 'PLO'],
  [`\\b4${SEP}card\\s+omaha\\b`, 'PLO', 'PLO'],
  [`\\b(?:pot${SEP}limit|PL)\\s+big\\s*o\\b`, 'Big O'],
  [`\\b(?:deuce${SEP}to${SEP}seven|2${SEP}(?:to${SEP})?7)\\s+(?:lowball\\s+)?triple${SEP}draw(?:\\s+lowball)?\\b`, '2-7 Triple Draw'],
  [`\\b(?:no${SEP}limit|NL)\\s+(?:deuce${SEP}to${SEP}seven|2${SEP}(?:to${SEP})?7)\\s+(?:single${SEP}draw(?:\\s+lowball)?|lowball(?:\\s+single${SEP}draw)?)\\b`, 'NL 2-7 Single Draw'],
  // H.O.R.S.E. (not the one inside T.H.O.R.S.E.), and a title-cased Horse.
  ['(?<![A-Za-z]\\.)\\bH\\.\\s*O\\.\\s*R\\.\\s*S\\.\\s*E\\.?', 'HORSE'],
  ['\\bHorse\\b', 'HORSE'],
  // "No Limit" alone on a hold'em event ("Nightly No Limit Freezeout", "Texas No Limit Main Event").
  [`\\btexas\\s+no${SEP}limit\\b`, 'NLH', 'NLH'],
  [`\\bno${SEP}limit\\b(?!\\s*[-–]?\\s*(?:omaha|2|deuce|big|single|triple|${HOLDEM}|pot))`, 'NLH', 'NLH'],
];
const PHRASE_RES = PHRASES.map(([re, to, only]) => ({ re: new RegExp(re, 'gi'), to, only: only || null }));

// The short names, longest first so "PLO8" is read before "PLO".
const TOKENS = ['NL 2-7 Single Draw', '2-7 Triple Draw', '7-Card Stud', '8-Game Mix', 'Big O', 'HORSE', 'Stud8',
  'PLO8', 'PLO', 'O8', 'NLH', 'Razz', 'Badugi'];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const B = '(?<![A-Za-z0-9])';
const E = '(?![A-Za-z0-9])';
const startsWithToken = (n) => TOKENS.find((t) => n.slice(0, t.length) === t && !/[A-Za-z0-9]/.test(n.charAt(t.length)));
const GAME_WORD = /(?<![A-Za-z0-9])(?:stud8?|omaha|razz|badugi|2-7|a-5|hold\s*['’]?\s*em|nlh|plo8?|o8|draw|horse|pineapple)(?![A-Za-z0-9])/gi;

function tidy(n) {
  let s = n;
  s = s.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\(\s*[,/]\s*/g, '(').replace(/\s*,(?:\s*,)+/g, ',');
  s = s.replace(/\s*[,/]\s*\)/g, ')').replace(/\(\s*\)/g, '');
  // A doubled closing bracket with nothing to close ("… 2-7 TD))").
  const opens = (s.match(/\(/g) || []).length;
  let closes = (s.match(/\)/g) || []).length;
  while (closes > opens && /\)\s*$/.test(s)) { s = s.replace(/\)\s*$/, ''); closes -= 1; }
  // "O8 /Stud8" is "O8/Stud8"; "PLO- Cry Me A River" is "PLO - Cry Me A River".
  s = s.replace(/([A-Za-z0-9])\s+\/(?=[A-Za-z0-9])/g, '$1/').replace(/([A-Za-z0-9])-\s+(?=\S)/g, '$1 - ');
  s = s.replace(/\s*-\s*-\s*/g, ' - ').replace(/\s{2,}/g, ' ').trim();
  s = s.replace(/^[\s\-–:,|]+/, '').replace(/[\s\-–:,|]+$/, '').trim();
  return s;
}

// Inside a list of games: in brackets, or joined to its neighbour by / , & or +.
function inList(n, at, len) {
  const before = n.slice(0, at);
  if ((before.match(/\(/g) || []).length > (before.match(/\)/g) || []).length) return true;
  return /[/,&+]\s*$/.test(before) || /^\s*[/,&+]/.test(n.slice(at + len));
}

function canonicalEventName(name, variant) {
  if (!name || typeof name !== 'string') return name;
  let n = name.replace(/\s+/g, ' ').trim();
  const v = variant ? String(variant).trim() : '';

  // 1. Every spelled-out game as its short name.
  for (const { re, to, only } of PHRASE_RES) {
    if (only && only !== v) continue;
    n = n.replace(re, to);
  }
  // What a hi-lo short name already says: "PLO8 (8 or better)", "O8 (Hi-Lo)".
  n = n.replace(/\b(PLO8|O8|Stud8)\s*\(\s*(?:8\s*or\s*better|hi[\s/-]*lo|eight\s+or\s+better)\s*\)/gi, '$1');

  // 2. A game said twice in a row is said once; a bare "Omaha" beside an Omaha short name, a "Hold'em" right after NLH.
  for (const t of TOKENS) n = n.replace(new RegExp(`${B}(${esc(t)})(?:\\s*[-–]\\s*|\\s+)${esc(t)}${E}`, 'g'), '$1');
  n = n.replace(/\b(PLO8|PLO|O8)\s+Omaha\b(?!\s*\d)/g, '$1').replace(/\bOmaha\s+(PLO8|PLO|O8)\b/g, '$1');
  n = n.replace(new RegExp(`\\bNLH\\s+${HOLDEM}\\b`, 'gi'), 'NLH');
  // The more specific of a family side by side: "7-Card Stud Stud8", "PLO PLO8".
  n = n.replace(/\b7-Card Stud\s*[-–]?\s*Stud8\b/g, 'Stud8').replace(/\bPLO\s+PLO8\b/g, 'PLO8').replace(/\bPLO8\s+PLO\b/g, 'PLO8');
  // A later repeat outside any list goes.
  for (const t of TOKENS) {
    const re = new RegExp(`${B}${esc(t)}${E}`, 'g');
    let first = -1;
    const cut = [];
    let m;
    while ((m = re.exec(n))) {
      if (first < 0) { first = m.index; continue; }
      if (!inList(n, m.index, t.length)) cut.push(m.index);
    }
    for (const at of cut.reverse()) n = n.slice(0, at) + n.slice(at + t.length);
  }
  n = tidy(n);

  // 3. A single game in front of a mix that lists its games or counts them is not the mix's game.
  const lead = startsWithToken(n);
  if (lead && !['HORSE', '8-Game Mix'].includes(lead)) {
    const rest = n.slice(lead.length);
    const list = (rest.match(/\(([^)]*)\)/) || [])[1] || '';
    const games = (list.match(GAME_WORD) || []).length;
    // "PLO Mix PKO" is a mix of Omahas and keeps its PLO; "PLO Mix PLO/NLH" names its games and does not need it.
    const pair = new RegExp(`${B}(?:${TOKENS.map(esc).join('|')})\\s*\\/\\s*(?:${TOKENS.map(esc).join('|')})${E}`).test(rest);
    const mix = /^\s+mix(?:ed)?\b/i.test(rest);
    if (/^\s+[A-Za-z0-9]/.test(rest) && (mix ? pair : (games >= 2 || /\b\d+\s*-?\s*games?\b/i.test(rest)))) n = tidy(rest);
  }

  // 4. A game alone before a day or flight takes no dash.
  const only = startsWithToken(n);
  if (only) {
    const m = n.slice(only.length).match(/^\s+[-–]\s+((?:Flight|Day|Final)\b.*)$/);
    if (m) n = `${only} ${m[1]}`;
  }
  return tidy(n);
}

module.exports = { canonicalEventName };
