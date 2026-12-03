/*
 * The hand's Room or event row in the replayer's setup (owner, 2026-12-02: "Room/event row in the setup screen"):
 * what a hand was played at, which the felt prints as the room's (or the special event's) logo beside the wordmark
 * (utils/venue-logo.js) and a share link carries. The row offers the player's own events from My Schedule and every
 * PokerAtlas room (GET /api/venue-rooms), and writes the same `hand.event` Tags and event > Played in writes.
 */
import { getVenueInfo, normaliseDate, parseTournamentTime } from './utils.js';

/* A My Schedule event as the hand's event: what the felt and a link read (property is PokerAtlas's own name). */
export function eventOfTournament(t) {
  return {
    tournamentId: t.id,
    title: t.event_name,
    venue: t.venue,
    room: getVenueInfo(t.venue, t.property).longName || t.property || t.venue,
    ...(t.property ? { property: t.property } : {}),
    date: normaliseDate(t.date),
  };
}

/* A room alone (a cash game, or an event that is not on My Schedule). */
export const eventOfRoom = (name) => ({ room: name, property: name });

/* What the row shows for the hand's event. */
export function eventLabel(ev) {
  if (!ev || typeof ev !== 'object') return '';
  const room = String(ev.room || ev.property || '').trim();
  const title = String(ev.title || '').trim();
  return title ? (room ? `${title} · ${room}` : title) : room;
}

const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim();

/* How well a text answers the query: 0 it starts with it, 1 a word does, 2 it holds it, null not at all. */
function score(text, q) {
  const t = norm(text);
  if (!q || !t) return null;
  if (t.startsWith(q)) return 0;
  if ((' ' + t).includes(' ' + q)) return 1;
  if (t.includes(q)) return 2;
  return null;
}

/*
 * Where a typed or said hand was played, as quick add's reader heard it ("Bellagio", "the Wynn", "WSOP Main Event";
 * owner, 2026-12-03), as the hand's event: the first of the row's own offers for it (the player's events, then the
 * rooms), else the words themselves as a room. A leading "the" or "at" is not part of a name.
 */
export function placeEvent(text, { events = [], rooms = [], now = Date.now(), today = null } = {}) {
  const said = String(text || '').replace(/\s+/g, ' ').trim().replace(/^(?:(?:at|in|the)\s+)+/i, '').replace(/[.,;:!?]+$/, '').trim();
  if (!said) return null;
  const [best] = roomOffers({ query: said, events, rooms, now, today, limit: 1 });
  return best ? best.value : eventOfRoom(said);
}

/*
 * The offers under the row, at most `limit`: with nothing typed, the player's events dated today or earlier (a flight
 * of today's that has not started yet included), newest first (four); with a query, their events that match it, then
 * rooms whose name starts with it, has a word starting with it, or holds it (two letters at least), then rooms in a
 * town that matches; rooms the schedule has events at come first, most events first (a room is [name, town, events]),
 * so "hard" offers Seminole Hard Rock Hollywood before Hard Rock Tulsa. Each offer is { kind, key, label, sub, value } with value the hand's event.
 */
export function roomOffers({ query = '', events = [], rooms = [], now = Date.now(), today = null, limit = 6 } = {}) {
  const day = today || localDay(now);
  const q = norm(query);
  const started = (events || []).filter((t) => t && t.venue !== 'Personal')
    .map((t) => ({ t, d: normaliseDate(t.date) || '', ts: parseTournamentTime(t) }))
    .filter((x) => x.d && x.d <= day)
    .sort((a, b) => b.d.localeCompare(a.d) || (Number.isFinite(b.ts) ? b.ts : 0) - (Number.isFinite(a.ts) ? a.ts : 0));
  const asOffer = (t) => {
    const value = eventOfTournament(t);
    return { kind: 'event', key: 'e' + t.id, label: eventLabel(value), sub: normaliseDate(t.date), value };
  };
  if (!q) return started.slice(0, Math.min(4, limit)).map((x) => asOffer(x.t));
  const out = [];
  const evs = started.map((x) => {
    const s = [score(x.t.event_name, q), score(x.t.venue, q), score(x.t.property, q)].filter((v) => v != null);
    return s.length ? { x, s: Math.min(...s) } : null;
  }).filter(Boolean).sort((a, b) => a.s - b.s || b.x.ts - a.x.ts);
  for (const e of evs) { if (out.length >= Math.min(3, limit)) break; out.push(asOffer(e.x.t)); }
  if (q.length >= 2) {
    const ranked = [];
    for (const [name, town, events] of rooms || []) {
      let s = score(name, q);
      if (s == null) { const ts = score(town, q); if (ts != null) s = 3 + ts; }
      if (s != null) ranked.push({ name, town, s, n: Number(events) || 0 });
    }
    ranked.sort((a, b) => (b.n > 0) - (a.n > 0) || b.n - a.n || a.s - b.s || a.name.length - b.name.length || a.name.localeCompare(b.name));
    for (const r of ranked) {
      if (out.length >= limit) break;
      if (out.some((o) => o.kind === 'room' && o.label === r.name)) continue;
      out.push({ kind: 'room', key: 'r' + r.name, label: r.name, sub: r.town, value: eventOfRoom(r.name) });
    }
  }
  return out;
}
