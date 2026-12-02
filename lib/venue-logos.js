'use strict';
/*
 * The room's logo on the replayer's felt (owner, 2026-12-02: "we should grab them for the replayer felt", after weighing
 * the trademark question: "I'm okay with the risk for now, we don't need to put it in the App Store screenshots").
 *
 * PokerAtlas's venue records carry each room's logo (`image.url`, a PNG or JPEG of the logo on a plain field), and
 * scripts/build-venue-directory.js keeps its key per room in data/venue-directory.json. A hand tagged with its event
 * asks GET /api/venue-logo?name=<room>[&tid=<tournament id>]; this fetches that room's image ONCE, makes the felt's mark
 * of it (makeMark: the logo's ink as alpha on white, trimmed, at most 720 x 240) and keeps it on disk beside the
 * database (`venue-logos/<pa id>-<key>.png`; `.none` when there is no usable logo, tried again after a week). The felt
 * paints the mark in its own watermark ink through a CSS mask, so it prints tone on tone in every theme.
 *
 * Only keys from the directory are ever fetched (a fixed bucket and path), at most once a room at a time, so the route
 * cannot be made to fetch anything else or to fetch in a loop.
 */
const fs = require('fs');
const path = require('path');

const BUCKET = 'https://pokeratlas-images-production.s3.amazonaws.com/venues/images/';
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_SIDE = 4000;          // refuse an image larger than this on either side
const WORK = 800;               // analysed at most this long a side
const OUT_W = 720, OUT_H = 240; // the mark's largest size
const RETRY_NONE_MS = 7 * 24 * 3600 * 1000;

let canvasLib = null;
function canvas() {
  if (canvasLib === null) {
    try { canvasLib = require('canvas'); } catch (e) { canvasLib = false; console.error('[venue-logos] canvas unavailable:', e.message); }
  }
  return canvasLib || null;
}

/* The image's kind by its first bytes: PNG, JPEG or GIF only (no SVG, which can reach out for more). */
function kindOf(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.slice(0, 4).toString('latin1') === 'GIF8') return 'gif';
  return null;
}

const median = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[s.length >> 1]; };

/*
 * The felt's mark of a logo: every pixel's distance from the logo's field (the colour round its border; or no field,
 * where the border is transparent) becomes its alpha, so ink of any colour prints and the field vanishes; a white
 * knock-out inside a coloured block stays a knock-out. Refused (null, with why) when the border is not one plain field,
 * which is a photograph, or when what is left is nearly a solid block.
 */
/*
 * Light ink (owner, 2026-12-02: "We want a pretty minimal overall visual impact so for the badge logos let's search for
 * alternatives that use less ink (the Wynn logo is basically perfect for this)"). A logo whose ink covers more than a
 * quarter of its box (a badge, a disc, block lettering; Wynn's covers 12%, Mad Club's disc 73%, and 56 of the 126 rooms
 * with a mark in the feed on 2 Dec were over it) is drawn as line art: every solid shape keeps only a band along its
 * edges 2.2% of the logo's height wide (about a pixel at the felt's size; at 4.5% block lettering such as WSOP's POKER
 * kept all its ink), and whatever is thinner than that stays as it is. A knock-out inside a badge (its lettering) keeps
 * a band round it, so it reads outlined. The band's inner edge is a one-pixel ramp, not a step. Then no mark keeps
 * more ink than INK_MAX of its box: one still heavier (lettering inside lettering: Hard Rock's badge stayed at 35%)
 * prints fainter. Where a room publishes a lighter version of its own, scripts/build-felt-marks.js keeps that instead
 * (data/room-marks).
 */
const LINE_ART_OVER = 0.25;
const LINE_ART_STROKE = 0.022;
const INK_MAX = 0.22;
function lineArt(a, W, x0, y0, bw, bh, d) {
  // Chamfer (3-4) distance from each ink pixel to the nearest pixel that is not ink, within the box (outside is felt).
  const INF = 1e9;
  const dist = new Float64Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) dist[y * bw + x] = a[(y + y0) * W + (x + x0)] >= 0.5 ? INF : 0;
  const at = (x, y) => (x < 0 || y < 0 || x >= bw || y >= bh ? 0 : dist[y * bw + x]);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const j = y * bw + x;
      if (!dist[j]) continue;
      dist[j] = Math.min(dist[j], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
    }
  }
  for (let y = bh - 1; y >= 0; y--) {
    for (let x = bw - 1; x >= 0; x--) {
      const j = y * bw + x;
      if (!dist[j]) continue;
      dist[j] = Math.min(dist[j], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
    }
  }
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const px = dist[y * bw + x] / 3;
      if (px > d) a[(y + y0) * W + (x + x0)] *= Math.max(0, 1 - (px - d));
    }
  }
}

async function makeMark(buf, opts = {}) {
  const C = canvas();
  if (!C) return { mark: null, why: 'no-canvas' };
  if (!kindOf(buf)) return { mark: null, why: 'not-an-image' };
  if (buf.length > MAX_BYTES) return { mark: null, why: 'too-large' };
  let img;
  try { img = await C.loadImage(buf); } catch { return { mark: null, why: 'undecodable' }; }
  if (!img.width || !img.height || img.width > MAX_SIDE || img.height > MAX_SIDE) return { mark: null, why: 'bad-size' };
  // opts.crop: the part of the image that is the logo (a banner's lockup); opts.white: its ink is what is white on a
  // coloured, uneven ground (scripts/build-felt-marks.js).
  const cr = opts.crop || { x: 0, y: 0, w: img.width, h: img.height };
  const k = Math.min(1, WORK / Math.max(cr.w, cr.h));
  const W = Math.max(1, Math.round(cr.w * k)), H = Math.max(1, Math.round(cr.h * k));
  const cv = C.createCanvas(W, H);
  const cx = cv.getContext('2d');
  cx.drawImage(img, cr.x, cr.y, cr.w, cr.h, 0, 0, W, H);
  const px = cx.getImageData(0, 0, W, H).data;

  // The border, two pixels deep.
  const border = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (x > 1 && y > 1 && x < W - 2 && y < H - 2) continue;
      const i = (y * W + x) * 4;
      border.push([px[i], px[i + 1], px[i + 2], px[i + 3]]);
    }
  }
  const clearField = !opts.white && border.filter((b) => b[3] < 128).length > border.length / 2;
  let field = null;
  if (!clearField && !opts.white) {
    field = [0, 1, 2].map((c) => median(border.map((b) => b[c])));
    const near = border.filter((b) => Math.max(Math.abs(b[0] - field[0]), Math.abs(b[1] - field[1]), Math.abs(b[2] - field[2])) <= 30).length;
    if (near < border.length * 0.6) return { mark: null, why: 'no-plain-field' };
  }

  // Ink: alpha from the distance to the field, faint JPEG noise left out.
  const a = new Float32Array(W * H);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let v;
      if (opts.white) v = Math.min(1, Math.max(0, (Math.min(px[i], px[i + 1], px[i + 2]) - 185) / 55));
      else if (clearField) v = px[i + 3] / 255;
      else {
        const al = px[i + 3] / 255;   // a translucent pixel is seen over the field
        const r = px[i] * al + field[0] * (1 - al), g = px[i + 1] * al + field[1] * (1 - al), b = px[i + 2] * al + field[2] * (1 - al);
        const d = Math.max(Math.abs(r - field[0]), Math.abs(g - field[1]), Math.abs(b - field[2])) / 255;
        v = Math.min(1, Math.max(0, (d - 0.1) / 0.4));
      }
      a[y * W + x] = v;
      if (v > 0.12) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  if (x1 < 0) return { mark: null, why: 'no-ink' };

  /* Where one ink meets another (a badge's lettering inside its filled shape: Hard Rock, a crown in a disc), both are
     full ink and would print as one blob. Such a boundary, between two pixels each well clear of the field whose
     colours differ, is cut back to a hairline of felt, two pixels wide, so the lettering reads as it does on the badge. */
  if (!clearField && !opts.white) {
    const solid = (j) => a[j] >= 0.6;
    const cut = new Uint8Array(W * H);
    const diff = (i, j) => Math.max(Math.abs(px[i] - px[j]), Math.abs(px[i + 1] - px[j + 1]), Math.abs(px[i + 2] - px[j + 2])) / 255;
    for (let y = 0; y < H - 1; y++) {
      for (let x = 0; x < W - 1; x++) {
        const j = y * W + x;
        if (!solid(j)) continue;
        for (const n of [j + 1, j + W]) {
          if (solid(n) && diff(j * 4, n * 4) > 0.3) { cut[j] = 1; cut[n] = 1; }
        }
      }
    }
    for (let j = 0; j < W * H; j++) if (cut[j]) a[j] *= 0.1;
  }

  // A photograph (a logo laid over one) is mostly half tones; a logo is ink or field with soft edges.
  let inked = 0, half = 0;
  for (let j = 0; j < W * H; j++) { if (a[j] > 0.12) { inked++; if (a[j] < 0.85) half++; } }
  if (inked && half / inked > 0.45) return { mark: null, why: 'photo' };
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  if (bw < 8 || bh < 8) return { mark: null, why: 'no-ink' };
  let sum = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) sum += a[y * W + x];
  if (sum / (bw * bh) > 0.85) return { mark: null, why: 'solid' };
  // Line art for a heavy logo (opts.lineArt: true always, false never), then no more ink than INK_MAX of its box: what
  // is still heavier prints fainter, so no room's mark weighs more on the felt than a light one.
  if (opts.lineArt === true || (opts.lineArt !== false && sum / (bw * bh) > LINE_ART_OVER)) {
    lineArt(a, W, x0, y0, bw, bh, Math.max(1.5, LINE_ART_STROKE * bh));
  }
  if (opts.lineArt !== false) {
    let s2 = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) s2 += a[y * W + x];
    const cover = s2 / (bw * bh);
    if (cover > INK_MAX) { const f = INK_MAX / cover; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) a[y * W + x] *= f; }
  }

  // The trimmed ink as white with that alpha, then scaled into the mark's box.
  const ink = C.createCanvas(bw, bh);
  const ix = ink.getContext('2d');
  const out = ix.createImageData(bw, bh);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const o = (y * bw + x) * 4;
      out.data[o] = 255; out.data[o + 1] = 255; out.data[o + 2] = 255;
      out.data[o + 3] = Math.round(a[(y + y0) * W + (x + x0)] * 255);
    }
  }
  ix.putImageData(out, 0, 0);
  const s = Math.min(1, OUT_W / bw, OUT_H / bh);
  const ow = Math.max(1, Math.round(bw * s)), oh = Math.max(1, Math.round(bh * s));
  const fin = C.createCanvas(ow, oh);
  const fx = fin.getContext('2d');
  fx.imageSmoothingQuality = 'high';
  fx.drawImage(ink, 0, 0, ow, oh);
  return { mark: { png: fin.toBuffer('image/png'), width: ow, height: oh }, why: null };
}

async function fetchImage(key, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(BUCKET + key, { signal: ctl.signal, redirect: 'error' });
    if (!res.ok) return null;
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > MAX_BYTES ? null : buf;
  } catch { return null; } finally { clearTimeout(t); }
}

/*
 * The route. `directory()` is the server's venue directory (lib/venue-coords loadVenueDirectory, whose hits carry
 * `image`); `tournamentRoom(tid)` names a feed row's room ({ property, venue }) for a hand whose room name is not
 * PokerAtlas's own.
 */
/* The special events' own marks (owner, 2026-12-02: "Also get the WSOP logo and the Wynn WPT world championship logo for
   special events"), made by scripts/build-event-marks.js into data/event-marks/: a hand from a WSOP series (the World
   Series, its Circuit, Paradise, International, Super Circuit) prints the WSOP logo over its room's, one from the WPT
   World Championship (at Wynn) that event's lockup. Tested on the series' title (the feed's venue), first match wins. */
const EVENT_MARKS = [
  { id: 'wpt-world-championship', test: /\bWPT World Championship\b/i },
  { id: 'wsop', test: /\bWSOP(?:C|E)?\b|World Series of Poker/i },
];
const EVENT_MARK_DIR = path.join(__dirname, '..', 'data', 'event-marks');
function eventMarkFor(series) {
  const s = String(series || '');
  if (!s) return null;
  const hit = EVENT_MARKS.find((m) => m.test.test(s));
  return hit ? hit.id : null;
}
const eventPngs = new Map();
function eventMarkPng(id) {
  if (!eventPngs.has(id)) {
    let png = null;
    try { png = fs.readFileSync(path.join(EVENT_MARK_DIR, id + '.png')); } catch (e) { console.error('[venue-logos] event mark missing:', id); }
    eventPngs.set(id, png);
  }
  return eventPngs.get(id);
}
/* A room's own lighter version where it publishes one (its one-colour footer logo: Seminole Hard Rock Hollywood and
   Tampa), made by scripts/build-felt-marks.js into data/room-marks/<PokerAtlas id>.png, over PokerAtlas's. */
const ROOM_MARK_DIR = path.join(__dirname, '..', 'data', 'room-marks');
const roomPngs = new Map();
function roomMarkPng(id) {
  if (!roomPngs.has(id)) {
    let png = null;
    try { png = fs.readFileSync(path.join(ROOM_MARK_DIR, `${Number(id)}.png`)); } catch { /* none of its own */ }
    roomPngs.set(id, png);
  }
  return roomPngs.get(id);
}
// The disk cache's marks are named for the rules that made them: a change to makeMark bumps it, and every room's mark
// is made again on its next request (v2: line art and the ink cap, 2026-12-02).
const MARK_VERSION = 2;

function mountRoutes(app, { directory, tournamentRoom, roomCounts = null, dir, fetchImpl } = {}) {
  const cacheDir = dir || process.env.VENUE_LOGO_DIR
    || path.join(path.dirname(path.resolve(process.env.DB_PATH || 'poker-tournaments.db')), 'venue-logos');
  const inflight = new Map();
  const KEY = /^[A-Za-z0-9_-]{6,64}$/;

  const markFor = (hit) => {
    const base = path.join(cacheDir, `${hit.id}-${hit.image}-v${MARK_VERSION}`);
    try { return fs.readFileSync(base + '.png'); } catch { /* not made yet */ }
    try { if (Date.now() - fs.statSync(base + '.none').mtimeMs < RETRY_NONE_MS) return null; } catch { /* never tried */ }
    if (inflight.has(base)) return inflight.get(base);
    const job = (async () => {
      const buf = await fetchImage(hit.image, { fetchImpl });
      const { mark, why } = buf ? await makeMark(buf) : { mark: null, why: 'unfetched' };
      try {
        fs.mkdirSync(cacheDir, { recursive: true });
        if (mark) fs.writeFileSync(base + '.png', mark.png);
        else if (why !== 'no-canvas') fs.writeFileSync(base + '.none', why || '');
      } catch (e) { console.error('[venue-logos] cache write failed:', e.message); }
      return mark ? mark.png : null;
    })().finally(() => inflight.delete(base));
    inflight.set(base, job);
    return job;
  };

  const resolve = (name, tid) => {
    const d = directory();
    const tryName = (n) => { const h = n ? d.lookup(String(n)) : null; return h && h.image && KEY.test(h.image) ? h : null; };
    let hit = tryName(name);
    if (!hit && tid) {
      const row = tournamentRoom(tid);
      if (row) {
        hit = tryName(row.property);
        if (!hit && row.venue && d.wsopStop) { const stop = d.wsopStop(row.venue); if (stop) hit = tryName(stop.property); }
      }
    }
    return hit;
  };

  /* Every PokerAtlas room by name, for the hand's Room or event row in the replayer's setup (owner, 2026-12-02: "Room/
     event row in the setup screen"): [name, town, events] A to Z, about 1,200 of them, events being how many the
     schedule holds at that room (worked out at most once an hour), which the search ranks by. Public, like the venue
     routes: a guest enters hands too. */
  let roomsCache = { at: 0, list: null };
  app.get('/api/venue-rooms', (req, res) => {
    const d = directory();
    res.set('Cache-Control', 'public, max-age=86400');
    if (!roomsCache.list || Date.now() - roomsCache.at > 3600e3) {
      let counts = new Map();
      try { if (roomCounts) counts = roomCounts(); } catch (e) { console.error('[venue-logos] room counts:', e.message); }
      roomsCache = { at: Date.now(), list: (d.rooms ? d.rooms() : []).map(([n, town]) => [n, town, counts.get(String(n).toLowerCase()) || 0]) };
    }
    res.json({ rooms: roomsCache.list });
  });

  app.get('/api/venue-logo', async (req, res) => {
    const name = String(req.query.name || '').slice(0, 120);
    const tid = /^\d{1,10}$/.test(String(req.query.tid || '')) ? Number(req.query.tid) : null;
    const none = () => { res.set('Cache-Control', 'public, max-age=86400'); res.status(404).json({ error: 'No logo for this room' }); };
    // A special event's own mark comes first: by the series the hand names, else its event row's.
    let ev = eventMarkFor(String(req.query.series || '').slice(0, 160));
    if (!ev && tid) { const row = tournamentRoom(tid); if (row) ev = eventMarkFor(row.venue); }
    let png = ev ? eventMarkPng(ev) : null;
    if (!png) {
      const hit = resolve(name, tid);
      if (!hit) return none();
      png = roomMarkPng(hit.id);
      if (!png) { try { png = await markFor(hit); } catch (e) { console.error('[venue-logos]', e.message); png = null; } }
    }
    if (!png) return none();
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'public, max-age=604800');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(png);
  });
}

module.exports = { makeMark, kindOf, mountRoutes, eventMarkFor, BUCKET };
