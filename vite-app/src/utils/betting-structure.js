// ── Any structure for any game (owner, 2026-12-04) ─────────────────────────────────────────────────────────────────
// "We should not be disallowing limits on games. We should default to the typical betting structure for the game as we
// do, but we should be able to enter any." A game type keeps its cards, rules and codes; a hand played at another
// structure carries `betting` ('nl' | 'pl' | 'fl'), and every reader of how it is bet goes through bettingConfig. Pure
// (no imports), so hand-title.js and Node tests can use it; utils.js re-exports it.

export const STRUCTURE_BETTING = { 'No Limit': 'nl', 'Pot Limit': 'pl', Limit: 'fl' };

/** A game type's config at a hand's own structure. Limit at a game with no limit row of its own bets small on the first
 *  half of its betting rounds (single draw 1 of 2, hold'em and triple draw 2 of 4, stud 2 of 5), with four raises. */
export function bettingConfig(cfg, betting, nStreets = 4) {
  if (!cfg || !betting || betting === (cfg.betting || 'nl')) return cfg;
  const out = { ...cfg, betting };
  if (betting === 'fl') {
    out.flSmallStreets = cfg.flSmallStreets || Array.from({ length: Math.max(1, Math.floor(nStreets / 2)) }, (_, i) => i);
    out.raiseCap = cfg.raiseCap || 4;
  }
  return out;
}

/** A game's name at a hand's own structure: "NL 2-7 SD" at pot limit is "PL 2-7 SD", "2-7 TD" at no limit "NL 2-7 TD",
 *  "PLO6" at limit "LO6". Unchanged without one. */
export function nameWithBetting(name, betting) {
  const s = { nl: 'NL', pl: 'PL', fl: 'L' }[betting];
  if (!s || !name) return name;
  if (/^(NL|PL|FL|L) /.test(name)) return name.replace(/^(NL|PL|FL|L) /, s + ' ');
  if (/^(NL|PL)O/.test(name)) return name.replace(/^(NL|PL)/, s);
  return s + ' ' + name;
}
