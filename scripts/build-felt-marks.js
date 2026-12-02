#!/usr/bin/env node
'use strict';
/*
 * The replayer felt's marks that are not PokerAtlas's room logos, made once here and committed, in the form
 * lib/venue-logos.js makes a room's (makeMark: the logo's ink as alpha on white, trimmed, at most 720 x 240, line art
 * for a heavy logo and no more than its ink cap).
 *
 * The special events (owner, 2026-12-02: "Also get the WSOP logo and the Wynn WPT world championship logo for special
 * events"), into data/event-marks/<id>.png, printed over the room's for a hand from those series (EVENT_MARKS):
 *   wsop                    the World Series of Poker logo, Wikimedia Commons' render of
 *                           File:World_Series_of_Poker_logo.svg (marked public domain there, and trademarked); its
 *                           block lettering drawn as line art
 *   wpt-world-championship  the WPT World Championship / Wynn Las Vegas lockup on the left of Wynn's 2026 banner
 *                           (wynnlasvegas.com/casino/poker), its white ink only (the banner's purple ground, the card's
 *                           red and blue edges and the rules fall away), as line art
 *
 * Rooms' own lighter versions (owner, same day: "for the badge logos let's search for alternatives that use less ink
 * (the Wynn logo is basically perfect for this)"), into data/room-marks/<PokerAtlas id>.png, printed over PokerAtlas's
 * logo: a room's one-colour logo from its own site, where PokerAtlas has its full-colour badge. wsop.com,
 * worldpokertour.com and the rest offer no lighter artwork to a script (403), and no press kit is public.
 *   9261 Seminole Hard Rock Hollywood, 9470 Seminole Hard Rock Tampa: the white footer logo of casino.hardrock.com
 *        (the disc a ring, Hotel & Casino an outlined pill), where PokerAtlas has the gold-on-purple badge
 *
 * Usage (needs the network):   node scripts/build-felt-marks.js
 */
const fs = require('fs');
const path = require('path');
const { makeMark } = require('../lib/venue-logos');

const DATA = path.join(__dirname, '..', 'data');
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const HR = 'https://casino.hardrock.com';

const SOURCES = [
  { out: 'event-marks/wsop.png', ua: 'futuregame-scheduler/1.0 (felt marks)',
    url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/47/World_Series_of_Poker_logo.svg/1280px-World_Series_of_Poker_logo.svg.png' },
  { out: 'event-marks/wpt-world-championship.png',
    url: 'https://cdn.wynnresorts.com/image/upload/v1791054711/Wynn%20Las%20Vegas/Casino/Poker/Tournaments/WPT/poker-2026-world-championship-1920x602.jpg',
    opts: { crop: { x: 50, y: 110, w: 568, h: 372 }, white: true, lineArt: true } },   // the lockup, to just past its ®
  { out: 'room-marks/9261.png', url: `${HR}/hollywood/-/media/project/shrss/sga/casinos/hard-rock/hollywood/logos-and-icons/hard-rock-hollywood-logo-footer.png` },
  { out: 'room-marks/9470.png', url: `${HR}/tampa/-/media/project/shrss/sga/casinos/hard-rock/tampa/logos-and-icons/logo-footer-364x322.png` },
];

(async () => {
  for (const s of SOURCES) {
    const res = await fetch(s.url, { headers: { 'User-Agent': s.ua || BROWSER } });
    if (!res.ok) throw new Error(`${s.out}: HTTP ${res.status}`);
    const { mark, why } = await makeMark(Buffer.from(await res.arrayBuffer()), s.opts || {});
    if (!mark) throw new Error(`${s.out}: ${why}`);
    const file = path.join(DATA, s.out);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, mark.png);
    console.log(`${s.out}: ${mark.width} x ${mark.height}, ${mark.png.length} bytes`);
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
