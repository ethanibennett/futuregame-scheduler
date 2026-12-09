'use strict';
// The Table Scanner's two readings of a screenshot (POST /api/scan-table, components/TableScanner.jsx), and what is made
// of the model's answers.
//
// - A LIST: one row a player giving the table and seat, the name and (usually) the chips. A PokerStars Live seating list
//   (rank, name and flag, chips, "12-5"), or plain lines as a tournament's redraw is posted or texted (owner,
//   2026-12-09: "Let's expand the table scanner to be able to parse lists like this", of "354-1  George Antonakos  -
//   88,000"). Each player comes back with the seat as "table-seat".
// - A TABLE: WSOP Live's felt, players placed round an oval, their seats read from where they sit.
//
// The client picks the reading by the image's colours (a large share of green is the felt). A list on a green ground
// (a green message bubble) would be read as a table, so the table's prompt answers {"notTable": true} for a list and
// the server reads it again as one.

const LIST_PROMPT = `This image is a poker tournament seating list: rows of players, each giving the player's table and seat, the player's name and usually a chip count. It may be:
- a PokerStars Live seating list, in columns: a position or rank number (ignore it), the player's name with a country flag, the chip count, and the seat as "table-seat" (e.g. "12-5");
- plain lines of text, as a redraw is posted or sent in a message, e.g. "354-1  George Antonakos  -  88,000" (table 354, seat 1, 88,000 chips), "T12 S5 John Smith 30k", "Table 12, Seat 5: John Smith (30,000)";
- any other list or table of the same facts.

Extract every player row, in the order shown. For each return:
- name: the player's name only (no country, flag, rank, table or seat number)
- chips: the chip count exactly as shown (e.g. "88,000", "27K", "1.2M"), or null when the row has none
- seat: "table-seat" (e.g. "354-1"), from the row's table number and seat number however they are written. Never the rank or position number. Only a seat number with no table: that number alone (e.g. "5"). Neither: null.
- isHero: true only for the ONE row marked differently from all the others: a different background colour (green, pink, purple, blue, yellow, any colour), a highlight, or bold. When no row stands out, every row is false.

Also return "source": "pokerstars" when this is a PokerStars Live list, else "list".

Return ONLY valid JSON, no markdown. Schema:
{"source": "pokerstars"|"list", "players": [{"name": "...", "chips": "..."|null, "seat": "..."|null, "isHero": true|false}]}
Example: {"source":"list","players":[{"name":"John Smith","chips":"30,000","seat":"12-5","isHero":false},{"name":"Jane Doe","chips":"32,700","seat":"12-6","isHero":false}]}`;

// Put before the felt's prompt (server.js), so a list sent as a table says so.
const NOT_TABLE = `FIRST: if this image is NOT a table drawn on felt but a list of players in rows (a seating list, or a message or note with table-seat numbers like "354-1"), return only {"notTable": true} and nothing else.

`;

/** The format the client sends: 'wsop' is the felt; anything else ('pokerstars' from an older client, 'list', none)
 *  the list. */
const isTableFormat = (format) => format === 'wsop';

/** The JSON in a model's answer (fences stripped), or null. */
function jsonOf(text) {
  const t = String(text || '').trim();
  const body = t.includes('```') ? t.replace(/^[\s\S]*?```(?:json)?\s*/i, '').replace(/\s*```[\s\S]*$/, '').trim() : t;
  try { return JSON.parse(body); } catch (_) {}
  const start = body.search(/[[{]/);           // a sentence before the JSON
  if (start > 0) { try { return JSON.parse(body.slice(start)); } catch (_) {} }
  return null;
}

/** A seat as "table-seat" ("354-1"), a seat alone ("5"), or null, from whatever the model wrote: "354-1", "354 - 1",
 *  "T354 S1", 5. Never more than two numbers: a third is not a seat. */
function seatOf(v) {
  if (v == null) return null;
  const nums = String(v).match(/\d+/g);
  if (!nums || nums.length > 2) return null;
  const n = nums.map((x) => String(parseInt(x, 10)));
  return n.length === 2 ? `${n[0]}-${n[1]}` : n[0];
}

const cleanName = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').replace(/^[\s\-–—:|·•]+|[\s\-–—:|·•]+$/g, '').trim();
const cleanChips = (v) => {
  if (v == null) return null;
  const s = String(v).trim();
  return /\d/.test(s) ? s : null;
};

/** A list's answer ({ source, players } or a bare array) -> { kind: 'list', source, players }. A row with no name is
 *  dropped; more than one hero is no hero (the model could not tell). */
function readList(parsed) {
  const raw = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.players) ? parsed.players : []);
  const players = raw.filter((p) => p && typeof p === 'object').map((p) => ({
    name: cleanName(p.name),
    chips: cleanChips(p.chips),
    seat: seatOf(p.seat),
    isHero: p.isHero === true,
  })).filter((p) => p.name.length > 1);
  if (players.filter((p) => p.isHero).length > 1) for (const p of players) p.isHero = false;
  const source = parsed && !Array.isArray(parsed) && parsed.source === 'pokerstars' ? 'pokerstars'
    : Array.isArray(parsed) ? 'pokerstars' : 'list';   // a bare array is the old PokerStars answer
  return { kind: 'list', source, players };
}

/** The felt's answer -> { kind: 'table', tableNumber, players } (seat a number), or { notTable: true }. */
function readTable(parsed) {
  if (parsed && parsed.notTable === true) return { notTable: true };
  const obj = parsed && !Array.isArray(parsed) ? parsed : { players: Array.isArray(parsed) ? parsed : [] };
  const tableNumber = Number.isInteger(Number(obj.table)) && Number(obj.table) > 0 ? Number(obj.table) : null;
  const players = (Array.isArray(obj.players) ? obj.players : []).filter((p) => p && typeof p === 'object').map((p) => ({
    name: cleanName(p.name),
    chips: cleanChips(p.chips),
    seat: Number.isInteger(Number(p.seat)) && Number(p.seat) > 0 ? Number(p.seat) : null,
  })).filter((p) => p.name.length > 1);
  return { kind: 'table', tableNumber, players };
}

module.exports = { LIST_PROMPT, NOT_TABLE, isTableFormat, jsonOf, seatOf, readList, readTable };
