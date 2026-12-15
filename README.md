# NYC Live Map

A live map of New York City and the central New Jersey corridor (down to Edison), built on open data: subway, buses, road speeds, traffic cameras, incidents, aircraft, ships, weather, Citi Bike and NJ Transit.

Inspired by [keithligh/hk-traffic-intelligence](https://github.com/keithligh/hk-traffic-intelligence).

## How it works

- `web/`: Vite + React + MapLibre GL, with [OpenFreeMap](https://openfreemap.org) tiles.
- `worker/`: a Cloudflare Worker (Hono) in front of every upstream API. It keeps API keys server-side, converts feeds into GeoJSON, and caches one shared copy of each feed so upstream servers see a fixed request rate however many people use the map.
- `web/src/region.ts`: the covered area. `web/src/layers.ts`: the layer list.

## Run locally

```bash
npm install
cp worker/.dev.vars.example worker/.dev.vars   # add your API keys
npm run dev:worker   # http://localhost:8787
npm run dev:web      # http://localhost:5173
```

## Subway data

Subway lines, stations and track segments in `web/public/data/` are built from the MTA's static timetable. To refresh them:

```bash
curl -L -o /tmp/subway.zip http://web.mta.info/developers/data/nyct/subway/google_transit.zip
unzip -o /tmp/subway.zip -d /tmp/subway
npm run data:subway -- /tmp/subway
```

Ferry routes, piers and timetables are built the same way from the NYC Ferry and Staten Island Ferry timetables:

```bash
curl -L -o /tmp/nycferry.zip http://nycferry.connexionz.net/rtt/public/resource/gtfs.zip
curl -L -o /tmp/siferry.zip https://www.nyc.gov/html/dot/downloads/misc/siferry-gtfs.zip
unzip -o /tmp/nycferry.zip -d /tmp/nycferry && unzip -o /tmp/siferry.zip -d /tmp/siferry
npm run data:ferry -- nf=/tmp/nycferry si=/tmp/siferry
```

NYC Ferry boats use live GPS when its feed reports them; other boats (and the Staten Island Ferry, which has no live feed) are placed along the route by timetable.

PATH lines and stations come from the PATH timetable (`curl -L -o /tmp/path.zip http://data.trilliumtransit.com/gtfs/path-nj-us/path-nj-us.zip && unzip -o /tmp/path.zip -d /tmp/path && npm run data:path -- /tmp/path`). Live arrivals come from the Port Authority's RidePATH feed, the same unofficial JSON the RidePATH app uses; it needs no key but may change without notice. PATH publishes countdowns, not positions, so each train is placed between the previous station and the one it's due at.

New Jersey roads: 511NJ has no developer API, but publishes a public RSS feed of all active NJ events with coordinates, refreshed each minute. Live speeds on NJ roads (Turnpike, Parkway, Route 1) need a TomTom key (optional; free tier); the tiles go through the Worker so the key stays secret.

LIRR and Metro-North lines and stations come from the MTA timetables (`curl -L -o /tmp/lirr.zip http://web.mta.info/developers/data/lirr/google_transit.zip && curl -L -o /tmp/mnr.zip http://web.mta.info/developers/data/mnr/google_transit.zip && unzip -o /tmp/lirr.zip -d /tmp/lirr && unzip -o /tmp/mnr.zip -d /tmp/mnr && npm run data:rail -- lirr=/tmp/lirr mnr=/tmp/mnr`). Live trains come from the MTA's LIRR and Metro-North real-time feeds (no key): trains with fresh GPS (white ring) are drawn where they are; the rest are placed along the track between their last and next stop by time.

NJ Transit rail and light rail tracks come from the NJT rail timetable (`curl -L -o /tmp/njrail.zip https://files.mobilitydatabase.org/mdb-509/latest.zip && unzip -o /tmp/njrail.zip -d /tmp/njrail && npm run data:njrail -- /tmp/njrail`), one path per line with its branches, in NJ Transit's line colours. They draw under the live trains.

NJ Transit bus routes and stops come from the NJT bus timetable (`curl -L -o /tmp/njbus.zip https://files.mobilitydatabase.org/mdb-508/latest.zip && unzip -o /tmp/njbus.zip -d /tmp/njbus && npm run data:njbus -- /tmp/njbus`). The script keeps each route's main shapes inside the map area, simplified, and every stop with the routes that serve it. Live bus GPS and stop departures come from NJ Transit's BusData API (`/api/njbus/buses`, `/api/njbus/stop/<stop number>`), using the same developer login as RailData once NJ Transit approves BusData access.

Bridge and tunnel times: no open feed publishes Port Authority crossing times (GWB, Lincoln, Holland), so the crossings layer uses NYC DOT's sensors on 10 crossings and their approaches. Holland Tunnel, Goethals, Bayonne and Outerbridge have no sensors in that feed.

Station popups group arrivals by the direction printed on each platform's signs (MTA Subway Stations dataset on data.ny.gov, fetched by the build script): "Manhattan" and "Canarsie" on the L, "Queens" and "Hudson Yards" on the 7, "Uptown" and "Downtown" on north–south lines. The MTA's "Inbound" becomes "Manhattan", "Outbound" becomes the terminal most trains that way run to, and "Last Stop" directions are hidden.

Live train positions are estimated: MTA publishes arrival times, not GPS, so each train is placed along the track between its last and next stop by time. Buses use real GPS from Bus Time.

Road speeds come from NYC DOT's Traffic Speeds dataset on NYC Open Data. It sometimes lags by hours; the panel shows how old the reading is. The feed's coordinates contain typos and truncated numbers, which the Worker filters out.

Aircraft come from [adsb.lol](https://adsb.lol) (open ADS-B data, ODbL), 45 nm around the harbour. Airport status comes from the FAA NAS Status feed for JFK, LGA, EWR and TEB. Weather comes from the National Weather Service (alerts for seven points from the Bronx to Edison; conditions at Central Park, Newark and Somerset Airport for Edison). Citi Bike comes from its public GBFS feed. NJ Transit uses the RailData API (raildata.njtransit.com, multipart POST, token cached 20 h); endpoint and field names follow the open-source [jtarrio/raildata](https://github.com/jtarrio/raildata) client and are untested until the login is set.

Ships come from Pelyr's OPEN-AIS API (free for non-commercial use): one request a minute returns every vessel in the harbour box. Buoys, beacons and implausible positions are dropped. aisstream.io is still supported as a fallback (`AISSTREAM_KEY`) but has closed new sign-ups.

## API keys (all free)

See [KEYS.md](KEYS.md) for the checklist.

| Key | Used for | Sign up |
|---|---|---|
| `MTA_BUSTIME_KEY` | Live bus positions | https://register.developer.obanyc.com/ |
| `NY511_KEY` | Incidents, roadworks, cameras | https://511ny.org/developers |
| `PELYR_KEY` | Ships | https://pelyr.com/free-ais/ |
| `NJT_USERNAME` / `NJT_PASSWORD` | NJ Transit (Phase 6) | https://developer.njtransit.com |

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

## Roadmap

- [x] Phase 0: map, layer panel, caching proxy
- [x] Phase 1: subway trains and live buses (buses need `MTA_BUSTIME_KEY`)
- [x] Phase 2: road speeds, cameras, incidents (incidents need `NY511_KEY`)
- [x] Phase 3: aircraft, ships, airport delays (ships need `AISSTREAM_KEY`)
- [x] Phase 4: weather, Citi Bike, "Right now" list, legends, phone layout, credits
- [x] Delays panel: live service alerts from MTA (subway, buses, LIRR, Metro-North), NJ Transit (rail, bus, light rail) and PATH via `/api/alerts`, LIRR trains running 5+ min late, road incidents, airport delays and weather warnings, worst first, filterable by mode; planned work in effect sits in a fold below. Sources need no key: MTA `camsys/all-alerts.json`, NJ Transit advisory RSS (`advisoryAlert` 0 = live alert, 1 = planned), Port Authority PATH alerts (unofficial). Live NJ Transit alerts drop off once the train they mention has arrived.
- [x] Bridges & tunnels (NYC DOT sensors on 10 crossings) and ferries (NYC Ferry live + timetable, Staten Island Ferry timetable)
- [x] PATH trains (RidePATH arrivals, positions estimated) and NJ road events (511NJ: crashes, closures, roadworks, stadium events); optional TomTom flow tiles for speeds on every road
- [x] NJ Transit bus routes and stops (timetable); live buses and stop departures built, awaiting NJT approval
- [x] LIRR and Metro-North (MTA real-time feeds, GPS where reported, station departures)
- [~] Phase 6: Edison ⇄ Penn commute panel, hidden unless switched on (weather + subway at Penn work now; NJ Transit times and the NJ Transit train layer need `NJT_USERNAME`/`NJT_PASSWORD`). NJ Transit buses: not started; they use a separate API host (pcsdata.njtransit.com) to explore once the login works.
