# API keys to add

All free. Put them in `worker/.dev.vars` (copy `worker/.dev.vars.example`). That file is git-ignored: never commit keys or paste them in chat.

| Status | Variable | Unlocks | Sign up |
|---|---|---|---|
| ☐ | `MTA_BUSTIME_KEY` | Live MTA bus positions (Phase 1) | https://register.developer.obanyc.com/ |
| ☐ | `NY511_KEY` | Incidents, closures, roadworks (Phase 2) | https://511ny.org/developers |
| ☐ | `AISSTREAM_KEY` | Ships in the harbour (Phase 3) | https://aisstream.io |
| ☐ (optional) | `TOMTOM_KEY` | Live speeds on every road, including the NJ Turnpike, Parkway and Route 1 | https://developer.tomtom.com |
| ☐ | `NJT_USERNAME` / `NJT_PASSWORD` | NJ Transit trains and buses, Edison commute (Phase 6) | https://developer.njtransit.com |

After adding keys, restart the Worker (`npm run dev:worker`) and open http://localhost:8787/api/health: each key shows `true` once it is loaded.

Everything else (subway, PATH, ferries, road speeds, crossings, cameras, NJ road events, aircraft, airport status, weather, Citi Bike) needs no key.
