/* The trip each upcoming Travel Day opens (Features 5). A trip is a PLACE, not a room (owner, 2026-11-19: "Should be
   based on location, not venue. A trip to Vegas should include all events/days during that trip"): every saved event
   within TRIP_RADIUS_MILES of where the trip's first placed event is, at any room, from the Travel Day on. It ends at
   the next Travel Day (the trip home, or on to the next place: the trip runs to that day), at the first saved event
   placed further away, or at a gap of more than a week between events (owner, 2026-11-13: it had "reflected the whole
   series" and run on into the next ones, Nov 17 to Mar 25, 129 nights). A Day Off inside it does not end it; an online
   event is neither in it nor ends it. An event with no coordinates is measured by its room instead: the same room as
   the trip's is in it, and any other room is in it too, since nothing says it is elsewhere.
   The Travel Day home (the one that ends a trip) opens a trip of its own only for a series near home: two events or
   more in one place after it, restarts not counted (owner, 2026-11-19: "The trip home should only start a new trip if
   there are multiple events in a series near home"), so one event after landing is not a trip.
   Pure: dateOf (ISO day), placeOf (the room), coordsOf ({lat, lng} or null) and isOnline are passed in. */
export const TRIP_GAP_DAYS = 7;
// The Strip to Henderson or Summerlin is under 20 miles, LA's card rooms are within 25 of each other; Philadelphia to
// Atlantic City is 55, two trips.
export const TRIP_RADIUS_MILES = 40;

const dayMs = (iso) => Date.parse(iso + 'T12:00:00');
const days = (a, b) => Math.round((dayMs(b) - dayMs(a)) / 864e5);

function miles(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

const placed = (c) => !!c && Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lng));

const addDays = (iso, n) => new Date(dayMs(iso) + n * 864e5).toISOString().slice(0, 10);
const placedAt = (c) => (placed(c) ? { lat: Number(c.lat), lng: Number(c.lng) } : null);
const isTravelDay = (t) => !!t && t.venue === 'Personal' && /travel/i.test(t.event_name || '');
const playable = (t, isOnline) => !!t && t.venue !== 'Personal' && !isOnline(t);

/* Where My Schedule starts a new block (owner, 2026-11-29: "When there are a few days and a different city between
   events in my schedule, make sure there is a gap and put the first day/travel day/summary on the left side"): the
   first day of events placed more than TRIP_RADIUS_MILES from the day of events before it, BREAK_DAYS or more after
   it. Days with nothing placed on them just before it (a Travel Day out, with its trip card) go with it when they are
   nearer to it than to the events before; a Travel Day home, nearer the events it follows, stays with them. An event
   with no coordinates neither starts nor ends a block: nothing says where it is.
   dayList: [{ date, items: [tournament] }] in date order. Returns the Set of dates that start a block. */
export const BREAK_DAYS = 2;
export function tripBreaks(dayList, { coordsOf, isOnline = () => false }) {
  const out = new Set();
  let last = null; // { i, date, at } of the last day with a placed event
  (dayList || []).forEach((d, i) => {
    const ev = (d.items || []).find((t) => playable(t, isOnline) && placed(coordsOf(t)));
    if (!ev) return;
    const at = placedAt(coordsOf(ev));
    if (last && days(last.date, d.date) >= BREAK_DAYS && miles(last.at, at) > TRIP_RADIUS_MILES) {
      let start = i;
      for (let k = i - 1; k > last.i; k -= 1) {
        const pk = dayList[k];
        if ((pk.items || []).some((t) => playable(t, isOnline))) break;
        if (days(pk.date, d.date) < days(last.date, pk.date)) start = k; else break;
      }
      out.add(dayList[start].date);
    }
    last = { i, date: d.date, at };
  });
  return out;
}

/* A Travel Day after each series away from home (owner, 2026-11-29: "Also add a travel day after each series away
   from home"). A series is a run of saved events in one place (within TRIP_RADIUS_MILES of its first placed event,
   no gap over TRIP_GAP_DAYS, as a trip); it is away when that place is more than AWAY_MILES from home (the player's
   location). Each upcoming away series with no Travel Day after it, before the next series starts (or within
   TRIP_GAP_DAYS), gets one the day after its last event; a Travel Day on its last day counts when the series is longer
   than that day (on a one-day series it is the way there). Online events and Personal days are in no series.
   Returns [{ date, key, place }]: key names the series, so it is added once. */
export const AWAY_MILES = 100;
// The series in a schedule: runs of saved events in one place (within TRIP_RADIUS_MILES of the run's first placed event)
// with no gap over TRIP_GAP_DAYS; online events and Personal days are in none. [{ first, last, at, place, events }].
function staysOf(list, { dateOf, placeOf, coordsOf, isOnline }) {
  const stays = [];
  let cur = null;
  for (const e of list) {
    if (!playable(e, isOnline)) continue;
    const d = dateOf(e);
    if (!d) continue;
    const at = placedAt(coordsOf(e));
    if (cur && (days(cur.last, d) > TRIP_GAP_DAYS || (cur.at && at && miles(cur.at, at) > TRIP_RADIUS_MILES))) { stays.push(cur); cur = null; }
    if (!cur) cur = { first: d, last: d, at, place: placeOf(e), events: [e] };
    else { if (d > cur.last) cur.last = d; if (!cur.at && at) cur.at = at; cur.events.push(e); }
  }
  if (cur) stays.push(cur);
  return stays;
}

export function homeTravelDays(sorted, { home, todayIso, dateOf, placeOf, coordsOf, isOnline = () => false }) {
  const from = placedAt(home);
  if (!from) return [];
  const list = (sorted || []).filter(Boolean);
  const travel = list.filter(isTravelDay).map(dateOf).filter(Boolean);
  const stays = staysOf(list, { dateOf, placeOf, coordsOf, isOnline });
  const out = [];
  stays.forEach((s, i) => {
    if (!s.at || miles(from, s.at) <= AWAY_MILES || s.last < todayIso) return;
    const next = stays[i + 1];
    const until = next ? next.first : addDays(s.last, TRIP_GAP_DAYS);
    if (travel.some((t) => (t > s.last || (t === s.last && s.first < s.last)) && t <= until)) return;
    const date = addDays(s.last, 1);
    if (next && next.first < date) return;
    out.push({ date, key: `${s.first}|${s.last}|${s.place || ''}`, place: s.place || '' });
  });
  return out;
}

/* `home` (the player's location, optional): an upcoming series more than AWAY_MILES from it that no Travel Day opens
   still has a trip, whose card stands above its first event (owner, 2026-11-29: the Florida trip's summary belongs where
   the trip starts); it runs to a Travel Day within a week of its last event, as any trip does. The map is keyed by the
   row the card stands above (the Travel Day's id, else the first event's), and each trip's `key` names it for its
   stored lodging and travel figures ('e' and the event's id for one with no Travel Day). */
export function tripRuns(sorted, todayISO, { dateOf, placeOf, coordsOf = () => null, isOnline = () => false, home = null }) {
  const out = new Map();
  const list = (sorted || []).filter(Boolean);
  const isTravel = (t) => t.venue === 'Personal' && /travel/i.test(t.event_name || '');
  const homeward = new Set(); // Travel Days that end a trip
  for (let i = 0; i < list.length; i += 1) {
    const t = list[i];
    if (!isTravel(t)) continue;
    const start = dateOf(t);
    if (!start) continue;
    // A trip already under way shows no card, but its way home is still the way home.
    const past = start < todayISO;
    const events = [];
    let room = null, at = null, last = null, home = null, homeTravel = null;
    for (let j = i + 1; j < list.length; j += 1) {
      const u = list[j];
      if (isTravel(u)) { home = dateOf(u) || null; homeTravel = u; break; }
      if (u.venue === 'Personal' || isOnline(u)) continue;
      const d = dateOf(u);
      if (!d) continue;
      if (last && days(last, d) > TRIP_GAP_DAYS) break;
      const c = coordsOf(u);
      if (room == null) room = placeOf(u);
      else if (at && placed(c) && miles(at, c) > TRIP_RADIUS_MILES) break;
      if (!at && placed(c)) at = { lat: Number(c.lat), lng: Number(c.lng) };
      events.push(u);
      last = d;
    }
    if (!events.length) continue;
    // A Travel Day opens the trip that starts within a week of it, never the next events a month on (owner,
    // 2026-11-29: "this summary is in the wrong place": the Travel Day home on Dec 18 opened a Florida trip in January).
    if (days(start, dateOf(events[0])) > TRIP_GAP_DAYS) continue;
    if (homeward.has(t.id) && events.filter((e) => !e.is_restart).length < 2) continue;
    // The Travel Day that follows within a week is the way home (or on): the trip runs to it.
    const end = home && home >= last && days(last, home) <= TRIP_GAP_DAYS ? home : last;
    if (end !== last) homeward.add(homeTravel.id);
    if (past) continue;
    const rooms = [...new Set(events.map(placeOf).filter(Boolean))];
    const nights = Math.max(1, end === last ? days(start, end) + 1 : days(start, end));
    out.set(t.id, { key: t.id, travelDay: t, events, start, end, nights, room, rooms, homeDay: end === last ? null : end });
  }
  const from = placedAt(home);
  if (!from) return out;
  const covered = new Set();
  for (const tr of out.values()) for (const e of tr.events) covered.add(e);
  const travel = list.filter(isTravel).map((t) => dateOf(t)).filter(Boolean);
  for (const s of staysOf(list, { dateOf, placeOf, coordsOf, isOnline })) {
    if (!s.at || miles(from, s.at) <= AWAY_MILES || s.first < todayISO || s.events.some((e) => covered.has(e))) continue;
    const homeDay = travel.find((d) => (d > s.last || (d === s.last && s.first < s.last)) && days(s.last, d) <= TRIP_GAP_DAYS) || null;
    const end = homeDay || s.last;
    const nights = Math.max(1, homeDay ? days(s.first, end) : days(s.first, end) + 1);
    const rooms = [...new Set(s.events.map(placeOf).filter(Boolean))];
    const first = s.events[0];
    out.set(first.id, { key: `e${first.id}`, travelDay: null, events: s.events, start: s.first, end, nights, room: s.place, rooms, homeDay });
  }
  return out;
}
