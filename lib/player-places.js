'use strict';
/*
 * Where players look for tournaments, for the MTT watcher's crawl of rooms' dailies (owner, 2026-12-01: dailies at
 * "rooms near players"; the watcher reads PokerAtlas's schedule for every room within range of these, every 6-12h).
 *
 *   GET /api/feed/player-places    Authorization: Bearer <SYNC_TOKEN>
 *
 * The Schedule location of every account active in the last 30 days (a user_days row), its first place and its
 * `moreLocations`, as the set of PLACES only: no ids, names or labels. A point is rounded to 0.1 degrees (about 7
 * miles) and keeps the widest radius any player gave it (miles, 5 to 300; none given is the app's 100). A region
 * pick becomes what it means: Las Vegas a 30-mile point, Texas, Florida and the Northeast their states, Europe a box
 * (utils.js LOCATION_REGIONS). The token goes in a header, never the URL (the roster seam's lesson); unset or wrong
 * is a 404, as if there were no such route.
 */
const { checkSharedToken, bearerOf } = require('./shared-token');

const ACTIVE_DAYS = 30;
const DEFAULT_MILES = 100;
const MIN_MILES = 5;
const MAX_MILES = 300;
const NORTHEAST = ['NY', 'NJ', 'PA', 'CT', 'MA', 'RI', 'VT', 'NH', 'ME', 'MD', 'DE'];
const REGIONS = {
  lasvegas: { point: { lat: 36.115, lng: -115.17, miles: 30 } },
  texas: { states: ['TX'] },
  florida: { states: ['FL'] },
  northeast: { states: NORTHEAST },
  europe: { box: { name: 'europe', latMin: 35, latMax: 72, lngMin: -25, lngMax: 40 } },
};

const round1 = (v) => Math.round(Number(v) * 10) / 10;
const milesOf = (v) => {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n) || n <= 0) return DEFAULT_MILES;
  return Math.max(MIN_MILES, Math.min(MAX_MILES, Math.round(n)));
};

/** Every place in one stored saved_location blob: [{ point } | { region }]. */
function placesOfBlob(text) {
  let o;
  try { o = typeof text === 'string' ? JSON.parse(text) : text; } catch (_) { return []; }
  if (!o || typeof o !== 'object') return [];
  const out = [];
  for (const p of [o, ...(Array.isArray(o.moreLocations) ? o.moreLocations : [])]) {
    if (!p || typeof p !== 'object') continue;
    if (p.locationRegion) { out.push({ region: String(p.locationRegion) }); continue; }
    const u = p.userLocation;
    const lat = u && Number(u.lat), lng = u && Number(u.lng);
    if (!u || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    out.push({ point: { lat: round1(lat), lng: round1(lng), miles: milesOf(p.maxDistance) } });
  }
  return out;
}

/** The set the watcher reads, from each active player's saved_location blob. */
function placesFrom(blobs) {
  const points = new Map();
  const states = new Set();
  const boxes = new Map();
  let players = 0;
  const addPoint = (pt) => {
    const key = `${pt.lat.toFixed(1)},${pt.lng.toFixed(1)}`;
    const cur = points.get(key);
    if (!cur || pt.miles > cur.miles) points.set(key, { lat: pt.lat, lng: pt.lng, miles: pt.miles });
  };
  for (const blob of blobs || []) {
    const places = placesOfBlob(blob);
    if (places.length) players += 1;
    for (const p of places) {
      if (p.point) { addPoint(p.point); continue; }
      const r = REGIONS[p.region];
      if (!r) continue;
      if (r.point) addPoint(r.point);
      for (const s of r.states || []) states.add(s);
      if (r.box) boxes.set(r.box.name, r.box);
    }
  }
  const byPlace = (a, b) => a.lat - b.lat || a.lng - b.lng;
  return { players, places: [...points.values()].sort(byPlace), states: [...states].sort(), boxes: [...boxes.values()] };
}

function activeBlobs(db, now = Date.now()) {
  const since = new Date(now - ACTIVE_DAYS * 86400000).toISOString().slice(0, 10);
  const st = db.prepare(`SELECT u.saved_location AS loc FROM users u
    WHERE u.id > 0 AND u.saved_location IS NOT NULL AND u.saved_location <> ''
      AND EXISTS (SELECT 1 FROM user_days d WHERE d.user_id = u.id AND d.day >= ?)`);
  const out = [];
  try { st.bind([since]); while (st.step()) out.push(st.getAsObject().loc); } finally { st.free(); }
  return out;
}

function mountRoutes(app, { getDb }) {
  app.get('/api/feed/player-places', (req, res) => {
    const ok = checkSharedToken(bearerOf(req), { current: process.env.SYNC_TOKEN }).ok;
    if (!ok) return res.status(404).json({ error: 'Not found' });
    try {
      const set = placesFrom(activeBlobs(getDb()));
      res.set('Cache-Control', 'no-store');
      res.json({ generatedAt: new Date().toISOString(), activeDays: ACTIVE_DAYS, ...set });
    } catch (e) {
      console.error('[player-places] failed:', e.message);
      res.status(500).json({ error: 'Failed' });
    }
  });
}

module.exports = { mountRoutes, placesFrom, placesOfBlob, activeBlobs, ACTIVE_DAYS };
