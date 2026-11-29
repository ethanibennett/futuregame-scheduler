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
