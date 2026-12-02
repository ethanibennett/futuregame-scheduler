// lib/venue-logos.js: the room's logo as the replayer felt's mark (owner, 2026-12-02). No network: the logos are drawn
// here and handed to the route through a stubbed fetch.   npm run test:venue-logos
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const C = require('canvas');
const { makeMark, kindOf, mountRoutes, eventMarkFor, BUCKET } = require('../lib/venue-logos');
const { loadVenueDirectory } = require('../lib/venue-coords');

let passed = 0;
const ok = (label, cond) => { assert.ok(cond, label); passed++; };
const eq = (label, a, b) => { assert.deepStrictEqual(a, b, label); passed++; };

// A logo as PokerAtlas has them: ink on a plain white field.
function logo({ w = 600, h = 380, field = '#ffffff', ink = '#111111', second = null, clear = false } = {}) {
  const cv = C.createCanvas(w, h);
  const cx = cv.getContext('2d');
  if (!clear) { cx.fillStyle = field; cx.fillRect(0, 0, w, h); }
  // The "lettering": five strokes with gaps, 300 x 60 in all (a solid block is refused as one).
  cx.fillStyle = ink;
  for (let i = 0; i < 5; i++) cx.fillRect(150 + i * 65, 140, 40, 60);
  if (second) { cx.fillStyle = second; cx.fillRect(230, 155, 140, 30); }  // a second ink across them
  return cv.toBuffer('image/png');
}
function photo(w = 400, h = 300) {
  const cv = C.createCanvas(w, h);
  const cx = cv.getContext('2d');
  const img = cx.createImageData(w, h);
  let s = 3;
  for (let i = 0; i < img.data.length; i += 4) {
    s = (s * 16807) % 2147483647;
    const v = s % 256;
    img.data[i] = v; img.data[i + 1] = (v * 7) % 256; img.data[i + 2] = (v * 13) % 256; img.data[i + 3] = 255;
  }
  cx.putImageData(img, 0, 0);
  return cv.toBuffer('image/png');
}
async function pixels(png) {
  const img = await C.loadImage(png);
  const cv = C.createCanvas(img.width, img.height);
  cv.getContext('2d').drawImage(img, 0, 0);
  return { w: img.width, h: img.height, d: cv.getContext('2d').getImageData(0, 0, img.width, img.height).data };
}

(async () => {
  // ── makeMark ──
  eq('kinds by their first bytes', [kindOf(logo()), kindOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), kindOf(Buffer.alloc(4))], ['png', null, null]);
  eq('an SVG is refused', (await makeMark(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'))).why, 'not-an-image');

  const RAW = { lineArt: false };   // the mark as drawn, before line art and the ink cap (tested below)
  const m = (await makeMark(logo(), RAW)).mark;
  ok('a logo on a white field makes a mark', !!m);
  eq('trimmed to the ink, 300 x 60 scaled into 720 x 240', [m.width, m.height], [300, 60]);
  const p = await pixels(m.png);
  eq('the ink is white at full strength', [p.d[(30 * p.w + 150) * 4], p.d[(30 * p.w + 150) * 4 + 3]], [255, 255]);

  const yellow = (await makeMark(logo({ ink: '#f5e050' }), RAW)).mark;
  ok('a light ink (Borgata\'s yellow) still prints in full', (await pixels(yellow.png)).d[(30 * 300 + 150) * 4 + 3] === 255);

  const dark = (await makeMark(logo({ field: '#000000', ink: '#ffffff' }), RAW)).mark;
  ok('white ink on a black field makes the same mark', !!dark && dark.width === 300 && dark.height === 60);

  const clear = (await makeMark(logo({ clear: true }), RAW)).mark;
  ok('a transparent field: the ink is what is not transparent', !!clear && clear.width === 300);

  const badge = (await makeMark(logo({ ink: '#1a237e', second: '#e0b040' }), RAW)).mark;
  const bp = await pixels(badge.png);
  const at = (x, y) => bp.d[(y * bp.w + x) * 4 + 3];
  ok('one ink inside another keeps a hairline of felt between them (a badge\'s lettering)', at(80, 30) < 60 && at(20, 30) === 255 && at(150, 30) === 255);

  // Light ink (owner, 2026-12-02): a heavy logo (these strokes cover two thirds of their box) is drawn as line art and
  // then capped at 22% ink; a light one (thin strokes, under a quarter of its box) prints as it is.
  const inkOf = (q) => { let t = 0; for (let i = 3; i < q.d.length; i += 4) t += q.d[i]; return t / 255 / (q.w * q.h); };
  const heavy = await pixels((await makeMark(logo())).mark.png);
  ok('a heavy logo keeps the edges of its strokes and loses their middles', heavy.d[(30 * heavy.w + 0) * 4 + 3] > 0 && heavy.d[(30 * heavy.w + 20) * 4 + 3] === 0);
  ok('and no more than 22% ink', inkOf(heavy) <= 0.225);
  const thin = C.createCanvas(600, 380); const tx = thin.getContext('2d');
  tx.fillStyle = '#ffffff'; tx.fillRect(0, 0, 600, 380); tx.fillStyle = '#111111';
  for (let i = 0; i < 10; i++) tx.fillRect(150 + i * 30, 140, 3, 60);
  const thinBuf = thin.toBuffer('image/png');
  eq('a light logo prints as it is', (await makeMark(thinBuf)).mark.png.equals((await makeMark(thinBuf, RAW)).mark.png), true);

  eq('a photograph is refused', (await makeMark(photo())).why, 'no-plain-field');
  eq('a field with nothing on it is refused', (await makeMark(logo({ ink: '#ffffff' }))).why, 'no-ink');
  const block = C.createCanvas(600, 380);
  const bx = block.getContext('2d');
  bx.fillStyle = '#ffffff'; bx.fillRect(0, 0, 600, 380); bx.fillStyle = '#111111'; bx.fillRect(150, 140, 300, 60);
  eq('a solid block is refused', (await makeMark(block.toBuffer('image/png'))).why, 'solid');

  // ── the route ──
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fg-venue-logos-'));
  const directory = loadVenueDirectory({
    pokeratlas: [
      [9550, 'Wynn Las Vegas', 'Las Vegas, NV', 36.12882, -115.16551, 'guHBnXUgOsleCCqh0n44yw'],
      [9261, 'Seminole Hard Rock Hollywood', 'Hollywood, FL', 26.05, -80.21, 'hardRockKey1'],
      [9875, 'Burton Eagles Poker Room', 'Burton, MI', 42.99, -83.61, 'photoKey1234'],
      [9999, 'No Image Room', 'Nowhere, NV', 36, -115, null],
      [9998, 'Odd Key Room', 'Nowhere, NV', 36.5, -115, '../etc/passwd'],
    ],
    wsop_stops: { 'WSOPC Sample 2026': { property: 'Wynn Las Vegas' } },
  });
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(url);
    const key = url.slice(BUCKET.length);
    const body = key === 'guHBnXUgOsleCCqh0n44yw' ? logo() : key === 'photoKey1234' ? photo() : null;
    return body
      ? { ok: true, headers: { get: (h) => (h === 'content-length' ? String(body.length) : 'image/png') }, arrayBuffer: async () => body }
      : { ok: false, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
  };
  const rows = { 41: { venue: 'Some Series', property: 'Wynn Las Vegas' }, 42: { venue: 'WSOPC Sample 2026', property: null },
    43: { venue: '2026 WPT World Championship', property: 'Wynn Las Vegas' } };
  const app = express();
  mountRoutes(app, { directory: () => directory, tournamentRoom: (tid) => rows[tid] || null, dir, fetchImpl,
    roomCounts: () => new Map([['wynn las vegas', 12]]) });
  const srv = http.createServer(app).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const get = async (q) => {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/venue-logo?${q}`);
    return { status: res.status, type: res.headers.get('content-type'), cache: res.headers.get('cache-control'), body: Buffer.from(await res.arrayBuffer()) };
  };
  try {
    const a = await get('name=Wynn%20Las%20Vegas');
    eq('a room with a logo answers its mark', [a.status, a.type], [200, 'image/png']);
    ok('kept a week by the browser', /max-age=604800/.test(a.cache));
    ok('the mark is the trimmed logo', (await pixels(a.body)).w === 300);
    ok('kept on disk under the room and its image key', fs.existsSync(path.join(dir, '9550-guHBnXUgOsleCCqh0n44yw-v2.png')));
    await get('name=wynn%20las%20vegas');
    eq('asked again (any case), it is not fetched again', fetched.length, 1);
    const [x, y] = await Promise.all([get('name=Wynn%20Las%20Vegas'), get('name=Wynn%20Las%20Vegas')]);
    eq('two at once both answer', [x.status, y.status], [200, 200]);

    eq('a room the directory does not know is a 404', (await get('name=Nowhere%20Card%20Room')).status, 404);
    eq('a room with no image is a 404', (await get('name=No%20Image%20Room')).status, 404);
    eq('an image key that is not one is never fetched', [(await get('name=Odd%20Key%20Room')).status, fetched.some((u) => u.includes('passwd'))], [404, false]);

    const before = fetched.length;
    eq('a photograph is a 404', (await get('name=Burton%20Eagles%20Poker%20Room')).status, 404);
    ok('and is remembered as none', fs.readFileSync(path.join(dir, '9875-photoKey1234-v2.none'), 'utf8') === 'no-plain-field');
    await get('name=Burton%20Eagles%20Poker%20Room');
    eq('a room remembered as none is not fetched again within the week', fetched.length, before + 1);

    eq('the Schedule\'s name for a room is found through the event\'s row', (await get('name=Wynn&tid=41')).status, 200);
    eq('an unknown tournament is a 404', (await get('name=Somewhere&tid=77')).status, 404);
    eq('a tid that is not a number is ignored', (await get('name=Somewhere&tid=41;DROP')).status, 404);

    // The rooms for the hand's Room or event search: every one once, A to Z, with its town and its events in the
    // schedule, public and kept a day.
    const lr = await fetch(`http://127.0.0.1:${srv.address().port}/api/venue-rooms`);
    eq('the room list', [lr.status, /max-age=86400/.test(lr.headers.get('cache-control')), (await lr.json()).rooms],
      [200, true, [['Burton Eagles Poker Room', 'Burton, MI', 0], ['No Image Room', 'Nowhere, NV', 0], ['Odd Key Room', 'Nowhere, NV', 0],
        ['Seminole Hard Rock Hollywood', 'Hollywood, FL', 0], ['Wynn Las Vegas', 'Las Vegas, NV', 12]]]);

    // A room's own lighter version (data/room-marks, its one-colour logo) over PokerAtlas's badge, never fetched.
    const hrPng = fs.readFileSync(path.join(__dirname, '..', 'data', 'room-marks', '9261.png'));
    const n0 = fetched.length;
    eq('Seminole Hard Rock Hollywood prints its own one-colour logo', (await get('name=Seminole%20Hard%20Rock%20Hollywood')).body.equals(hrPng), true);
    eq('and PokerAtlas is not asked for it', fetched.length, n0);

    // The special events' own marks (data/event-marks, scripts/build-event-marks.js), over the room's.
    const wsopPng = fs.readFileSync(path.join(__dirname, '..', 'data', 'event-marks', 'wsop.png'));
    const wptPng = fs.readFileSync(path.join(__dirname, '..', 'data', 'event-marks', 'wpt-world-championship.png'));
    eq('the series names the event: WSOP Paradise prints the WSOP mark',
      (await get('name=Horseshoe%20Las%20Vegas&series=2026%20WSOP%20Paradise')).body.equals(wsopPng), true);
    eq('the WPT World Championship prints its own over Wynn\'s',
      (await get('name=Wynn%20Las%20Vegas&series=2026%20WPT%20World%20Championship')).body.equals(wptPng), true);
    const lapc = await get('name=Wynn%20Las%20Vegas&series=2027%20WPT%20LAPC%20Championship');
    eq('another WPT stop prints the room\'s', [lapc.status, lapc.body.equals(wptPng), (await pixels(lapc.body)).w], [200, false, 300]);
    eq('a WSOP Circuit stop found by its event row prints the WSOP mark, no room needed', (await get('name=&tid=42')).body.equals(wsopPng), true);
    eq('the World Championship found by its event row', (await get('tid=43')).body.equals(wptPng), true);
    eq('which series are special events', ['2026 WPT World Championship', '2026 WSOP Paradise', '2026-27 WSOPC Cherokee-Fall',
      'WSOP Circuit Panama City 2026', 'WSOP-Circuit Playground 2026', '2026-27 WSOP International - England', 'WSOP Super Circuit LATAM 2027',
      '2027 WPT LAPC Championship', 'WPT Fall Festival 2026', 'EuroPoker Circuit', 'Wynn Millions', ''].map(eventMarkFor),
    ['wpt-world-championship', 'wsop', 'wsop', 'wsop', 'wsop', 'wsop', 'wsop', null, null, null, null, null]);
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`venue-logos: ${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
