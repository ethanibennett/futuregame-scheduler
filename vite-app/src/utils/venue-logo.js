/*
 * The room's logo on the replayer's felt (owner, 2026-12-02: "we should grab them for the replayer felt", "Don't replace
 * the wordmark, put the logo next to it"). A hand tagged with its event (Tags and event > Played in) or opened from a
 * link that names its room prints that room's logo beside the futurega.me wordmark, in the wordmark's ink; a special
 * event (WSOP, the WPT World Championship) prints its own instead. The server makes the mark from PokerAtlas's logo
 * and answers 404 for a room it has none for (lib/venue-logos.js); then the wordmark stands alone.
 */
import { API_URL } from './api.js';

/* The room a hand was played in: its event's PokerAtlas name where the event was picked with one, else the room as the
   Schedule named it, with the event's tournament id for the server to find the room's own name by, and the series
   (the event's venue), whose own mark comes first for a special event (WSOP, the WPT World Championship). */
export function handRoom(hand) {
  const e = hand && hand.event;
  if (!e || typeof e !== 'object') return null;
  const name = String(e.property || e.room || '').trim().slice(0, 120);
  const series = String(e.venue || '').trim().slice(0, 160);
  const tid = Number.isInteger(Number(e.tournamentId)) && Number(e.tournamentId) > 0 ? Number(e.tournamentId) : null;
  return name || tid || series ? { name, tid, series } : null;
}

export function venueLogoUrl(room) {
  if (!room) return null;
  const q = [];
  if (room.name) q.push('name=' + encodeURIComponent(room.name));
  if (room.tid) q.push('tid=' + room.tid);
  if (room.series) q.push('series=' + encodeURIComponent(room.series));
  // The marks' rules (lib/venue-logos.js MARK_VERSION): a browser keeps a mark a week, so a new version asks anew.
  q.push('v=2');
  return `${API_URL}/venue-logo?${q.join('&')}`;
}

const loaded = new Map();   // url -> Promise<{ src, ar } | null>

/* The mark as a data URL (an export copies the felt into an image, where a URL to another resource would not come
   along) and its aspect ratio. Null where the room has no logo, or the request fails. */
export function loadVenueLogo(room) {
  const url = venueLogoUrl(room);
  if (!url) return Promise.resolve(null);
  if (!loaded.has(url)) {
    const job = fetch(url)
      .then((r) => (r.ok && /^image\/png/.test(r.headers.get('content-type') || '') ? r.blob() : null))
      .then((blob) => blob && new Promise((res) => {
        const fr = new FileReader();
        fr.onload = () => res(String(fr.result));
        fr.onerror = () => res(null);
        fr.readAsDataURL(blob);
      }))
      .then((src) => src && new Promise((res) => {
        const img = new Image();
        img.onload = () => res(img.naturalWidth && img.naturalHeight ? { src, ar: img.naturalWidth / img.naturalHeight } : null);
        img.onerror = () => res(null);
        img.src = src;
      }))
      .catch(() => null);
    // A failed request is not remembered: the next hand from that room asks again.
    job.then((v) => { if (!v) loaded.delete(url); });
    loaded.set(url, job);
  }
  return loaded.get(url);
}
