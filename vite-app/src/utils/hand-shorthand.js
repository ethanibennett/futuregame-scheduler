// ── Hand Shorthand Encoder/Decoder ─────────────────────────
// Compact URL-safe text format for sharing poker hands via URL
// Converted from public/js/hand-shorthand.js

import { HAND_CONFIG, HAND_CONFIG_DEFAULT, LEGACY_GAME_NAMES, canonicalGameType } from './utils.js';

export const GAME_CODES = {
  'NLH':'N', 'LHE':'L', 'PLO':'P', 'PLO8':'P8', 'O8':'O8', 'Big O':'BO',
  'LO Hi':'LH', 'PLH':'PH', 'Razz':'R', 'Stud Hi':'SH', 'Stud 8':'S8',
  'Stud Hi-Lo':'SL', '2-7 Razz':'2R', '2-7 TD':'TD', 'NL 2-7 SD':'SD',
  'PL 2-7 TD':'PT', 'L 2-7 TD':'LT', 'A-5 TD':'A5', 'Badugi':'BG',
  'Badeucy':'BC', 'Badacy':'BA', 'PL 5CD Hi':'PD', 'OFC':'OF',
  'NLO':'NQ', 'NL Big O':'NB', 'L Big O':'LB', 'NL 5CD Hi':'ND', 'NL A-5 SD':'AS',
  /* 'BE' is the code every link to a six-card PLO hi-lo hand has carried since it was called "Big
     Easy" (renamed PLO6 8/b, 2026-10-14). A code is a wire id, not a name anyone reads, and keeping
     it means a link made now still opens in an app build from before the rename. decodeHand maps it
     to 'PLO6 8/b' like any other code, and also reads a header that spells the old name out. */
  'PLO5':'P5', 'PLO6':'P6', 'PLO6 8/b':'BE', 'NLO8':'NO', 'Short Deck':'SK', 'Ultimate Big O':'UB',
  'Crazy Pineapple':'CP', 'Very Crazy Pineapple':'VP', 'Hideaway':'HW',
  'NL Stud Hi':'NS', 'PL Stud Hi':'PS', 'NL Stud 8':'N8', 'PL Stud 8':'G8',
  'NL Razz':'NZ', 'PL Razz':'PZ',
  'NL Pineapple':'NA', 'PL Pineapple':'PA', 'L Pineapple':'LA', 'Courchevel':'CV', 'Stud Regular':'SR',
  'Razzdugi':'RD', 'Razzdeucy':'RC', 'Action Razz':'AZ', 'Archie 99':'A9', 'Archie 66':'A6', 'Ari':'AR',
  'Dramaha Hi':'DH', 'Dramaha 2-7':'DL', 'Dramaha 49':'DP', 'Dramaha 0':'DZ', 'Dramadugi':'DD', 'Omajack':'OJ',
  'L Dramaha Hi':'LD', 'L Dramaha 2-7':'L7', 'L Dramaha 49':'L9', 'L Dramaha 0':'L0', 'L Dramadugi':'LG',
  // The double draws (2026-11-27). 'DD' and 'DH' were taken (Dramadugi, Dramaha Hi).
  'PL 2-7 DD':'2D', 'PL DD Hi':'HD', 'L 5CD Hi':'L5', 'PL Badugi':'PB'
};

export const GAME_CODES_REV = {};
Object.keys(GAME_CODES).forEach(function(k) { GAME_CODES_REV[GAME_CODES[k]] = k; });
/* Short Deck where trips beat a straight (the room's rule, asked when the game is chosen) travels as
   its own code, so a link replays the hand the way that room ranked it. 'SK' stays the default rule,
   so every link made before carries on meaning what it meant. */
const SHORT_DECK_TRIPS_CODE = 'SKT';
GAME_CODES_REV[SHORT_DECK_TRIPS_CODE] = 'Short Deck';

const ACTION_CHARS = { 'fold':'f', 'check':'x', 'call':'c', 'bet':'b', 'raise':'r', 'all-in':'a', 'bring-in':'i' };
const ACTION_CHARS_REV = {};
Object.keys(ACTION_CHARS).forEach(function(k) { ACTION_CHARS_REV[ACTION_CHARS[k]] = k; });

const SHORTHAND_STREET_DEFS = {
  community: { streets: ['Preflop', 'Flop', 'Turn', 'River'], boardCards: [0, 3, 1, 1] },
  draw_triple: { streets: ['Pre-Draw', 'First Draw', 'Second Draw', 'Third Draw'], boardCards: [0, 0, 0, 0] },
  draw_single: { streets: ['Pre-Draw', 'Draw'], boardCards: [0, 0] },
  draw_double: { streets: ['Pre-Draw', 'First Draw', 'Second Draw'], boardCards: [0, 0, 0] },
  stud: { streets: ['3rd Street', '4th Street', '5th Street', '6th Street', '7th Street'], boardCards: [0, 0, 0, 0, 0] },
  ofc: { streets: ['Initial (5)', 'Card 6', 'Card 7', 'Card 8', 'Card 9', 'Card 10', 'Card 11', 'Card 12', 'Card 13'], boardCards: [0, 0, 0, 0, 0, 0, 0, 0, 0] }
};

function _shGetGameCategory(gameType) {
  var cfg = HAND_CONFIG[gameType] || HAND_CONFIG_DEFAULT;
  if (!cfg) return 'community';
  if (gameType === 'OFC') return 'ofc';
  if (cfg.isStud) return 'stud';
  if (cfg.hasBoard) return 'community';
  if (['2-7 TD', 'PL 2-7 TD', 'L 2-7 TD', 'A-5 TD', 'Badeucy', 'Badacy', 'Badugi', 'Archie 99', 'Archie 66', 'Ari'].indexOf(gameType) >= 0) return 'draw_triple';
  if (['NL 2-7 SD', 'PL 5CD Hi', 'NL 5CD Hi', 'NL A-5 SD'].indexOf(gameType) >= 0) return 'draw_single';
  if (['PL 2-7 DD', 'PL DD Hi'].indexOf(gameType) >= 0) return 'draw_double';
  if (gameType === 'L 5CD Hi') return 'draw_single';
  if (gameType === 'PL Badugi') return 'draw_triple';
  if (!cfg.hasBoard && !cfg.isStud) {
    return 'community';
  }
  return 'community';
}

function _shGetStreetDef(gameType) {
  return SHORTHAND_STREET_DEFS[_shGetGameCategory(gameType)] || SHORTHAND_STREET_DEFS.community;
}

function _shGetPositionLabels(numPlayers) {
  if (numPlayers <= 2) return ['BTN/SB', 'BB'];
  if (numPlayers === 3) return ['BTN', 'SB', 'BB'];
  var middle = ['UTG', 'UTG+1', 'MP1', 'MP2', 'LJ', 'HJ', 'CO'];
  var need = numPlayers - 3;
  var picked = middle.slice(Math.max(0, middle.length - need));
  return picked.concat(['BTN', 'SB', 'BB']);
}

/* Amounts. '.' separates the link's parts, so a cash amount's decimal point travels as '_' ($0.04 is
   0_04, $43.75 is 43_75): written plainly, it cut a cash link into the wrong parts, and the hand opened
   at the 50,000 default with no blinds and its cards and bets in the wrong places; and amounts were read
   back with parseInt, which dropped every cent (2026-11-10: 871 of 871 cash hands with cents in the
   oracle corpus). A link never had a '_' before, so every older link reads as it always did. */
function amountOut(v) { return String(Number(v) || 0).replace('.', '_'); }
function amountIn(s) { var v = Number(String(s == null ? '' : s).replace('_', '.')); return Number.isFinite(v) ? v : 0; }

// ── Encode ──────────────────────────────────────────────────

export function encodeHand(hand) {
  if (!hand || !hand.gameType) return '';
  var parts = [];

  var gameCode = GAME_CODES[canonicalGameType(hand.gameType)] || hand.gameType;
  if (gameCode === 'SK' && hand.tripsBeatStraight === true) gameCode = SHORT_DECK_TRIPS_CODE;
  var n = hand.players.length;
  var numChar = n === 10 ? 'T' : String(n);
  var heroChar = hand.heroIdx != null ? hand.heroIdx.toString(16).toUpperCase() : '0';
  parts.push(gameCode + numChar + heroChar);

  var blinds = hand.blinds || { sb: 0, bb: 0, ante: 0 };
  var blindStr = amountOut(blinds.sb) + '-' + amountOut(blinds.bb);
  /* A limit game's big bet and a stud game's bring-in follow the ante (0 when there is none), so a
     link replays the stakes it was played at rather than the defaults (twice the small bet, a quarter
     of it). An older decoder reads the first three numbers and ignores the rest. */
  var bigBet = Number(blinds.bigBet) || 0, bringIn = Number(blinds.bringIn) || 0;
  if (blinds.ante || bigBet || bringIn) blindStr += '-' + amountOut(blinds.ante);
  if (bigBet || bringIn) blindStr += '-' + amountOut(bigBet) + (bringIn ? '-' + amountOut(bringIn) : '');
  /* Straddles ride in the blind field after a '!'. They belong in the link
     rather than only in the saved hand, because a straddle changes the pot
     and the preflop order — a shared hand without them replays as a
     different hand, not as the same hand missing a detail.
     '!' is used nowhere else in this format and is a legal sub-delimiter in a
     URI fragment, so it needs no escaping. One letter per type, and a seat
     number only where the type does not name its own seat. */
  var strTypes = ['utg', 'button', 'rock', 'mississippi'];
  if (blinds.straddle) {
    var strCodes = [];
    for (var sti = 0; sti < strTypes.length; sti++) {
      var stt = strTypes[sti];
      if (!blinds['straddle_' + stt]) continue;
      var code = stt.charAt(0);
      if (stt === 'rock' || stt === 'mississippi') {
        var seat = ((blinds.straddleSeats || {})[stt]);
        code += (seat == null ? 0 : seat);
      }
      strCodes.push(code);
    }
    /* A straddle that is not twice the big blind ("2/2/5": a $5 straddle over a $2 big blind) adds '@' and its size.
       An older decoder reads the letters and skips the rest, and posts twice the big blind. */
    var sa = Number(blinds.straddleAmount);
    if (strCodes.length && sa > 0 && sa !== (Number(blinds.bb) || 0) * 2) strCodes.push('@' + amountOut(sa));
    if (strCodes.length) blindStr += '!' + strCodes.join('');
  }
  var stacks = hand.players.map(function(p) { return p.startingStack || 50000; });
  var allSame = stacks.every(function(s) { return s === stacks[0]; });
  if (allSame && stacks[0] !== 50000) {
    blindStr += '~' + amountOut(stacks[0]);
  } else if (!allSame) {
    blindStr += '~' + stacks.map(amountOut).join(',');
  }
  /* Several boards (owner, 2026-10-20) ride at the end of the blind field after a '*': D for a double
     board, R2 or R3 for a hand run twice or three times. Each street's extra boards are its 'y' (board
     2) and 'z' (board 3) tokens; neither letter starts a card ('x' is a face-down card). */
  var flags = hand.doubleBoard ? 'D' : Number(hand.runs) > 1 ? 'R' + Number(hand.runs) : '';
  /* A post to come in at once (players[i].post, a play-money table's new seat: a live big blind from its own seat)
     rides in the same suffix as 'P' + the seat + '@' + the amount, after any board flag. A hand with none (every
     hand but a table's) is written as before; an older decoder drops the post. */
  if (_shGetGameCategory(hand.gameType) !== 'stud') {
    (hand.players || []).forEach(function(p, i) { if (p && Number(p.post) > 0) flags += 'P' + i + '@' + amountOut(p.post); });
  }
  /* A hand at a structure its game type does not bet (owner, 2026-12-04: any structure for any game; hand.betting) adds
     'B' and n, p or l. An older decoder drops it and replays the hand at the game's usual structure. */
  if (hand.betting && { nl: 1, pl: 1, fl: 1 }[hand.betting]) flags += 'B' + { nl: 'n', pl: 'p', fl: 'l' }[hand.betting];
  /* Super Stud (owner, 2026-11-28; utils/super-stud.js) adds 'S', and the hero's two thrown cards ride on 3rd street as a
     'q' token after the opponents'. An older decoder drops both and replays the hand as its game dealt three on 3rd. */
  if (hand.superStud && _shGetGameCategory(hand.gameType) === 'stud') flags += 'S';
  // A play-money table's hand (hand.table) adds 'T': the felt settles a hand mucked at its showdown by the TDA there.
  if (hand.table) flags += 'T';
  if (flags) blindStr += '*' + flags;
  parts.push(blindStr);

  var streets = hand.streets || [];
  var cardParts = [];
  for (var si = 0; si < streets.length; si++) {
    var st = streets[si];
    var cards = st.cards || {};
    var streetCards = [];
    if (si === 0 || _shGetGameCategory(hand.gameType) === 'stud') {
      streetCards.push(cards.hero || '-');
    }
    var opps = cards.opponents || [];
    if (si === 0 || _shGetGameCategory(hand.gameType) === 'stud') {
      for (var oi = 0; oi < opps.length; oi++) {
        streetCards.push(opps[oi] || '-');
      }
    }
    if (cards.board) {
      streetCards.push('b' + cards.board);
    }
    if (si === 0 && hand.superStud && cards.heroThrown) streetCards.push('q' + cards.heroThrown);
    if (cards.board2) streetCards.push('y' + cards.board2);
    if (cards.board3) streetCards.push('z' + cards.board3);
    cardParts.push(streetCards.join(','));
  }
  parts.push(cardParts.join('/'));

  var actionParts = [];
  var hasDraws = false;
  for (var ai = 0; ai < streets.length; ai++) {
    var acts = streets[ai].actions || [];
    var streetActions = [];
    for (var aj = 0; aj < acts.length; aj++) {
      var act = acts[aj];
      var actionChar = ACTION_CHARS[act.action] || act.action;
      var actionStr = act.player + actionChar;
      if (act.action !== 'fold' && act.action !== 'check' && act.amount) {
        actionStr += amountOut(act.amount);
      }
      streetActions.push(actionStr);
    }
    actionParts.push(streetActions.join(','));
    if (streets[ai].draws && streets[ai].draws.length > 0) hasDraws = true;
  }
  var actionSection = actionParts.join('/');

  /* Draws: one section per street that has any, 'D' + that street's index + '=' + entries
     'player:count:discarded:new' (the card fields may be empty). The old 'd' sections carried
     only the counts and no street index, so a shared draw hand lost every card thrown and drawn
     (a player who drew one three times ended on two cards) and every draw landed a street late
     (discards lit up after the last draw). Both fixed; old 'd' links still decode, see below. */
  if (hasDraws) {
    var drawParts = [];
    for (var di = 0; di < streets.length; di++) {
      var draws = streets[di].draws || [];
      if (draws.length > 0) {
        var drawEntries = draws.map(function(d) {
          var cardsOnly = function(str) { return String(str || '').replace(/[^0-9A-Za-z]/g, ''); };
          return d.player + ':' + (d.discarded || 0) + ':' + cardsOnly(d.discardedCards) + ':' + cardsOnly(d.newCards);
        });
        drawParts.push('D' + di + '=' + drawEntries.join(','));
      }
    }
    if (drawParts.length > 0) {
      actionSection += '/' + drawParts.join('/');
    }
  }
  parts.push(actionSection);

  var result = hand.result;
  var resultStr = '';
  if (result && result.winners && result.winners.length > 0) {
    var isSplit = result.winners.some(function(w) { return w.split; });
    if (isSplit) {
      resultStr = 'w' + result.winners.map(function(w) { return w.playerIdx; }).join(',') + 's';
    } else {
      resultStr = 'w' + result.winners[0].playerIdx;
    }
  }
  parts.push(resultStr);

  /* Felt appearance rides along as an optional trailing part so a shared hand
     shows the SHARER's felt, not the viewer's own default. It is appended only
     when set (copyShareLink injects the live felt at share time), so a saved
     hand's shorthand is unchanged and older decoders — which read only the
     first five parts — ignore it. '#'-less hex because '#' is the fragment
     delimiter in a #h/ link; a trailing 'b' marks bright felt. */
  if (hand.feltColor) {
    var feltPart = 'f' + String(hand.feltColor).replace(/^#/, '');
    if (hand.feltBright) feltPart += 'b';
    parts.push(feltPart);
  }

  /* The rest of the sharer's table: theme, rail light strip, splay and its amount,
     flat-row overlap, the four-colour deck, stack units, hidden names, and the
     overlay and animation switches — so a link reproduces the table the sharer was
     looking at, not the viewer's. One part: 'v1' + theme code + '-' + the switches
     as a base-36 bitmask + '-' + splay amount + '-' + overlap. Fragment-safe, and
     an older decoder ignores it like the felt part. */
  if (hand.visuals) {
    var vp = encodeVisuals(hand.visuals);
    if (vp) parts.push(vp);
  }

  /* A cash hand carries its money: '$' + currency code, so the link shows the
     dollar (or euro) on the felt rather than reading as tournament chips. Only
     for cash — a tournament adds nothing, and an older decoder ignores it. Read
     back by prefix, not position, so it and the felt part can arrive in any
     order without one being mistaken for the other. */
  if (hand.gameMode === 'cash') {
    parts.push('$' + (hand.currency || 'USD'));
  }

  /* The names entered for the hand, and its title (owner, 2026-11-22: "If we enter names into the hand, shared links
     should remember them. Same for if we edit the title of a hand"): 'n' + the names as UTF-8 JSON in base64url, only
     when one of them differs from the decoder's own (Hero, Opp 1, ...), and 't' + the title the same way. base64url is
     fragment-safe and holds no '.'. Read by marker; an older decoder ignores both. */
  var hIdx = hand.heroIdx != null ? hand.heroIdx : 0;
  var names = hand.players.map(function(p) { return String((p && p.name) || '').trim().slice(0, 40); });
  if (names.some(function(nm, i) { return nm && nm !== defaultPlayerName(i, hIdx); })) parts.push('n' + b64urlOut(JSON.stringify(names)));
  var titleOut = String(hand.title || '').trim().slice(0, 120);
  if (titleOut) parts.push('t' + b64urlOut(titleOut));
  /* The room the hand was played in (its event's, Tags and event > Played in), so the link's felt prints the room's
     logo as the sharer's does (owner, 2026-12-02; utils/venue-logo.js): 'r' + the room's name the same way. */
  var roomOut = hand.event && typeof hand.event === 'object' ? String(hand.event.property || hand.event.room || '').trim().slice(0, 80) : '';
  if (roomOut) parts.push('r' + b64urlOut(roomOut));
  // And its series ('s', the event's venue), whose own mark a special event prints (WSOP, the WPT World Championship).
  var seriesOut = hand.event && typeof hand.event === 'object' ? String(hand.event.venue || '').trim().slice(0, 100) : '';
  if (seriesOut && seriesOut !== 'Personal') parts.push('s' + b64urlOut(seriesOut));

  return parts.join('.');
}

function defaultPlayerName(pi, heroIdx) {
  if (pi === heroIdx) return 'Hero';
  return 'Opp ' + ((pi < heroIdx ? pi : pi - 1) + 1);
}
function b64urlOut(s) {
  var bytes = new TextEncoder().encode(s), bin = '';
  for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlIn(s) {
  var b64 = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  var bin = atob(b64), bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

// ── Decode ──────────────────────────────────────────────────

export function decodeHand(str) {
  if (!str) return null;
  var parts = str.split('.');
  if (parts.length < 5) return null;

  var headerStr = parts[0];
  var blindsStr = parts[1];
  var cardsStr = parts[2];
  var actionsStr = parts[3];
  var resultStr = parts[4] || '';

  /* The header is written as gameCode + numPlayers + heroIdx with no
     separator, and several game codes are another code plus a digit — P8 is
     PLO8, P5 is PLO5, P6 is PLO6, N8 is NL Stud 8, PT is PL 2-7 TD, LT is
     L 2-7 TD. Taking the longest matching code therefore ate the PLAYER COUNT
     of the shorter game: 8-handed PLO ("P84") decoded as PLO8 with 4 players
     and hero 0, and so did 8-handed hold'em ("N84") as NL Stud 8. Six
     game/size combinations were wrong, two of them the most common games
     there are, on the one path by which anybody who is not an admin ever
     sees a hand.

     The header's LENGTH settles it: whatever the code, exactly two
     characters follow it. A real PLO8 hand with four players is "P840". */
  var gameType = null;
  var codeLen = 0;
  var sortedCodes = Object.keys(GAME_CODES_REV).sort(function(a, b) { return b.length - a.length; });
  var candidates = [];
  for (var ci = 0; ci < sortedCodes.length; ci++) {
    if (headerStr.indexOf(sortedCodes[ci]) === 0) candidates.push(sortedCodes[ci]);
  }
  var chosen = null;
  for (var cj = 0; cj < candidates.length; cj++) {
    if (headerStr.length === candidates[cj].length + 2) { chosen = candidates[cj]; break; }
  }
  /* A header that spells a game's retired name out ("Big Easy60", from the encoder's fall-back to
     the full name for a game with no code) opens as the game it became. */
  if (!chosen) {
    var legacyNames = Object.keys(LEGACY_GAME_NAMES);
    for (var li = 0; li < legacyNames.length; li++) {
      if (headerStr.indexOf(legacyNames[li]) === 0 && headerStr.length === legacyNames[li].length + 2) {
        gameType = LEGACY_GAME_NAMES[legacyNames[li]];
        codeLen = legacyNames[li].length;
        break;
      }
    }
  }
  /* No candidate leaves exactly two characters — a malformed or future header.
     Fall back to the longest match, which is what this always did. */
  if (!gameType && !chosen && candidates.length) chosen = candidates[0];
  if (chosen) {
    gameType = GAME_CODES_REV[chosen];
    codeLen = chosen.length;
  }
  if (!gameType) return null;
  gameType = canonicalGameType(gameType);

  var numPlayersChar = headerStr.charAt(codeLen);
  var numPlayers = numPlayersChar === 'T' ? 10 : parseInt(numPlayersChar, 10);
  if (isNaN(numPlayers) || numPlayers < 2) return null;

  var heroIdx = parseInt(headerStr.charAt(codeLen + 1), 16);
  if (isNaN(heroIdx)) heroIdx = 0;

  var boardFlags = '';
  var starAt = blindsStr.indexOf('*');
  if (starAt >= 0) { boardFlags = blindsStr.slice(starAt + 1); blindsStr = blindsStr.slice(0, starAt); }
  // Posts to come in at once ('P' seat '@' amount), taken out of the flags before the board's are read.
  var posts = {};
  boardFlags = boardFlags.replace(/P([0-9])@([0-9_]+)/g, function(_, seat, amt) { posts[Number(seat)] = amountIn(amt); return ''; });
  // The hand's own structure ('B' n | p | l), anywhere in the flags.
  var bettingOverride = null;
  boardFlags = boardFlags.replace(/B([npl])/, function(_, c) { bettingOverride = { n: 'nl', p: 'pl', l: 'fl' }[c]; return ''; });
  // A play-money table's hand ('T').
  var tableHand = /T$/.test(boardFlags);
  if (tableHand) boardFlags = boardFlags.slice(0, -1);
  // Super Stud ('S'), written before the 'T'.
  var superStud = /S$/.test(boardFlags);
  if (superStud) boardFlags = boardFlags.slice(0, -1);
  var straddleCode = '';
  var bangAt = blindsStr.indexOf('!');
  if (bangAt >= 0) {
    /* The encoder writes the straddles BEFORE the stacks ('10-10!u~4000,...'), so the stacks are cut
       back out of the straddle code: taking everything after the '!' lost every stack of a straddled
       hand, which then replayed at the 50,000 default (owner's hand, 2026-10-21). */
    straddleCode = blindsStr.slice(bangAt + 1);
    var stackTail = '';
    var tildeAt = straddleCode.indexOf('~');
    if (tildeAt >= 0) { stackTail = straddleCode.slice(tildeAt); straddleCode = straddleCode.slice(0, tildeAt); }
    blindsStr = blindsStr.slice(0, bangAt) + stackTail;
  }
  var straddleAmount = 0;
  var atAt = straddleCode.indexOf('@');
  if (atAt >= 0) { straddleAmount = amountIn(straddleCode.slice(atAt + 1)); straddleCode = straddleCode.slice(0, atAt); }

  var blindsParts = blindsStr.split('~');
  var blindNums = blindsParts[0].split('-').map(amountIn);
  var sb = blindNums[0] || 0;
  var bb = blindNums[1] || 0;
  var ante = blindNums[2] || 0;
  var bigBet = blindNums[3] || 0;
  var bringIn = blindNums[4] || 0;

  var playerStacks = [];
  if (blindsParts.length > 1) {
    var stackStr = blindsParts[1];
    if (stackStr.indexOf(',') >= 0) {
      playerStacks = stackStr.split(',').map(amountIn);
    } else {
      var uniformStack = amountIn(stackStr);
      for (var si = 0; si < numPlayers; si++) playerStacks.push(uniformStack);
    }
  }
  if (playerStacks.length === 0) {
    for (var si2 = 0; si2 < numPlayers; si2++) playerStacks.push(50000);
  }

  var gameCfg = HAND_CONFIG[gameType] || HAND_CONFIG_DEFAULT;
  var positions = gameCfg.isStud
    ? Array.from({ length: numPlayers }, function(_, i) { return 'Seat ' + (i + 1); })
    : _shGetPositionLabels(numPlayers);

  var players = [];
  for (var pi = 0; pi < numPlayers; pi++) {
    var name;
    if (pi === heroIdx) {
      name = 'Hero';
    } else {
      var oppNum = pi < heroIdx ? pi : pi - 1;
      name = 'Opp ' + (oppNum + 1);
    }
    players.push({
      name: name,
      position: positions[pi] || '',
      startingStack: playerStacks[pi] || 50000
    });
    if (posts[pi] > 0 && !gameCfg.isStud) players[pi].post = posts[pi];
  }

  var streetDef = _shGetStreetDef(gameType);
  var cardStreets = cardsStr ? cardsStr.split('/') : [];
  var category = _shGetGameCategory(gameType);

  var streets = streetDef.streets.map(function(streetName, idx) {
    var hero = '';
    var opponents = Array.from({ length: numPlayers - 1 }, function() { return ''; });
    var board = '';
    var board2 = '', board3 = '', heroThrown = '';
    var rawCards = cardStreets[idx] ? cardStreets[idx].split(',') : [];
    rawCards.forEach(function(tok) {
      if (tok && tok.charAt(0) === 'y') board2 = tok.substring(1);
      if (tok && tok.charAt(0) === 'z') board3 = tok.substring(1);
      if (tok && tok.charAt(0) === 'q' && idx === 0) heroThrown = tok.substring(1);
    });

    if (idx === 0 || category === 'stud') {
      var cardIdx = 0;
      if (rawCards[cardIdx] && rawCards[cardIdx] !== '-') {
        hero = rawCards[cardIdx];
      }
      cardIdx++;
      for (var oi = 0; oi < numPlayers - 1; oi++) {
        if (rawCards[cardIdx] && rawCards[cardIdx] !== '-' && 'byzq'.indexOf(rawCards[cardIdx].charAt(0)) < 0) {
          opponents[oi] = rawCards[cardIdx];
        }
        cardIdx++;
      }
      for (var bi = cardIdx; bi < rawCards.length; bi++) {
        if (rawCards[bi] && rawCards[bi].charAt(0) === 'b') {
          board = rawCards[bi].substring(1);
        }
      }
    } else {
      for (var bi2 = 0; bi2 < rawCards.length; bi2++) {
        if (rawCards[bi2] && rawCards[bi2].charAt(0) === 'b') {
          board = rawCards[bi2].substring(1);
        }
      }
    }

    return {
      name: streetName,
      cards: Object.assign({ hero: hero, opponents: opponents, board: board }, board2 ? { board2: board2 } : {}, board3 ? { board3: board3 } : {},
        heroThrown && superStud ? { heroThrown: heroThrown } : {}),
      actions: [],
      draws: []
    };
  });

  var actionStreets = actionsStr ? actionsStr.split('/') : [];
  var pureActionStreets = [];
  var drawSections = [];
  for (var as = 0; as < actionStreets.length; as++) {
    var lead = actionStreets[as].charAt(0);
    if (lead === 'd' || lead === 'D') {
      drawSections.push(actionStreets[as]);
    } else {
      pureActionStreets.push(actionStreets[as]);
    }
  }

  for (var sti = 0; sti < pureActionStreets.length && sti < streets.length; sti++) {
    var streetActStr = pureActionStreets[sti];
    if (!streetActStr) continue;
    var actionTokens = streetActStr.split(',');
    for (var ti = 0; ti < actionTokens.length; ti++) {
      var tok = actionTokens[ti].trim();
      if (!tok) continue;
      var playerIdx2 = parseInt(tok.charAt(0), 10);
      var actionChar = tok.charAt(1);
      var amount = tok.length > 2 ? amountIn(tok.substring(2)) : 0;
      var actionName = ACTION_CHARS_REV[actionChar] || actionChar;
      streets[sti].actions.push({
        player: playerIdx2,
        action: actionName,
        amount: amount
      });
    }
  }

  for (var dsi = 0; dsi < drawSections.length; dsi++) {
    var sec = drawSections[dsi];
    var drawStreetIdx, drawStr;
    if (sec.charAt(0) === 'D') {
      // Current format: the street index is explicit.
      var eq = sec.indexOf('=');
      drawStreetIdx = parseInt(sec.substring(1, eq), 10);
      drawStr = sec.substring(eq + 1);
    } else {
      // Old 'd' sections: no index, one per street that had draws, in order. A draw is recorded
      // on the betting round BEFORE it (the first draw on street 0, as the entry form and the
      // replay both read it), so the n-th section is street n. This used to read n + 1, which
      // put every draw a street late.
      drawStreetIdx = dsi;
      drawStr = sec.substring(1);
    }
    if (!(drawStreetIdx >= 0 && drawStreetIdx < streets.length)) continue;
    var drawEntries = drawStr.split(',');
    for (var dei = 0; dei < drawEntries.length; dei++) {
      var drawParts2 = drawEntries[dei].split(':');
      if (drawParts2.length < 2) continue;
      var entry = {
        player: parseInt(drawParts2[0], 10),
        discarded: parseInt(drawParts2[1], 10) || 0,
        discardedCards: drawParts2[2] || '',
        newCards: drawParts2[3] || ''
      };
      if (!isNaN(entry.player)) streets[drawStreetIdx].draws.push(entry);
    }
  }

  var result = null;
  if (resultStr && resultStr.charAt(0) === 'w') {
    var rBody = resultStr.substring(1);
    if (rBody.charAt(rBody.length - 1) === 's') {
      var splitIdxs = rBody.substring(0, rBody.length - 1).split(',').map(Number);
      result = {
        winners: splitIdxs.map(function(idx) { return { playerIdx: idx, split: true }; })
      };
    } else {
      result = {
        winners: [{ playerIdx: parseInt(rBody, 10), split: false }]
      };
    }
  }

  /* Optional trailing felt part (see encode). Absent on older/saved-hand
     shorthands, in which case the viewer keeps their own felt. */
  // Trailing parts are read by their leading marker, not their index, so felt
  // ('f') and the cash marker ('$') can arrive in either order.
  var feltColor = null, feltBright = false, gameMode = 'mtt', currency = 'USD', visuals = null, namesIn = null, titleIn = '', roomIn = '', seriesIn = '';
  for (var tpi = 5; tpi < parts.length; tpi++) {
    var tp = parts[tpi] || '';
    if (tp.charAt(0) === 'n') {
      try { var na = JSON.parse(b64urlIn(tp.slice(1))); if (Array.isArray(na)) namesIn = na; } catch (e) { /* a mangled part keeps the default names */ }
    } else if (tp.charAt(0) === 't') {
      try { titleIn = String(b64urlIn(tp.slice(1))).trim().slice(0, 120); } catch (e) { /* no title */ }
    } else if (tp.charAt(0) === 'r') {
      try { roomIn = String(b64urlIn(tp.slice(1))).trim().slice(0, 80); } catch (e) { /* no room */ }
    } else if (tp.charAt(0) === 's') {
      try { seriesIn = String(b64urlIn(tp.slice(1))).trim().slice(0, 100); } catch (e) { /* no series */ }
    } else if (tp.charAt(0) === 'f') {
      var fb = tp.slice(1);
      if (fb.charAt(fb.length - 1) === 'b') { feltBright = true; fb = fb.slice(0, -1); }
      if (/^[0-9a-fA-F]{3,8}$/.test(fb)) feltColor = '#' + fb;
    } else if (tp.charAt(0) === 'v') {
      visuals = decodeVisuals(tp);
    } else if (tp.charAt(0) === '$') {
      gameMode = 'cash';
      var cur = tp.slice(1);
      if (cur) currency = cur;
    }
  }

  // The names the sharer entered (the 'n' part), over the defaults.
  if (namesIn) players.forEach(function(p, i) {
    var nm = typeof namesIn[i] === 'string' ? namesIn[i].trim().slice(0, 40) : '';
    if (nm) p.name = nm;
  });

  return {
    gameType: gameType,
    ...(titleIn ? { title: titleIn } : {}),
    ...(roomIn || seriesIn ? { event: { ...(roomIn ? { room: roomIn } : {}), ...(seriesIn ? { venue: seriesIn } : {}) } } : {}),
    ...(chosen === SHORT_DECK_TRIPS_CODE ? { tripsBeatStraight: true } : chosen === 'SK' ? { tripsBeatStraight: false } : {}),
    players: players,
    feltColor: feltColor,
    feltBright: feltBright,
    visuals: visuals,
    gameMode: gameMode,
    currency: currency,
    blinds: (function() {
      var b = { sb: sb, bb: bb, ante: ante };
      if (bigBet) b.bigBet = bigBet;
      if (bringIn) b.bringIn = bringIn;
      if (!straddleCode) return b;
      var byLetter = { u: 'utg', b: 'button', r: 'rock', m: 'mississippi' };
      var m, re = /([ubrm])(\d*)/g;
      while ((m = re.exec(straddleCode))) {
        var t = byLetter[m[1]];
        if (!t) continue;
        b.straddle = true;
        b['straddle_' + t] = true;
        if (m[2] !== '') {
          b.straddleSeats = b.straddleSeats || {};
          b.straddleSeats[t] = Number(m[2]);
        }
      }
      if (b.straddle && straddleAmount > 0) b.straddleAmount = straddleAmount;
      return b;
    })(),
    streets: streets,
    heroIdx: heroIdx,
    result: result,
    ...(boardFlags === 'D' ? { doubleBoard: true } : {}),
    ...(tableHand ? { table: {} } : {}),
    ...(bettingOverride ? { betting: bettingOverride } : {}),
    ...(superStud && category === 'stud' ? { superStud: true } : {}),
    ...(/^R[23]$/.test(boardFlags) ? (function() {
      var runs = Number(boardFlags.charAt(1));
      var from = streets.findIndex(function(s) { return !!s.cards.board2; });
      return { runs: runs, runsFrom: from >= 0 ? from : undefined };
    })() : {})
  };
}

/* Table-look settings carried by a shared link (see encode). The switch order is
   APPEND-ONLY: a link's bitmask is read against it, so reordering or removing a key
   would flip settings on every link already sent. Retire a key by leaving it in place. */
export var VISUAL_SWITCHES = [
  'lightStrip', 'cardSplay', 'highContrastDeck', 'stacksInBB', 'showChipStacks', 'hideOppNames',
  'showPotOdds', 'showSPR', 'showBetSizing', 'showEquity', 'showChipDelta', 'showNutsHighlight',
  'showPlayerStats', 'showRanges', 'animateDeal', 'animateChips', 'animateBoard', 'animateFold',
];
var THEME_CODES = { 'default': 'd', 'casino-royale': 'c', 'high-stakes': 'h', 'minimal': 'm' };
export function encodeVisuals(v) {
  if (!v) return '';
  var bits = 0;
  for (var i = 0; i < VISUAL_SWITCHES.length; i++) if (v[VISUAL_SWITCHES[i]]) bits += Math.pow(2, i);
  var t = THEME_CODES[v.theme] || 'd';
  var amt = Math.max(0, Math.min(999, Math.round(Number(v.splayAmount) || 0)));
  var ov = Math.max(0, Math.min(99, Math.round(Number(v.cardOverlap) || 0)));
  return 'v1' + t + '-' + bits.toString(36) + '-' + amt + '-' + ov;
}
export function decodeVisuals(part) {
  var m = /^v1([a-z])-([0-9a-z]+)-(\d+)-(\d+)$/.exec(String(part || ''));
  if (!m) return null;
  var out = { theme: 'default' };
  for (var k in THEME_CODES) if (THEME_CODES[k] === m[1]) out.theme = k;
  var bits = parseInt(m[2], 36);
  for (var i = 0; i < VISUAL_SWITCHES.length; i++) out[VISUAL_SWITCHES[i]] = Math.floor(bits / Math.pow(2, i)) % 2 === 1;
  out.splayAmount = parseInt(m[3], 10);
  out.cardOverlap = parseInt(m[4], 10);
  return out;
}
