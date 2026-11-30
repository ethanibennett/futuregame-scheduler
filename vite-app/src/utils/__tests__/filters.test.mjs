// utils.js reads localStorage at module scope for a debug clock override; stub it so the
// module can be imported outside a browser. Nothing under test touches it.
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

// Dynamic, because a static import is hoisted above the stub above it.
const { getVenueInfo, isOnline, isWsopOnline, matchesLocation, matchesOnline, getVenueTimezone, isSeriesEvent, isBraceletEvent, isRingEvent, isWsopOnlineCircuit, shortEventNumber, describeGame, getGamePills, registerRowCurrencies, nativeCurrency, currencySymbol } =
  await import('../utils.js');

let pass = 0, fail = 0;
const eq = (label, actual, expected) => {
  if (actual === expected) { pass++; console.log('  ok   ' + label); }
  else { fail++; console.log('  FAIL ' + label + ' — expected ' + expected + ', got ' + actual); }
};
/* For assertions whose expected value is "true", where naming the condition
   reads better than comparing to a literal. */
const ok = (label, cond) => eq(label, !!cond, true);

const online = { event_name: 'NLH Online Check A', venue: 'ZZ Online Check', is_online: 1, site: 'pokerstars' };
const legacy = { event_name: 'WSOP Online bracelet', venue: 'WSOP Online' };      // predates the column
const vegas  = { event_name: 'NLH', venue: 'Horseshoe / Paris Las Vegas' };        // has coords, NV
const texas  = { event_name: 'NLH', venue: 'Texas Card House Austin' };

// the radius is centred on Las Vegas
const nearVegas = { maxDistance: '50', userLocation: { lat: 36.115, lng: -115.17 } };
const regionTx  = { locationRegion: 'texas' };

console.log('isOnline');
eq('column wins', isOnline(online), true);
eq('legacy venue name still recognised', isOnline(legacy), true);
eq('a live venue is not online', isOnline(vegas), false);
eq('undefined is not online', isOnline(undefined), false);

console.log('matchesLocation — online abstains');
eq('online passes a 50mi radius', matchesLocation(online, nearVegas), true);
eq('online passes a region filter', matchesLocation(online, regionTx), true);
eq('legacy online passes too', matchesLocation(legacy, nearVegas), true);
eq('a Vegas venue passes near Vegas', matchesLocation(vegas, nearVegas), true);
eq('a Vegas venue FAILS the Texas region', matchesLocation(vegas, regionTx), false);

console.log('matchesLocation — uncurated feed series resolve through their property');
// The feed names its "venue" after the SERIES; without a curated VENUE_MAP row the venue string
// resolves no coordinates, and both location filters silently hid the whole series (110 of 194
// feed venues on 2026-09-21, including Big Stax XL and the 2026 RRPO). The row's `property` —
// the hosting room — is the stable key: curated longNames bind it to an abbr, and never-curated
// rooms get an exact-name VENUE_COORDS row.
const rrpo = { venue: '2026 Rock ‘n’ Roll Poker Open', property: 'Seminole Hard Rock Hollywood' };
const bigStax = { venue: 'Big Stax XL', property: 'Parx Casino' };
const pinktober = { venue: '2026 Pinktober Poker Open', property: 'Seminole Hard Rock Tampa' };
const nearPhilly = { maxDistance: '50', userLocation: { lat: 39.9526, lng: -75.1652 } };
eq('an uncurated FL series passes the Florida region via its property', matchesLocation(rrpo, { locationRegion: 'florida' }), true);
eq('and FAILS the Northeast region', matchesLocation(rrpo, { locationRegion: 'northeast' }), false);
eq('Big Stax XL is within 50 miles of Philadelphia', matchesLocation(bigStax, nearPhilly), true);
eq('but not within 50 miles of Vegas', matchesLocation(bigStax, nearVegas), false);
eq('Tampa does not inherit Hollywood coords: 150mi from Hollywood excludes it (they are ~190mi apart)', matchesLocation(pinktober, { maxDistance: '150', userLocation: { lat: 26.0512, lng: -80.2109 } }), false);
eq('a venue with no coords and no property is still hidden, not shown nationwide', matchesLocation({ venue: 'Fall Series' }, nearPhilly), false);

console.log('matchesLocation — several places (owner, 2026-11-26)');
// "Philadelphia + 300 miles, Las Vegas + 20 miles, Hollywood, FL + 30 miles": near ANY of them passes.
const three = {
  userLocation: { lat: 39.9526, lng: -75.1652 }, maxDistance: '300', locationLabel: 'Philadelphia',
  moreLocations: [
    { userLocation: { lat: 36.1699, lng: -115.1398 }, maxDistance: '20', locationLabel: 'Las Vegas' },
    { userLocation: { lat: 26.0112, lng: -80.1495 }, maxDistance: '30', locationLabel: 'Hollywood, Florida' },
  ],
};
eq('Parx passes on Philadelphia', matchesLocation(bigStax, three), true);
eq('the Strip passes on Las Vegas', matchesLocation(vegas, three), true);
eq('Hard Rock Hollywood passes on Hollywood', matchesLocation(rrpo, three), true);
eq('Tampa is near none of them', matchesLocation(pinktober, three), false);
const lodge = { event_name: 'NLH', venue: 'Lodge Poker Club' };                      // has coords, TX
eq('the Lodge is near none of them', matchesLocation(lodge, three), false);
eq('a region among the places counts', matchesLocation(lodge, { ...three, moreLocations: [...three.moreLocations, { locationRegion: 'texas' }] }), true);
eq('only the extra places, with no first one, still filter', matchesLocation(pinktober, { moreLocations: three.moreLocations }), false);
eq('online still abstains', matchesLocation(online, three), true);
eq('each radius is its own: Vegas at 20 mi does not reach Parx', matchesLocation(bigStax, { ...three.moreLocations[0] }), false);

console.log('matchesOnline — the toggle');
eq('shown by default (field absent)', matchesOnline(online, {}), true);
eq('shown when true', matchesOnline(online, { showOnline: true }), true);
eq('hidden when false', matchesOnline(online, { showOnline: false }), false);
eq('a live event is unaffected by the toggle', matchesOnline(vegas, { showOnline: false }), true);
eq('no filters at all', matchesOnline(online, null), true);

console.log('the combination that used to be impossible');
const radiusAndShow = { ...nearVegas, showOnline: true };
eq('radius set, online still shown', matchesLocation(online, radiusAndShow) && matchesOnline(online, radiusAndShow), true);
const radiusAndHide = { ...nearVegas, showOnline: false };
eq('radius set, online hidden by toggle', matchesLocation(online, radiusAndHide) && matchesOnline(online, radiusAndHide), false);
eq('distant live event stays hidden either way', matchesLocation(texas, radiusAndShow), false);

console.log('isWsopOnline — a bracelet is a WSOP thing, not an online thing');
const acr   = { event_name: 'OSSXL #118H - $60,000 GTD', venue: 'ACR OSS XL', is_online: 1, site: 'acr' };
const wsopO = { event_name: 'NLH Bracelet', venue: 'WSOP Online', is_online: 1, site: 'wsop_com' };
eq('an ACR event is online', isOnline(acr), true);
eq('an ACR event is NOT WSOP online', isWsopOnline(acr), false);
eq('a WSOP.com event is WSOP online', isWsopOnline(wsopO), true);
eq('legacy WSOP Online row, no site column', isWsopOnline({ venue: 'WSOP Online' }), true);

console.log('the clock label must match the emitted value');
eq('ACR series resolves to Eastern', getVenueTimezone('ACR OSS XL'), 'America/New_York');
eq('the bare site schedule too', getVenueTimezone('ACR Schedule'), 'America/New_York');
eq('GGPoker likewise', getVenueTimezone('GGPoker Bounty Hunters'), 'America/New_York');
eq('PokerStars .com series resolve to Eastern', getVenueTimezone('PokerStars WCOOP 2026'), 'America/New_York');
eq('and the FanDuel room too', getVenueTimezone('PokerStars on FanDuel September Dynasty Series 2026'), 'America/New_York');
eq('a live venue is untouched by the prefix rule', getVenueTimezone('Horseshoe / Paris Las Vegas'), 'America/Los_Angeles');


const sites = await import('../online-sites.js');
const { siteAvailability, isSiteAvailable, stateCodeFrom, ONLINE_SITES } = sites;

console.log('availability — three models, and "unknown" is a real answer');
eq('WSOP.com in Nevada', siteAvailability('wsop_com', 'NV').status, 'yes');
eq('PokerStars on FanDuel in Pennsylvania', siteAvailability('pokerstars', 'PA').status, 'yes');
eq('PokerStars .com is unavailable in every US state (geo-blocked)', siteAvailability('pokerstars_com', 'PA').status, 'no');
eq('WSOP.com in Texas', siteAvailability('wsop_com', 'TX').status, 'no');
eq('BetMGM in Nevada is not licensed', siteAvailability('betmgm', 'NV').status, 'no');
eq('PokerStars/FanDuel in Michigan', siteAvailability('pokerstars', 'MI').status, 'yes');
eq('ClubWPT Gold is national by default', siteAvailability('clubwpt_gold', 'TX').status, 'yes');
eq('ClubWPT Gold withdrew from Michigan', siteAvailability('clubwpt_gold', 'MI').status, 'no');
// Arizona was missing from the list #242 shipped, which came from a review site
// rather than the operator. It is the regression test for taking a state list
// from the wrong kind of source.
eq('ClubWPT Gold is out of Arizona too', siteAvailability('clubwpt_gold', 'AZ').status, 'no');
eq('and all eight are blocked', ['AZ','CT','LA','MI','MT','NJ','TN','WA']
   .every(st => siteAvailability('clubwpt_gold', st).status === 'no'), true);
eq('ClubWPT Gold is limited in California', siteAvailability('clubwpt_gold', 'CA').status, 'limited');
ok('and says why', /Game Days/.test(siteAvailability('clubwpt_gold', 'CA').note || ''));
/* An offshore site that publishes NOTHING per-state is unknown — answering 'no'
   would be our claim, not theirs, and 'yes' would assert availability we cannot
   support. That is Phenom. It is NOT ACR, whose own EULA names the states it
   excludes, and not GGPoker, which does not serve the US at all. This assertion
   used to read "ACR is unknown everywhere", which was the bug: it treated
   "offshore" as a synonym for "no information" when two of the three offshore
   rooms publish plenty. */
eq('Phenom publishes nothing per-state', siteAvailability('phenom', 'PA').status, 'unknown');
eq('and ACR without a state is unanswerable', siteAvailability('acr', null).status, 'unknown');
eq('no jurisdiction set', siteAvailability('wsop_com', null).status, 'unknown');
eq('a junk state code', siteAvailability('wsop_com', 'ZZZ').status, 'unknown');
eq('a site we do not know', siteAvailability('nope', 'NV').status, 'unknown');
eq('lowercase state still resolves', siteAvailability('wsop_com', 'nv').status, 'yes');

console.log('the filter removes only what is KNOWN unavailable');
eq('known unavailable is filtered', isSiteAvailable('wsop_com', 'TX'), false);
eq('unknown is NOT filtered', isSiteAvailable('acr', 'TX'), true);
eq('limited is NOT filtered', isSiteAvailable('clubwpt_gold', 'CA'), true);

console.log('matchesOnline — the availability arm');
const acrEv = { venue: 'ACR OSS XL', is_online: 1, site: 'acr' };
const wsopEv = { venue: 'WSOP.com Schedule', is_online: 1, site: 'wsop_com' };
const live = { venue: 'Horseshoe / Paris Las Vegas' };
eq('off by default', matchesOnline(wsopEv, { jurisdiction: 'TX' }), true);
eq('on, unlicensed state, hidden', matchesOnline(wsopEv, { onlyAvailableOnline: true, jurisdiction: 'TX' }), false);
eq('on, licensed state, shown', matchesOnline(wsopEv, { onlyAvailableOnline: true, jurisdiction: 'NV' }), true);
eq('offshore survives the toggle', matchesOnline(acrEv, { onlyAvailableOnline: true, jurisdiction: 'TX' }), true);
// Without a state the toggle has nothing to test, and must abstain rather than
// filter on a blank -- which would empty the online half of the list.
eq('on but no jurisdiction abstains', matchesOnline(wsopEv, { onlyAvailableOnline: true }), true);
eq('a live event is never touched', matchesOnline(live, { onlyAvailableOnline: true, jurisdiction: 'TX' }), true);
eq('showOnline still wins', matchesOnline(acrEv, { showOnline: false, onlyAvailableOnline: true, jurisdiction: 'NV' }), false);

console.log('stateCodeFrom — Nominatim says "Nevada", the lists say "NV"');
eq('full name', stateCodeFrom('Nevada'), 'NV');
eq('case insensitive', stateCodeFrom('new jersey'), 'NJ');
eq('already a code', stateCodeFrom('PA'), 'PA');
eq('DC the long way', stateCodeFrom('District of Columbia'), 'DC');
// A wrong state produces a confidently wrong availability answer, so anything
// unrecognized is null rather than a best guess.
eq('a country is not a state', stateCodeFrom('Ontario'), null);
eq('a two-letter non-state', stateCodeFrom('ZZ'), null);
eq('empty', stateCodeFrom(''), null);

console.log('every site record is complete');
for (const [key, s] of Object.entries(ONLINE_SITES)) {
  ok(`${key}: key matches its index`, s.key === key);
  ok(`${key}: has a name, abbr and venuePrefix`, !!(s.name && s.abbr && s.venuePrefix));
  ok(`${key}: carries a verifiedOn date`, /^\d{4}-\d{2}-\d{2}$/.test(s.verifiedOn || ''));
  ok(`${key}: a regulated site names its states`, s.model !== 'regulated' || (s.states || []).length > 0);
}


console.log('offshore is not one thing — three rooms, three answers');
/* GGPoker does not accept US players AT ALL. The first version of this file
   filed it as a plain offshore site with no state data, which made the answer
   "unknown" and therefore SHOWED it: a player in Pennsylvania was told GGPoker
   was available to them. The watcher's recon said "No US access" in as many
   words; the fact existed and was not encoded. */
eq('GGPoker in Pennsylvania', siteAvailability('ggpoker', 'PA').status, 'no');
eq('GGPoker in Nevada', siteAvailability('ggpoker', 'NV').status, 'no');
eq('GGPoker with no state set is still no', siteAvailability('ggpoker', null).status, 'no');
ok('and it says why', /United States/.test(siteAvailability('ggpoker', 'PA').note || ''));

// ACR DOES serve the US, minus the states its own EULA §1.4 excludes.
eq('ACR in Pennsylvania', siteAvailability('acr', 'PA').status, 'yes');
eq('ACR in Texas', siteAvailability('acr', 'TX').status, 'yes');
eq('ACR in Nevada is excluded', siteAvailability('acr', 'NV').status, 'no');
eq('and in New Jersey', siteAvailability('acr', 'NJ').status, 'no');
eq('and in Michigan', siteAvailability('acr', 'MI').status, 'no');
ok('all nine excluded states', ['WA','KY','DE','LA','MD','MI','MS','NV','NJ']
   .every(st => siteAvailability('acr', st).status === 'no'));
eq('but without a state, ACR is unanswerable', siteAvailability('acr', null).status, 'unknown');

// Phenom publishes nothing per-state, so it stays genuinely unknown.
eq('Phenom is still unknown', siteAvailability('phenom', 'PA').status, 'unknown');
eq('and is therefore not filtered out', isSiteAvailable('phenom', 'PA'), true);

console.log('the toggle, from Pennsylvania');
const ggEv  = { venue: 'GGPoker Schedule', is_online: 1, site: 'ggpoker', buyin: 500 };
const acrEv2 = { venue: 'ACR OSS XL', is_online: 1, site: 'acr', buyin: 66 };
const phEv  = { venue: 'Phenom Schedule', is_online: 1, site: 'phenom', buyin: 100 };
const paOn = { onlyAvailableOnline: true, jurisdiction: 'PA' };
eq('GGPoker is hidden in PA', matchesOnline(ggEv, paOn), false);
eq('ACR is shown in PA', matchesOnline(acrEv2, paOn), true);
eq('Phenom is shown in PA', matchesOnline(phEv, paOn), true);
// From Nevada the answer flips for ACR and stays put for GGPoker.
const nvOn = { onlyAvailableOnline: true, jurisdiction: 'NV' };
eq('ACR is hidden in NV', matchesOnline(acrEv2, nvOn), false);
eq('GGPoker is hidden in NV too', matchesOnline(ggEv, nvOn), false);
eq('with the toggle off, GGPoker is back', matchesOnline(ggEv, { jurisdiction: 'PA' }), true);

console.log('isSeriesEvent reads the emitter naming convention');
eq('a series venue', isSeriesEvent({ venue: 'ACR OSS XL', is_online: 1, site: 'acr' }), true);
eq('the standing schedule is not a series', isSeriesEvent({ venue: 'GGPoker Schedule', is_online: 1, site: 'ggpoker' }), false);
eq('a monthly circuit is', isSeriesEvent({ venue: 'WSOP.com September 2026 Online Circuit', is_online: 1, site: 'wsop_com' }), true);
// A live venue is not answered by this at all.
eq('a live event is not an online series', isSeriesEvent({ venue: 'Horseshoe / Paris Las Vegas' }), false);

console.log('per-site rules — a floor that fits the room');
const rules = f => ({ siteRules: f });
eq('no rules means no restriction', matchesOnline(acrEv2, rules({})), true);
eq('a floor the event clears', matchesOnline(ggEv, rules({ ggpoker: { minBuyin: 200 } })), true);
eq('a floor it does not', matchesOnline(acrEv2, rules({ acr: { minBuyin: 200 } })), false);
// The rule is per SITE: a floor on one room must not touch another.
eq('another room is untouched', matchesOnline(phEv, rules({ acr: { minBuyin: 200 } })), true);
eq('a zero floor is no floor', matchesOnline(acrEv2, rules({ acr: { minBuyin: 0 } })), true);
eq('a blank floor is no floor', matchesOnline(acrEv2, rules({ acr: { minBuyin: '' } })), true);
eq('series only, on a series event', matchesOnline(acrEv2, rules({ acr: { seriesOnly: true } })), true);
eq('series only, on the daily schedule', matchesOnline(ggEv, rules({ ggpoker: { seriesOnly: true } })), false);
// Both at once, and the floor is what fails.
eq('both rules, floor fails', matchesOnline(acrEv2, rules({ acr: { seriesOnly: true, minBuyin: 200 } })), false);
eq('a live event ignores site rules entirely', matchesOnline(vegas, rules({ acr: { minBuyin: 99999 } })), true);


console.log('a ring is not a bracelet');
/* WSOP.com runs TWO trophy series under one site key: the annual Online
   Bracelet series and a monthly Online CIRCUIT series that awards gold RINGS.
   isBraceletEvent asked only "is this WSOP.com online", so every ring event got
   a bracelet the moment the Circuit adapter shipped. Same shape of mistake as
   the ACR bracelet bug in #241 — an over-broad predicate answering a narrower
   question. These rows are copied from the live database. */
const ring = { venue: 'WSOP.com September 2026 Online Circuit', event_name: 'NLH 6-Max',
               event_number: 'WSOP_COM-circuit-202609-3-20260914', category: null,
               is_satellite: 0, is_restart: 0, is_online: 1, site: 'wsop_com' };
const braceletOnline = { venue: 'WSOP.com 2026 Online Bracelet', event_name: "NL Hold'Em Kick Off",
               event_number: 'WSOP_COM-202601-20260530', category: null,
               is_satellite: 0, is_restart: 0, is_online: 1, site: 'wsop_com' };

eq('the circuit series is recognised', isWsopOnlineCircuit(ring), true);
eq('the bracelet series is not', isWsopOnlineCircuit(braceletOnline), false);
eq('and a live venue is not', isWsopOnlineCircuit({ venue: 'Horseshoe / Paris Las Vegas' }), false);

eq('a ring event gets NO bracelet', isBraceletEvent(ring), false);
eq('a ring event gets a RING', isRingEvent(ring), true);
eq('an online bracelet event still gets a bracelet', isBraceletEvent(braceletOnline), true);
eq('and NOT a ring', isRingEvent(braceletOnline), false);

// The exclusions that apply to every trophy event still apply to these.
eq('a circuit satellite is not a ring', isRingEvent({ ...ring, is_satellite: 1 }), false);
eq('a circuit side event is not a ring', isRingEvent({ ...ring, category: 'side' }), false);
eq('nor is one that says so in the name',
   isRingEvent({ ...ring, event_name: 'NLH Side Event - Nightly' }), false);
// A live WSOPC stop must keep working exactly as before.
eq('a live circuit stop still gets a ring',
   isRingEvent({ venue: 'Turning Stone Casino', event_name: 'NLH Monster Stack',
                 event_number: '12', category: null, is_satellite: 0 }), true);

console.log('WSOPC always rings, never a bracelet');
/* The January WSOPC Horseshoe Las Vegas stop showed bracelets and no rings (owner,
   2026-11-27): the ring test read getVenueInfo(venue).longName, which is the ROOM's name
   ("Horseshoe Las Vegas") once any card has asked with the row's property, and the
   bracelet test admitted any venue containing "horseshoe". Asked in that order here. */
const hsLv = { venue: 'WSOPC Horseshoe Las Vegas 2027', property: 'Horseshoe Las Vegas', event_name: 'PLO',
               event_number: '2-x-20270101', category: null, is_satellite: 0, is_restart: 0 };
getVenueInfo(hsLv.venue, hsLv.property);
eq('the strip has learned the room', getVenueInfo(hsLv.venue).longName.startsWith('WSOPC'), false);
eq('a WSOPC Horseshoe event is not a bracelet', isBraceletEvent(hsLv), false);
eq('it is a ring', isRingEvent(hsLv), true);
eq('its side event is not', isRingEvent({ ...hsLv, event_name: 'NLH Side Event - Nightly' }), false);
for (const venue of ['WSOP Circuit Harrah\'s Cherokee 2026', '2026-27 WSOP International Circuit Italy',
                     'WSOP Super Circuit LATAM 2027', 'WSOP-Circuit Playground 2026', '2026-27 WSOPC Cherokee-Fall']) {
  const t = { venue, property: 'Somewhere', event_name: 'NLH', event_number: '5-x-20270105', category: null };
  getVenueInfo(venue, t.property);
  eq(`${venue}: a ring`, isRingEvent(t), true);
  eq(`${venue}: no bracelet`, isBraceletEvent(t), false);
}
for (const venue of ['EuroPoker Circuit - Pornic', 'AJPC Samurai Circuit - Incheon 2026 III.']) {
  eq(`${venue}: another tour's circuit is no ring`, isRingEvent({ venue, event_name: 'NLH', event_number: '3' }), false);
}
console.log('WSOP Paradise: its own strip, a bracelet for each numbered event');
/* Owner, 2026-11-28: "The baha mar WSOP series should be labeled WSOP paradise and should have bracelet icons where
   applicable". Its strip said "Baha Mar" (derived from the room) and no event had a bracelet. */
for (const venue of ['2026 WSOP Paradise', '2026 WSOP Paradise 2026', '2027 WSOP Paradise']) {
  getVenueInfo(venue, 'Baha Mar Casino');
  eq(`${venue}: labelled WSOP Paradise, not the room`, getVenueInfo(venue).longName, 'WSOP Paradise');
  const ev = { venue, property: 'Baha Mar Casino', event_name: 'NLH Caribbean Colossus', event_number: '15-298859-20261214', category: null, is_satellite: 0, is_restart: 0 };
  eq(`${venue}: a numbered event is a bracelet`, isBraceletEvent(ev), true);
  eq(`${venue}: Event #1, the Circuit Championship Mystery Bounty, is a bracelet too`, isBraceletEvent({ ...ev, event_name: 'WSOP Circuit Championship Mystery Bounty - Flight A', event_number: '1A-298718-20261202' }), true);
  eq(`${venue}: its Day 2 is not`, isBraceletEvent({ ...ev, is_restart: 1 }), false);
  eq(`${venue}: a side event (no number) is not`, isBraceletEvent({ ...ev, event_name: '$600 Daily Deepstack NLH', event_number: '' }), false);
  eq(`${venue}: a satellite is not`, isBraceletEvent({ ...ev, event_name: 'Satellite to Super Main Event', is_satellite: 1 }), false);
  eq(`${venue}: and none is a ring`, isRingEvent(ev), false);
}
eq('the summer series keeps its bracelets', isBraceletEvent({ venue: 'Horseshoe / Paris Las Vegas', event_name: 'NLH', event_number: '17' }), true);
eq('Horseshoe Bossier City is no bracelet venue',
   isBraceletEvent({ venue: "Southern Poker Horseshoe Holiday Hold'em Series", event_name: 'NLH', event_number: '4' }), false);
eq('nor is a club in Paris, France',
   isBraceletEvent({ venue: 'TexaPoker Series - Paris (Partouche Pasino Club)', event_name: 'NLH', event_number: '4' }), false);


console.log('a room switched off is off');
eq('hidden hides the room', matchesOnline(ggEv, rules({ ggpoker: { hidden: true } })), false);
eq('and leaves other rooms alone', matchesOnline(acrEv2, rules({ ggpoker: { hidden: true } })), true);
eq('hidden:false is not hidden', matchesOnline(ggEv, rules({ ggpoker: { hidden: false } })), true);
/* Off beats the refinements: a floor or a series switch narrows what you see
   WITHIN a room you still want, so they cannot resurrect one you turned off. */
eq('off beats a floor the event clears',
   matchesOnline(ggEv, rules({ ggpoker: { hidden: true, minBuyin: 1 } })), false);
eq('off beats series-only on a series event',
   matchesOnline(acrEv2, rules({ acr: { hidden: true, seriesOnly: true } })), false);
// Turning every room off empties the online half and touches nothing live.
const allOff = rules({ acr: { hidden: true }, ggpoker: { hidden: true }, phenom: { hidden: true } });
eq('every online room off', [ggEv, acrEv2, phEv].every(e => matchesOnline(e, allOff) === false), true);
eq('a live event is still shown', matchesOnline(vegas, allOff), true);


console.log('the event-number pill shows a number, or nothing');
/* Both feeds build event_number as "<base>-<id>-<YYYYMMDD>" — the id and date
   exist only to make it unique per instance, because multi-flight events share
   an event number AND a tournament id and differ only by date. Only `base` is
   the event number, and mtt-series-watcher writes the literal 'PA' as the base
   WHEN POKERATLAS PUBLISHED NO NUMBER. */
eq('a real PokerAtlas number', shortEventNumber('27-281793-20260730'), '27');
eq('a leading-zero number', shortEventNumber('03-296705-20261001'), '03');
/* "PA-283635-…" does NOT mean event 283635 — it means this event has no number
   and 283635 is an internal tournament id. Rendering it would invent an event
   number out of a database key. */
eq('no number published', shortEventNumber('PA-283635-20260816'), null);
// Combined-flight rows carry the list of events they cover; the list IS useful.
eq('a multi-event row', shortEventNumber('2, 6, 8, 10-293208-20260914'), '2, 6, 8, 10');

/* Online rooms mostly do not number their events, and the ids are constructed.
   The first-dash-segment rule this replaced turned them into "#bounty",
   "#daily" and "#WSOP_COM". */
eq('ACR publishes a tournament id, not an event number', shortEventNumber('ACR-35922782-20260914'), null);
eq('GGPoker numbers nothing', shortEventNumber('GGPOKER-bounty-hunters-0230-x-20260915'), null);
eq('nor does Phenom', shortEventNumber('PHENOM-daily-2045-8-game-mix-20260914'), null);
eq('nor the WSOP bracelet id', shortEventNumber('WSOP_COM-202601-20260530'), null);
/* The one constructed id that DOES carry a real number: the online Circuit,
   whose events are "Event #1".."#12". */
eq('the online Circuit event number', shortEventNumber('WSOP_COM-circuit-202609-3-20260914'), '3');
eq('and a two-digit one', shortEventNumber('WSOP_COM-circuit-202609-12-20260923'), '12');

eq('a bare number is itself', shortEventNumber('12'), '12');
eq('a flight suffix survives', shortEventNumber('12H'), '12H');
eq('empty', shortEventNumber(''), null);
eq('null', shortEventNumber(null), null);
eq('undefined', shortEventNumber(undefined), null);

/* Every title below is a real row (scratch copy of the live DB, 2026-10-08). */
console.log('describeGame');
const dg = (v, n) => { const d = describeGame(v, n); return d ? `${d.label} [${d.games.length}]` : null; };
eq('a single game', dg('PLO', 'PLO Bounty'), 'PLO [0]');
eq('a single game keeps its short name', dg('NL 2-7 Single Draw', '2-7 NL Single Draw PKO'), 'NL 2-7 SD [0]');
eq('HORSE by variant', dg('HORSE', 'HORSE Championship - Day 1'), 'HORSE [5]');
eq('9-Game by variant', dg('9-Game Mix', '9 Game Mix'), '9-Game Mix [9]');
eq('8-Game by variant', dg('8-Game Mix', '8-Game Mixed'), '8-Game Mix [8]');
eq('10-Game by variant', dg('10-Game Mix', '10 -Game Mix'), '10-Game Mix [10]');
eq("Dealer's Choice by variant", dg("Dealer's Choice", "Dealer's Choice"), "Dealer's Choice [21]");
eq('9-Game named only by the title', dg('Mixed', '9-Game Mixed Championship'), '9-Game Mix [9]');
eq('8-Game after "Mixed", with a stage', dg('Mixed', 'Mixed 8-Game Championship High Roller - Final'), '8-Game Mix [8]');
eq('"Mixed 10-Game Mix"', dg('Mixed', 'Mixed 10-Game Mix'), '10-Game Mix [10]');
{
  // A title that splits on its slash lists only the games, not the words before or after them (owner, 2026-11-30).
  const gamesOf = (v, n) => (describeGame(v, n) || { games: [] }).games.join(',');
  eq('"High Roller PLO/NLH": PLO and NLH', gamesOf('Mixed', 'High Roller PLO/NLH'), 'PLO,NLH');
  eq('with a buy-in and a variant naming the pair', gamesOf('PLO/NLH', '$25,000 High Roller PLO/NLH'), 'PLO,NLH');
  eq('a word after the last game goes too', gamesOf('Mixed', 'NLH/PLO High Roller'), 'NLH,PLO');
  eq('a game written out in full keeps its pill', gamesOf('Mixed', "Mixed: Limit Hold'em, 7-Card Stud"), 'LHE,Stud Hi');
}
eq('"(9-game)" in parentheses', dg('9-Game Mix', 'The Sunday Mixer (9-game)'), '9-Game Mix [9]');
eq('a title N-game outranks a single-game variant', dg('PLO', '10 Game Mix (HORSE-NLH-PLO-Limit 2-7 Triple Draw-Badugi-A5)'), '10-Game Mix [10]');
eq('an N-game mix the map does not know keeps its name', dg('2-7 Triple Draw', '2-7 Triple Draw 5-Game Draw Mix'), '5-Game Mix [0]');
eq('dotted TORSE under Mixed', dg('Mixed', 'T.O.R.S.E.'), 'TORSE [5]');
eq('H.O.R.S.E without the last dot', dg('Mixed', 'H.O.R.S.E'), 'HORSE [5]');
eq('TORSE named in a flight suffix', dg('Mixed', 'Mixed Game Championship - Flight B (TORSE)'), 'TORSE [5]');
eq('"Mixed Toe" in any case', dg('Mixed', 'Mixed Toe'), 'TOE [3]');
eq('Big Bet Mixed Dealers Choice', dg('Mixed', 'Big Bet Mixed Dealers Choice'), "Big Bet Dealer's Choice [7]");
eq('Mixed Triple Draw with its list', dg('Mixed', 'Mixed Triple Draw (2-7, A-5, Badugi)'), 'Mixed Triple Draw [3]');
eq('Mixed PLO named with slashes', dg('Mixed', 'Mixed PLO / PLO8 / Big O'), 'Mixed PLO [3]');
eq('Poker Players Championship', dg('Mixed', '$50,000 Poker Players Championship - Day 1'), 'Poker Players Championship [10]');
eq('a listed mix with no name', dg('Mixed', 'Mixed Dramaha (High, 2-7, Badugi)'), 'Mixed [3]');
eq('a slash variant lists its games', dg('NLH/PLO', 'NLH / PLO'), 'NLH/PLO [2]');
eq('an unspelled mix keeps its own name', dg('Fun Mix', 'Fun Mix'), 'Fun Mix [0]');
eq('an unnamed mix is "Mixed", not a slice of the title', dg('Mixed', 'Mixed Wynn Mix Championship'), 'Mixed [0]');
eq('the word "toe" inside another word is not TOE', dg('Mixed', 'Tiptoe Classic'), 'Mixed [0]');
eq('no variant and a plain title', dg('', 'Main Event'), null);
eq('a title naming a mix outranks a single-game variant', dg('2-7 Triple Draw', 'Mixed Triple Draw (A-5, 2-7, Badugi)'), 'Mixed Triple Draw [3]');
eq('a title listing a mix outranks a single-game variant', dg('2-7 Triple Draw', 'Mix Triple Draw (A-5, Badugi, 2-7)'), 'Mixed [3]');
eq('a "mixed" format is not a mix', dg('NLH', 'Mixed-Max NLH'), 'NLH [0]');
eq('a mixed title that names no games keeps the variant', dg('2-7 Triple Draw', 'Mixed Game Championship - Flight C (Limit Triple Draw)'), '2-7 TD [0]');
eq('getGamePills: a mix gives its games', getGamePills('Mixed', '9-Game Mixed Championship').join(','), 'NLH,PLO,2-7 TD,LHE,O8,Razz,Stud Hi,Stud 8,NL 2-7 SD');
eq('getGamePills: a single game gives itself', getGamePills('2-7 Triple Draw', 'x').join(','), '2-7 TD');
eq('getGamePills: an unspelled mix gives its name', getGamePills('Circus Mix', 'Super Circus Mix').join(','), 'Circus Mix');
eq('getGamePills: no variant', getGamePills('', 'Main Event').length, 0);
/* A structure sheet's list (the feed's mix_games): the event's own games, in its tables' order (owner, 2026-11-21). */
const WYNN_NINE = ['Stud Hi', '2-7 TD', 'O8', 'Razz', 'Big O', 'Badugi', 'LHE', 'Stud 8', 'PLO'];
const dgm = (v, n, m) => { const d = describeGame(v, n, m); return d ? `${d.label} [${d.games.join(',')}]` : null; };
eq('a sheet names an unnamed mix\'s games', dgm('Mixed', 'Mixed Wynn Championship', WYNN_NINE), `Mixed [${WYNN_NINE.join(',')}]`);
eq('as the stored JSON text too', dgm('Mixed', 'Mixed Wynn Championship', JSON.stringify(WYNN_NINE)), `Mixed [${WYNN_NINE.join(',')}]`);
eq('a TORSE filed under HORSE takes its sheet\'s games and the title\'s name', dgm('HORSE', 'TORSE Championship', ['2-7 TD', 'O8', 'Razz', 'Stud Hi', 'Stud 8']), 'TORSE [2-7 TD,O8,Razz,Stud Hi,Stud 8]');
eq('the sheet\'s order wins over the map\'s', dgm('HORSE', 'HORSE', ['O8', 'LHE', 'Razz', 'Stud Hi', 'Stud 8']), 'HORSE [O8,LHE,Razz,Stud Hi,Stud 8]');
eq('a list of one is no list', dgm('Mixed', 'Mixed Wynn Championship', ['PLO']), 'Mixed []');
eq('bad JSON is no list', dgm('Mixed', 'Mixed Wynn Championship', '[nope'), 'Mixed []');
eq('getGamePills: a sheet\'s games', getGamePills('Mixed', 'Mixed Wynn Championship', WYNN_NINE).join(','), WYNN_NINE.join(','));

console.log('currency — feed rows declare it; amounts are in the room\'s own units');
// Before the column every uncurated venue fell to USD: Middelkerke's €550 Knockout read "$550".
eq('an undeclared venue is dollars', nativeCurrency('2026-27 WSOP International Circuit Belgium'), 'USD');
registerRowCurrencies([
  { venue: '2026-27 WSOP International Circuit Belgium', currency: 'EUR' },
  { venue: '2026-27 WSOP International Circuit Liechtenstein', currency: 'CHF' },
  { venue: 'APPT Manila 2026', currency: 'PHP' },
  { venue: 'Borgata Poker Open', currency: null },
]);
eq('a declared euro venue', nativeCurrency('2026-27 WSOP International Circuit Belgium'), 'EUR');
eq('and its symbol', currencySymbol('2026-27 WSOP International Circuit Belgium'), '€');
eq('Liechtenstein is Swiss francs', currencySymbol('2026-27 WSOP International Circuit Liechtenstein'), 'CHF');
eq('a peso venue gets ₱, not the $ fallback', currencySymbol('APPT Manila 2026'), '₱');
eq('a row declaring nothing stays dollars', nativeCurrency('Borgata Poker Open'), 'USD');
eq('the curated table still answers for its venues', nativeCurrency('Irish Poker Open'), 'EUR');
// A series can mix currencies: APT Taipei prices its Natural8 Cup events in USD beside TWD ones.
registerRowCurrencies([
  { venue: 'APT Championship, Taipei 2026', currency: 'TWD' },
  { venue: 'APT Championship, Taipei 2026', currency: 'USD' },
  { venue: 'APT Championship, Taipei 2026', currency: 'TWD' },
]);
eq('a mixed series answers its majority currency at venue level', nativeCurrency('APT Championship, Taipei 2026'), 'TWD');
eq('a row\'s own currency wins over the venue\'s', currencySymbol('APT Championship, Taipei 2026', 'USD'), '$');
eq('and the majority shows where only the venue is known', currencySymbol('APT Championship, Taipei 2026'), 'NT$');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
