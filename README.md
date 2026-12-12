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

## API keys (all free)

| Key | Used for | Sign up |
|---|---|---|
| `MTA_BUSTIME_KEY` | Live bus positions | https://register.developer.obanyc.com/ |
| `NY511_KEY` | Incidents, roadworks, cameras | https://511ny.org/developers |
| `AISSTREAM_KEY` | Ships (optional) | https://aisstream.io |
| `NJT_USERNAME` / `NJT_PASSWORD` | NJ Transit (Phase 6) | https://developer.njtransit.com |

## Roadmap

- [x] Phase 0: map, layer panel, caching proxy
- [ ] Phase 1: subway trains and live buses
- [ ] Phase 2: road speeds, cameras, incidents
- [ ] Phase 3: aircraft, ships, airport delays
- [ ] Phase 4: weather, Citi Bike, polish
- [ ] Phase 6: NJ Transit trains and buses, Edison commute panel
