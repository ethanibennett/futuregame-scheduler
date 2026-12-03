import { useEffect, useMemo, useRef, useState } from 'react';
import { API_URL } from '../utils/api.js';
import { roomOffers, eventLabel, eventOfTournament } from '../utils/room-search.js';
import './room-event.css';

/*
 * The hand's Room or event row, under Format in the replayer's setup (owner, 2026-12-02: "Room/event row in the setup
 * screen"). Typing offers the player's own events from My Schedule, then every PokerAtlas room (GET /api/venue-rooms,
 * loaded the first time the field is focused); focused empty, the events that have started, newest first. A pick
 * writes the hand's `event` (utils/room-search.js), which the felt prints as the room's logo beside the wordmark and a
 * link carries. A new hand starts on the event the player is playing now, or played earlier today (`guessEvent`, the
 * game picker's best guess), and Clear empties it: `event: null`, so it is not guessed again.
 */
let roomsLoad = null;
// Also quick add's "Where was this hand played?" (QuickAddView PlaceQuestion), which offers the same.
export function loadRooms() {
  if (!roomsLoad) {
    roomsLoad = fetch(`${API_URL}/venue-rooms`).then((r) => (r.ok ? r.json() : null))
      .then((d) => (d && Array.isArray(d.rooms) ? d.rooms : []))
      .catch(() => { roomsLoad = null; return []; });
  }
  return roomsLoad;
}

export default function RoomEventField({ hand, setHand, schedule = null, guessEvent = null, isNew = false }) {
  const [query, setQueryState] = useState(null);   // null: the field shows the hand's event
  const queryRef = useRef(null);
  const setQuery = (q) => { queryRef.current = q; setQueryState(q); };
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const [rooms, setRooms] = useState([]);
  const inputRef = useRef(null);
  const blurTimer = useRef(null);
  const ev = hand && hand.event;

  // A new hand with no event yet starts on the guess; one the player cleared (null) stays cleared.
  useEffect(() => {
    if (!isNew || !guessEvent) return;
    setHand((h) => (h && h.event === undefined ? { ...h, event: eventOfTournament(guessEvent) } : h));
  }, [isNew, guessEvent && guessEvent.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const offers = useMemo(() => (open ? roomOffers({ query: query || '', events: schedule || [], rooms }) : []),
    [open, query, schedule, rooms]);

  const pick = (o) => {
    clearTimeout(blurTimer.current);
    setHand((h) => ({ ...h, event: o.value }));
    setQuery(null); setOpen(false); setHi(-1);
    if (inputRef.current) inputRef.current.blur();
  };
  const clear = () => {
    setHand((h) => ({ ...h, event: null }));
    setQuery(null); setHi(-1);
  };

  const shown = query != null ? query : eventLabel(ev);
  return (
    <div className="replayer-row entry-room-row">
      <div className="replayer-field">
        <label htmlFor="entry-room">Room or event</label>
        <div className="entry-room-input">
          <input id="entry-room" ref={inputRef} type="text" value={shown} placeholder="Search rooms and your events"
            autoComplete="off" autoCorrect="off" spellCheck={false}
            role="combobox" aria-autocomplete="list" aria-expanded={offers.length > 0} aria-controls="entry-room-offer"
            onFocus={(e) => {
              clearTimeout(blurTimer.current);
              setOpen(true); setHi(-1);
              loadRooms().then(setRooms);
              const el = e.target;
              setTimeout(() => { try { if (document.activeElement === el) el.select(); } catch { /* ignore */ } }, 0);
            }}
            onChange={(e) => { setQuery(e.target.value); setOpen(true); setHi(-1); }}
            onBlur={() => {
              clearTimeout(blurTimer.current);
              // Emptied and left: no room. Typed and left without a pick: the event stays as it was.
              blurTimer.current = setTimeout(() => {
                setOpen(false); setHi(-1);
                const q = queryRef.current;
                if (q != null && !q.trim()) setHand((h) => (h && h.event ? { ...h, event: null } : h));
                setQuery(null);
              }, 150);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); setQuery(null); setOpen(false); e.currentTarget.blur(); return; }
              if (!offers.length) return;
              if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => (h + 1) % offers.length); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => (h <= 0 ? offers.length - 1 : h - 1)); }
              else if (e.key === 'Enter' && hi >= 0 && hi < offers.length) { e.preventDefault(); pick(offers[hi]); }
            }} />
          {ev && query == null && (
            <button type="button" className="btn btn-ghost btn-sm ctl snap-g entry-room-clear" onClick={clear}
              aria-label="Clear the room or event"><span>Clear</span></button>
          )}
        </div>
      </div>
      {offers.length > 0 && (
        <div className="gto-room-offer" role="listbox" id="entry-room-offer" aria-label="Rooms and your events">
          {offers.map((o, k) => (
            <button key={o.key} type="button" role="option" aria-selected={hi === k}
              className={'gto-name-chip ctl snap-g' + (o.kind === 'event' ? ' is-event' : '') + (hi === k ? ' is-hi' : '')}
              title={o.sub ? `${o.label}, ${o.sub}` : o.label}
              onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(o)}><span>{o.label.length > 44 ? o.label.slice(0, 43).trimEnd() + '…' : o.label}</span></button>
          ))}
        </div>
      )}
    </div>
  );
}
