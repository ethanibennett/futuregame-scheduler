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
async function makeMark(buf) {
  const C = canvas();
  if (!C) return { mark: null, why: 'no-canvas' };
  if (!kindOf(buf)) return { mark: null, why: 'not-an-image' };
  if (buf.length > MAX_BYTES) return { mark: null, why: 'too-large' };
  let img;
  try { img = await C.loadImage(buf); } catch { return { mark: null, why: 'undecodable' }; }
  if (!img.width || !img.height || img.width > MAX_SIDE || img.height > MAX_SIDE) return { mark: null, why: 'bad-size' };
  const k = Math.min(1, WORK / Math.max(img.width, img.height));
  const W = Math.max(1, Math.round(img.width * k)), H = Math.max(1, Math.round(img.height * k));
  const cv = C.createCanvas(W, H);
  const cx = cv.getContext('2d');
  cx.drawImage(img, 0, 0, W, H);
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
  const clearField = border.filter((b) => b[3] < 128).length > border.length / 2;
  let field = null;
  if (!clearField) {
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
      if (clearField) v = px[i + 3] / 255;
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
  if (!clearField) {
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
function mountRoutes(app, { directory, tournamentRoom, dir, fetchImpl } = {}) {
  const cacheDir = dir || process.env.VENUE_LOGO_DIR
    || path.join(path.dirname(path.resolve(process.env.DB_PATH || 'poker-tournaments.db')), 'venue-logos');
  const inflight = new Map();
  const KEY = /^[A-Za-z0-9_-]{6,64}$/;

  const markFor = (hit) => {
    const base = path.join(cacheDir, `${hit.id}-${hit.image}`);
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

  app.get('/api/venue-logo', async (req, res) => {
    const name = String(req.query.name || '').slice(0, 120);
    const tid = /^\d{1,10}$/.test(String(req.query.tid || '')) ? Number(req.query.tid) : null;
    const hit = resolve(name, tid);
    const none = () => { res.set('Cache-Control', 'public, max-age=86400'); res.status(404).json({ error: 'No logo for this room' }); };
    if (!hit) return none();
    let png;
    try { png = await markFor(hit); } catch (e) { console.error('[venue-logos]', e.message); png = null; }
    if (!png) return none();
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'public, max-age=604800');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(png);
  });
}

module.exports = { makeMark, kindOf, mountRoutes, BUCKET };
