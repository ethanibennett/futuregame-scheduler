// My Schedule as lines (owner, 2026-12-01: "Let's add the option to show my schedule as lines like in the bankroll
// sessions"). Bankroll's line (ResultCardParts.jsx ResultLine, .tr-line in tracking-cards.css) under each day's date
// pill: the start time where the line's date goes, a bar in the room's strip colour, the event with its room muted,
// the buy-in in the title face. A Travel Day reads its departure, then "-> arrival" where a room goes; a Day Off
// "All day". The choice of Cards or Lines is kept on the device.
import React from 'react';
import { getVenueBrandColor, currencySymbol, isTbd } from '../utils/utils.js';
import { timesOf } from '../utils/travel-details.js';
import { stripOf, barKeys } from './ResultCardParts.jsx';
import './analytics.css';
import './schedule-lines.css';

const VIEW_KEY = 'myScheduleView';
export function useMineView() {
  const [view, setView] = React.useState(() => { try { return localStorage.getItem(VIEW_KEY) === 'lines' ? 'lines' : 'cards'; } catch { return 'cards'; } });
  const pick = (v) => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };
  return [view, pick];
}

/* Cards | Lines in the header's own buttons (the Travel / Day Off / Export toggles: 2r, condensed capitals), 5g each,
   the one in use lit. */
export function ScheduleViewSwitch({ view, onView, style }) {
  return (
    <div className="sched-view-switch" role="radiogroup" aria-label="Show My Schedule as" style={style}>
      {[['cards', 'Cards'], ['lines', 'Lines']].map(([k, l]) => (
        <button key={k} type="button" role="radio" aria-checked={view === k}
          className={'kind-toggle sched-hdr-toggle' + (view === k ? ' active' : '')}
          style={{ width: 'calc(var(--gu) * 5)' }} onClick={() => onView(k)}>
          <span className="kind-toggle-label">{l}</span>
        </button>
      ))}
    </div>
  );
}

/* A line can carry a short tag before its room (Social's "You too" on a friend's event you are in), and with no onOpen
   it is a plain row, not a button. */
export default function ScheduleLine({ t, past = false, selected = false, onOpen, tag = null, tagKind = '' }) {
  const personal = t.venue === 'Personal';
  const times = personal && t.event_name === 'Travel Day' ? timesOf(t.notes) : null;
  // The bar is the card's strip colour, a Personal day's included (its "PERSONAL" strip).
  const { abbr, name } = stripOf(t.venue, t.property);
  const color = abbr ? getVenueBrandColor(abbr) : 'var(--border-strong)';
  const time = personal ? (times ? times.depart : 'All day') : isTbd(t.time) ? 'TBD' : (t.time || '');
  const room = personal ? (times ? '→ ' + times.arrive : '') : name;
  const amount = personal ? '' : `${currencySymbol(t.venue, t.currency)}${Number(t.buyin || 0).toLocaleString('en-US')}`;
  const label = [time, t.event_name, room, amount].filter(Boolean).join(', ');
  return (
    <div className={'tr-line sched-line' + (past ? ' is-past' : '') + (selected ? ' is-selected' : '') + (onOpen ? '' : ' is-static')} data-tid={t.id}
      {...(onOpen ? { role: 'button', tabIndex: 0, onClick: onOpen, onKeyDown: barKeys(onOpen), 'aria-pressed': selected || undefined } : {})}
      aria-label={label + (tag ? `, ${tag}` : '')}>
      <span className="an-cell an-td an-clip sched-line-time">{time}</span>
      <i className="tr-line-bar" aria-hidden="true" style={{ background: color }} />
      <span className="an-cell an-td an-clip tr-line-game" title={t.event_name}>
        {/* The tag before the room, so a long room's ellipsis never takes it. */}
        {t.event_name}{tag ? <span className={'sched-line-tag' + (tagKind ? ' is-' + tagKind : '')}> {tag}</span> : null}
        {room ? <span className="tr-line-room"> {room}</span> : null}
      </span>
      <span className="an-cell an-td an-num tr-line-amt">{amount}</span>
    </div>
  );
}
