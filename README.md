# NYC Live Map

A live map of New York City and the central New Jersey corridor down to Edison, built entirely on open data: subway, LIRR, Metro-North, PATH and NJ Transit trains, MTA and NJ Transit buses, road speeds, traffic cameras, aircraft, ferries, weather, Citi Bike and a live delays panel.

**Live site: https://nyc-live-map.nyclive.workers.dev**

![NYC Live Map: subway lines over Manhattan, with the delays panel on the left](docs/screenshot.jpg)

Inspired by [keithligh/hk-traffic-intelligence](https://github.com/keithligh/hk-traffic-intelligence). A free, non-commercial showcase.

## What's on the map

| Layer | Source | Position | Key |
|---|---|---|---|
| Subway trains | MTA GTFS-realtime | Estimated from arrival times | none |
| LIRR & Metro-North | MTA GTFS-realtime | GPS when fresh, otherwise estimated | none |
| MTA buses | MTA Bus Time (SIRI) | GPS | `MTA_BUSTIME_KEY` |
| PATH trains | RidePATH arrivals (unofficial) | Estimated from countdowns | none |
| NJ Transit trains | NJ Transit RailData and GTFS-realtime | Reported position, moved along the track between reports; otherwise estimated | `NJT_USERNAME` / `NJT_PASSWORD` |
| NJ Transit buses | NJ Transit BusData | GPS | same NJT login |
| Ferries | NYC Ferry feed; Staten Island Ferry timetable | GPS when reported, otherwise timetable | none |
| Road speeds, bridges & tunnels | NYC DOT Traffic Speeds (NYC Open Data) | Sensors | none |
| Traffic cameras | NYC DOT webcams | Still image, refreshed every 3 s while open | none |
| NJ road events | 511NJ public RSS | Reported location | none |
| Incidents & roadworks | 511NY | Reported location | `NY511_KEY` (pending) |
| Aircraft | [adsb.lol](https://adsb.lol) (ODbL) | ADS-B | none |
| Ships | Pelyr OPEN-AIS | AIS | `PELYR_KEY` (not set) |
| Airport delays | FAA NAS Status (JFK, LGA, EWR, TEB) | — | none |
| Weather | National Weather Service | — | none |
| Citi Bike | GBFS | — | none |
| Traffic flow, all roads | TomTom flow tiles | — | `TOMTOM_KEY` (optional, off in production) |

Layers whose key isn't set are greyed out (or hidden, for TomTom), so the site works with no keys at all.

The **Delays panel** collects live service alerts from the MTA (subway, buses, LIRR, Metro-North), NJ Transit (rail, bus, light rail) and PATH, plus late LIRR trains, road incidents, airport delays and weather warnings, worst first and filterable by mode. Planned work sits in a fold below. The **Edison ⇄ Penn** button shows the next NJ Transit trains each way: track, delay and expected arrival at the other end. Tap an NJ Transit train for its delay and new arrival time at the next stop (and at Edison, if it is going there).

### How accurate are train positions?

- **GPS** (MTA and NJ Transit buses, LIRR and Metro-North when fresh): drawn where the vehicle reported itself.
- **NJ Transit trains**: most report a real position about once a minute. Between reports the dot moves along the track so that it reaches the next stop at NJ Transit's expected time, and waits just short of the station until NJ Transit says the train has moved on; if no new report comes for 75 seconds the dot stops, since the train has probably slowed. A train with no recent report (dark outline) is placed from its stop times alone. Checked against the next real report on 22 Dec 2026 (77 reports), the dot was typically 0.19 miles off and within 0.47 miles nine times in ten.
- **Estimated** (subway, PATH, LIRR and Metro-North without fresh GPS): the feeds give arrival times, not positions. A train due at the next station in 2 minutes, on a hop that normally takes 3, is drawn two-thirds of the way along the real track. New data arrives every 15 seconds; between updates the dot glides at timetable speed (subway 4×/s, PATH 2×/s, rail 1×/s), then snaps to the corrected spot.

Each train's popup says which kind it is ("Live GPS", "Position reported…" or "Position estimated…").

## How it works

```
browser (web/)  ──►  Cloudflare Worker (worker/)  ──►  MTA, NJ Transit, NYC DOT, FAA, NWS, …
                     · keeps API keys server-side
                     · turns feeds into small GeoJSON
                     · caches one shared copy of each feed
```

- `web/`: Vite + React + [MapLibre GL](https://maplibre.org), with [OpenFreeMap](https://openfreemap.org) dark tiles. `web/src/layers.ts` is the layer list; `web/src/region.ts` is the covered area.
- `worker/`: a Cloudflare Worker on [Hono](https://hono.dev). It serves the built site and every `/api/*` route, so upstream servers see a fixed request rate however many people use the map.
- Static data (lines, stations, track shapes) is pre-built from agency timetables into `web/public/data/` by the scripts in `scripts/`.
- Rate-limited sources share state across Worker instances through a KV namespace (`TOKENS`): NJ Transit allows only a few new sign-in tokens a day, and the NJ Transit bus list is fetched once and shared.

## Run locally

Needs Node.js 22.19 or later (for Wrangler).

```bash
npm install
cp worker/.dev.vars.example worker/.dev.vars   # add whichever API keys you have
npm run build                                  # build the site into web/dist
npm run dev:worker                             # site and API on http://localhost:8787
```

`npm test` checks the NJ Transit position and arrival-time logic.

For frontend work with hot reload, also run `npm run dev:web` (http://localhost:5173, proxies `/api` to the Worker).

Check which keys loaded at http://localhost:8787/api/health. `worker/.dev.vars` is git-ignored: never commit keys.

## Deploy

The site runs on the Cloudflare Workers free plan.

```bash
npx wrangler login
npm run deploy          # builds web/ and deploys the Worker with the site
```

Add each API key to production once, by its exact name (Wrangler asks for the value):

```bash
npx wrangler secret put MTA_BUSTIME_KEY
```

The first deploy also needs the KV namespace for shared NJ Transit tokens: create it with `npx wrangler kv namespace create TOKENS` and put its id in `worker/wrangler.toml`.

## API keys (all free)

See [KEYS.md](KEYS.md) for the checklist and sign-up notes.

| Key | Unlocks | Status | Sign up |
|---|---|---|---|
| `MTA_BUSTIME_KEY` | Live MTA buses | ✅ live | https://register.developer.obanyc.com/ |
| `NJT_USERNAME` / `NJT_PASSWORD` | NJ Transit trains, buses, Edison commute | ✅ live | https://developer.njtransit.com |
| `NY511_KEY` | Incidents, closures, roadworks | ◐ awaiting approval | https://511ny.org/developers |
| `PELYR_KEY` | Ships in the harbour | ☐ not set | https://pelyr.com/free-ais/ |
| `TOMTOM_KEY` | Traffic flow on every road | optional, off in production | https://developer.tomtom.com |

## Refreshing timetable data

The static lines and stations rarely change. To rebuild them, download each agency's GTFS timetable, unzip it, and run its script:

| Data | Timetable | Command |
|---|---|---|
| Subway | http://web.mta.info/developers/data/nyct/subway/google_transit.zip | `npm run data:subway -- /tmp/subway` |
| LIRR & Metro-North | http://web.mta.info/developers/data/lirr/google_transit.zip, http://web.mta.info/developers/data/mnr/google_transit.zip | `npm run data:rail -- lirr=/tmp/lirr mnr=/tmp/mnr` |
| PATH | http://data.trilliumtransit.com/gtfs/path-nj-us/path-nj-us.zip | `npm run data:path -- /tmp/path` |
| NJ Transit rail | https://files.mobilitydatabase.org/mdb-509/latest.zip | `npm run data:njrail -- /tmp/njrail` (rebuild when NJ Transit changes its timetable: it also places the trains) |
| NJ Transit bus | https://files.mobilitydatabase.org/mdb-508/latest.zip | `npm run data:njbus -- /tmp/njbus` |
| Ferries | http://nycferry.connexionz.net/rtt/public/resource/gtfs.zip, https://www.nyc.gov/html/dot/downloads/misc/siferry-gtfs.zip | `npm run data:ferry -- nf=/tmp/nycferry si=/tmp/siferry` |

For example:

```bash
curl -L -o /tmp/subway.zip http://web.mta.info/developers/data/nyct/subway/google_transit.zip
unzip -o /tmp/subway.zip -d /tmp/subway
npm run data:subway -- /tmp/subway
```

## Notes on sources

- **Subway station popups** group arrivals by the direction on each platform's signs (MTA Subway Stations dataset): "Manhattan" and "Canarsie" on the L, "Uptown" and "Downtown" on north–south lines. The MTA's "Inbound" becomes "Manhattan".
- **PATH** live arrivals come from the same unofficial JSON the RidePATH app uses; it needs no key but may change without notice.
- **NJ Transit** uses the RailData, rail GTFS-realtime and BusData APIs, each with its own sign-in token. Endpoint and field names follow the open-source [jtarrio/raildata](https://github.com/jtarrio/raildata) client. BusData returns each bus several times; the Worker removes the duplicates.
- **NJ Transit train positions**: the latitude and longitude in RailData's `getVehicleData` are the train's *next station*, not the train. The map uses them only to know the next stop; real positions come from the GTFS-realtime feed. The expected time at a stop is the timetable time plus the delay, using NJ Transit's clock.
- **NJ Transit tracks** draw one path per line in NJ Transit's colours. The Meadowlands Rail Line is left out because its timetable has no real track shape.
- **Road speeds** from NYC DOT sometimes lag by hours; the panel shows each reading's age. Bad coordinates in the feed are filtered out. Holland Tunnel, Goethals, Bayonne and Outerbridge have no sensors in that feed.
- **511NJ** has no developer API, but its public RSS feed lists every active NJ event with coordinates, refreshed each minute.
- **Ships**: aisstream.io is still supported as a fallback (`AISSTREAM_KEY`) but has closed new sign-ups.
- **Icons** (planes, ships, boats) are drawn without reading back a canvas, so they still show in privacy browsers that block canvas fingerprinting.

## Data terms for a public site (checked 13 Dec 2026; not legal advice)

The site is non-commercial: no ads, no sponsorship. Every feed is fetched by the Worker and served from it, never straight from an agency's server, which is the model the MTA and NJ TRANSIT terms ask for. The footer carries the credits and the "may not be real time" notice both require.

| Source | Public display | What we must do |
|---|---|---|
| MTA feeds | Allowed from our own server | Credit MTA; say data may not be real time; don't imply endorsement or use MTA logos. Terms mention an app licence "when needed": ask MTA if it ever goes beyond a free showcase. |
| NJ TRANSIT (RailData, BusData, RSS) | Allowed from our own server | Same as MTA, plus a cap of 100,000 calls a day (caching keeps us far below). |
| Pelyr ships (free plan) | A map of positions is allowed | Non-commercial only. Show "AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0", say it may be incomplete, delayed or inaccurate and is not for navigation. Its licence forbids re-serving raw API data, so `/api/sky/ships` must stay a trimmed map feed, never a general relay. 2 requests/min: one shared fetch a minute. |
| adsb.lol aircraft | Open data (ODbL) | Credit adsb.lol. Its API repository was archived in Nov 2026 and may later need a key; the layer degrades if it stops. |
| Citi Bike (Lyft) | Broad licence for any lawful use | Don't use the Citi Bike logo. |
| NYC Open Data, NWS, FAA | Public | Credit. |
| 511NJ RSS, RidePATH, PATH alerts | Public pages, no published API terms | Credit; endpoints are unofficial and may change. |
| 511NY | Data access agreement to read on approval | Check its disclaimer wording when the key arrives. |
| TomTom flow tiles | Free plan is too small for a public site | Layer is hidden when `TOMTOM_KEY` isn't set: leave it unset in production. |

## Status

- [x] Map, layer panel, caching proxy, phone layout, credits
- [x] Subway, LIRR, Metro-North, PATH trains; MTA buses
- [x] NJ Transit trains (with track lines), buses and stops; Edison ⇄ Penn commute
- [x] Road speeds, bridges & tunnels, traffic cameras, NJ road events
- [x] Aircraft, airport delays, ferries, weather, Citi Bike
- [x] Delays panel (MTA, NJ Transit, PATH, roads, airports, weather)
- [x] Deployed on Cloudflare Workers
- [ ] Incidents & roadworks: waiting on 511NY key approval
- [ ] Ships: needs a Pelyr key, and a shared once-a-minute fetch before going live
