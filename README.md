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

Live train positions are estimated: MTA publishes arrival times, not GPS, so each train is placed along the track between its last and next stop by time. Buses use real GPS from Bus Time.

Road speeds come from NYC DOT's Traffic Speeds dataset on NYC Open Data. It sometimes lags by hours; the panel shows how old the reading is. The feed's coordinates contain typos and truncated numbers, which the Worker filters out.

Aircraft come from [adsb.lol](https://adsb.lol) (open ADS-B data, ODbL), 45 nm around the harbour. Airport status comes from the FAA NAS Status feed for JFK, LGA, EWR and TEB. Ships come from the aisstream.io WebSocket: each refresh listens for a few seconds and merges into the last snapshot, so the harbour fills in over a few minutes.

## API keys (all free)

| Key | Used for | Sign up |
|---|---|---|
| `MTA_BUSTIME_KEY` | Live bus positions | https://register.developer.obanyc.com/ |
| `NY511_KEY` | Incidents, roadworks, cameras | https://511ny.org/developers |
| `AISSTREAM_KEY` | Ships (optional) | https://aisstream.io |
| `NJT_USERNAME` / `NJT_PASSWORD` | NJ Transit (Phase 6) | https://developer.njtransit.com |

## Roadmap

- [x] Phase 0: map, layer panel, caching proxy
- [x] Phase 1: subway trains and live buses (buses need `MTA_BUSTIME_KEY`)
- [x] Phase 2: road speeds, cameras, incidents (incidents need `NY511_KEY`)
- [x] Phase 3: aircraft, ships, airport delays (ships need `AISSTREAM_KEY`)
- [ ] Phase 4: weather, Citi Bike, polish
- [ ] Phase 6: NJ Transit trains and buses, Edison commute panel
