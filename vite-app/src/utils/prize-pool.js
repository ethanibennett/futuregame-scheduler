// What each entry adds to the prize pool: the buy-in less what the room keeps. The feed states that one deduction up
// to three ways: rake_dollars (all of it, the house fee and the staff fee together), rake_pct (the same as a share of
// the buy-in) and house_fee (the house's part, with opt_add_on the staff's). The card's Prize Pool line is buy-in less
// rake_dollars; the guarantee watch took off all three, the same $65 three times on a $400 event, and said $205 an
// entry for the $335 the card showed beside it (owner, 2026-11-29: "How does this math make sense for the guarantee?
// 205?"). So: rake_dollars when there is one, else rake_pct, else the house fee and the staff fee; null when the feed
// gives none of them. Pure: src/utils/__tests__/prize-pool.test.mjs.
export function poolPerEntry(t) {
  if (!t) return null;
  const buyin = Number(t.buyin) || 0;
  if (!(buyin > 0)) return null;
  const rakeD = Number(t.rake_dollars) || 0;
  if (rakeD > 0) return Math.max(0, buyin - rakeD);
  const rakePct = Number(t.rake_pct) || 0;
  if (rakePct > 0) return Math.max(0, buyin * (1 - rakePct / 100));
  if (t.house_fee == null || t.house_fee === '') return null;
  return Math.max(0, buyin - (Number(t.house_fee) || 0) - (Number(t.opt_add_on) || 0));
}
