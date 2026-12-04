/**
 * The run of a tournament result in one line (docs/catalogues/bankroll-standard 11, 2026-12-04), from the facts GET
 * /api/tracking adds (lib/run-facts.js): "In at level 6 · out at level 14 (2K/4K) with 22 BB". Only what is known; ''
 * when nothing is. A cash's run says only where it came in.
 */
const chips = (v) => {
  const n = Number(v);
  if (!(n > 0)) return '';
  if (n >= 1e6) return `${Math.round(n / 1e5) / 10}M`.replace('.0M', 'M');
  if (n >= 1e3) return `${Math.round(n / 100) / 10}K`.replace('.0K', 'K');
  return String(n);
};

export function runLine(e) {
  if (!e) return '';
  const parts = [];
  if (e.entry_level != null) parts.push(`In at level ${e.entry_level}`);
  if (!Number(e.cashed) && (e.bust_level != null || e.bust_stack_bb != null)) {
    const blinds = e.bust_bb ? ` (${e.bust_sb ? chips(e.bust_sb) + '/' : ''}${chips(e.bust_bb)})` : '';
    const where = e.bust_level != null ? `out at level ${e.bust_level}${blinds}` : `out${blinds}`;
    const bb = e.bust_stack_bb != null ? ` with ${e.bust_stack_bb >= 10 ? Math.round(e.bust_stack_bb) : e.bust_stack_bb} BB` : '';
    parts.push(where + bb);
  }
  const s = parts.join(' · ');
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}
