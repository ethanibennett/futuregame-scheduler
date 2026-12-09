// The Cash board's rooms, nearest first (owner, 2026-11-29: "On the cash tab order the rooms from least to greatest
// distance"). The watcher sends each room's coordinates when its roster has them (`lat`, `lon` on /api/current);
// `here` is the cash location the board is for ({ lat, lng }). A room with no coordinates, or a board with no
// location, keeps the order it had before: the most tables running first, then by name.

const R_MILES = 3958.8;
const rad = (d) => (d * Math.PI) / 180;

export function milesBetween(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

const placeOf = (v) => {
  const lat = Number(v && v.lat), lng = Number(v && v.lon);
  return v && v.lat != null && v.lon != null && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
};

/**
 * Only the rooms within the location the board is for (owner, 2026-12-08, a switch from "Current Location" in New York at
 * 1,000 miles to Las Vegas at 25: "What the fuck is this", the board showing St. Louis and Wisconsin rooms, the old
 * set's nearest to Las Vegas, until the new rooms arrived). `here` is { lat, lng, miles }; a room is kept within miles
 * (5% and a mile over, for rounding between the watcher's figure and this one), or when it has no coordinates (nothing
 * to measure). No `here`, or no miles: every room.
 */
export function roomsInRange(venues, here) {
  const list = Array.isArray(venues) ? venues : [];
  const miles = Number(here && here.miles);
  if (!here || !Number.isFinite(Number(here.lat)) || !Number.isFinite(Number(here.lng)) || !(miles > 0)) return list;
  const from = { lat: Number(here.lat), lng: Number(here.lng) };
  const limit = miles * 1.05 + 1;
  return list.filter((v) => { const p = placeOf(v); return !p || milesBetween(from, p) <= limit; });
}

/**
 * What Start live session offers (docs/catalogues/bankroll-standard 15, 2026-12-04): the nearest room on the cash board
 * with a game running, and in it the player's usual stakes when they are running there, else its busiest game; the
 * buy-in the player last brought to those stakes. venues: /api/cash/current's; here: the cash location ({ lat, lon }
 * or { lat, lng }); sessions: the player's (newest first). -> { room, slug, game, stakes, tables, miles, buyIn } or null.
 */
const ZERO = /^0[-/]0\b/;
const stakesKey = (s) => String(s || '').trim().replace(/\s+/g, '').replace(/-/g, '/').toLowerCase();
export function suggestStart(venues, here, sessions = []) {
  const from = here && Number.isFinite(Number(here.lat)) ? { lat: Number(here.lat), lng: Number(here.lng != null ? here.lng : here.lon) } : null;
  const live = (v) => (v.games || []).filter((g) => (g.tablesRunning || 0) > 0 && !ZERO.test(String(g.stakes || '')));
  const ordered = orderRooms((venues || []).filter((v) => live(v).length), from, (v) => live(v).reduce((a, g) => a + (g.tablesRunning || 0), 0));
  const v = ordered[0];
  if (!v) return null;
  const done = (sessions || []).filter((s) => s && !s.live && s.ended_at);
  const usual = done.length ? stakesKey(done[0].stakes) : '';
  const games = live(v).sort((a, b) => (b.tablesRunning || 0) - (a.tablesRunning || 0));
  const g = games.find((x) => usual && stakesKey(x.stakes) === usual) || games[0];
  const stakes = String(g.stakes || '').replace(/-/g, '/');
  const before = done.find((s) => stakesKey(s.stakes) === stakesKey(stakes));
  const buyIn = before && Number(before.buy_in) > 0 ? Math.round(Number(before.buy_in) / ((Number(before.rebuys) || 0) + 1)) : null;
  const p = placeOf(v);
  return {
    room: v.name || '', slug: v.slug || null, game: g.gameType || 'NLH', stakes, tables: g.tablesRunning || 0,
    miles: from && p ? Math.round(milesBetween(from, p) * 10) / 10 : null, buyIn,
  };
}

/** The rooms nearest first; rooms with no place after them. `tables(v)` is a room's running tables. */
export function orderRooms(venues, here, tables = (v) => v._totalTables || 0) {
  const from = here && Number.isFinite(Number(here.lat)) && Number.isFinite(Number(here.lng))
    ? { lat: Number(here.lat), lng: Number(here.lng) } : null;
  const byBusy = (a, b) => (tables(b) - tables(a)) || String(a.name || '').localeCompare(String(b.name || ''));
  const miles = new Map();
  if (from) for (const v of venues) { const p = placeOf(v); if (p) miles.set(v, milesBetween(from, p)); }
  return [...venues].sort((a, b) => {
    const da = miles.get(a), db = miles.get(b);
    if (da != null && db != null) return (da - db) || byBusy(a, b);
    if (da != null) return -1;
    if (db != null) return 1;
    return byBusy(a, b);
  });
}
