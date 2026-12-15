# API keys to add

All free. Put them in `worker/.dev.vars` (copy `worker/.dev.vars.example`). That file is git-ignored: never commit keys or paste them in chat.

| Status | Variable | Unlocks | Sign up |
|---|---|---|---|
| ✅ working (tested 2026-12-12) | `MTA_BUSTIME_KEY` | Live MTA bus positions (Phase 1) | https://register.developer.obanyc.com/ |
| ◐ requested | `NY511_KEY` | Incidents, closures, roadworks (Phase 2) | https://511ny.org/developers |
| ☐ | `PELYR_KEY` | Ships in the harbour (free, non-commercial; sign in with GitHub, create a key with the https capability). Replaces aisstream.io, which has closed new sign-ups | https://pelyr.com/free-ais/ |
| ☐ (optional) | `TOMTOM_KEY` | Live speeds on every road, including the NJ Turnpike, Parkway and Route 1 | https://developer.tomtom.com |
| ✅ working (approved 2026-12-15) | `NJT_USERNAME` / `NJT_PASSWORD` | NJ Transit trains and buses, Edison commute. Request RailData and BusData in the portal; the login works only once an administrator approves the request. Tokens are requested by API, a few a day at most, and shared through the `TOKENS` KV namespace | https://developer.njtransit.com |

After adding keys, restart the Worker (`npm run dev:worker`) and open http://localhost:8787/api/health: each key shows `true` once it is loaded.

On the live site, add each key once with `npx wrangler secret put NAME` (the exact variable name; Wrangler then asks for the value).

Everything else (subway, LIRR, Metro-North, PATH, ferries, road speeds, crossings, cameras, NJ road events, aircraft, airport status, weather, Citi Bike) needs no key.
