/*
 * The room's logo on the replayer's felt (owner, 2026-12-02: "we should grab them for the replayer felt"). A hand tagged
 * with its event (Tags and event > Played in) or opened from a link that names its room prints that room's logo where
 * the futurega.me wordmark sits, in the wordmark's ink. The server makes the mark from PokerAtlas's logo and answers
 * 404 for a room it has none for (lib/venue-logos.js); then the wordmark stays.
 */
import { API_URL } from './api.js';

/* The room a hand was played in: its event's PokerAtlas name where the event was picked with one, else the room as the
   Schedule named it, with the event's tournament id for the server to find the room's own name by. */
export function handRoom(hand) {
  const e = hand && hand.event;
  if (!e || typeof e !== 'object') return null;
  const name = String(e.property || e.room || '').trim().slice(0, 120);
  const tid = Number.isInteger(Number(e.tournamentId)) && Number(e.tournamentId) > 0 ? Number(e.tournamentId) : null;
  return name || tid ? { name, tid } : null;
}

export function venueLogoUrl(room) {
  if (!room) return null;
  const q = [];
  if (room.name) q.push('name=' + encodeURIComponent(room.name));
  if (room.tid) q.push('tid=' + room.tid);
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
