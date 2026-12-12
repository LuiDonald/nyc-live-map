import { Hono } from "hono";
import type { Env } from "./index";

const edge = () => (caches as unknown as { default: Cache }).default;
async function memo<T>(ctx: ExecutionContext, key: string, ttl: number, build: () => Promise<T>): Promise<T> {
  const k = `https://cache.internal/${key}`;
  const hit = await edge().match(k);
  if (hit) return hit.json();
  const v = await build();
  ctx.waitUntil(edge().put(k, new Response(JSON.stringify(v), { headers: { "Cache-Control": `public, max-age=${ttl}` } })));
  return v;
}
const NWS = { headers: { "User-Agent": "nyc-live-map (prototype)", Accept: "application/geo+json" } };

// ---- Weather: NWS alerts for points across the region, plus current conditions
const ALERT_POINTS = [
  [40.7128, -74.006], // Manhattan
  [40.6782, -73.9442], // Brooklyn
  [40.7282, -73.7949], // Queens
  [40.8448, -73.8648], // Bronx
  [40.5795, -74.1502], // Staten Island
  [40.7357, -74.1724], // Newark
  [40.5187, -74.4121], // Edison
];
const STATIONS = [
  { id: "KNYC", label: "Central Park" },
  { id: "KEWR", label: "Newark" },
  { id: "KSMQ", label: "Edison area (Somerset Airport)" },
];
const SEVERITY: Record<string, number> = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1 };
const cToF = (c: number | null | undefined) => (c == null ? null : Math.round((c * 9) / 5 + 32));

async function weather() {
  const alerts = new Map<string, any>();
  await Promise.all(
    ALERT_POINTS.map(async ([lat, lon]) => {
      const r = await fetch(`https://api.weather.gov/alerts/active?point=${lat},${lon}`, NWS);
      if (!r.ok) return;
      for (const f of ((await r.json()) as any).features ?? []) alerts.set(f.id, f);
    }),
  );
  const conditions = await Promise.all(
    STATIONS.map(async (s) => {
      const r = await fetch(`https://api.weather.gov/stations/${s.id}/observations/latest`, NWS);
      if (!r.ok) return { ...s, ok: false };
      const p = ((await r.json()) as any).properties;
      return {
        ...s, ok: true, time: p.timestamp, text: p.textDescription || "",
        tempF: cToF(p.temperature?.value), windMph: p.windSpeed?.value == null ? null : Math.round(p.windSpeed.value * 0.621371),
      };
    }),
  );
  const features = [...alerts.values()]
    .map((f) => ({
      type: "Feature",
      properties: {
        id: f.id, event: f.properties.event, headline: f.properties.headline ?? "", area: f.properties.areaDesc ?? "",
        severity: SEVERITY[f.properties.severity] ?? 1, ends: f.properties.ends ?? f.properties.expires ?? "",
        instruction: (f.properties.instruction ?? "").slice(0, 400),
      },
      geometry: f.geometry, // many alerts are zone-based and have no polygon
    }))
    .sort((a, b) => b.properties.severity - a.properties.severity);
  return { type: "FeatureCollection", features, conditions };
}

// ---- Citi Bike: GBFS station information + status
const GBFS = "https://gbfs.lyft.com/gbfs/2.3/bkn/en";
async function citibike() {
  const [info, status] = await Promise.all([
    fetch(`${GBFS}/station_information.json`).then((r) => r.json() as Promise<any>),
    fetch(`${GBFS}/station_status.json`).then((r) => r.json() as Promise<any>),
  ]);
  const st = new Map<string, any>(status.data.stations.map((s: any) => [s.station_id, s]));
  const features = [];
  for (const s of info.data.stations) {
    const x = st.get(s.station_id);
    if (!x || !x.is_installed) continue;
    features.push({
      type: "Feature",
      properties: {
        name: s.name, cap: s.capacity ?? 0, bikes: x.num_bikes_available ?? 0, ebikes: x.num_ebikes_available ?? 0,
        docks: x.num_docks_available ?? 0, renting: !!x.is_renting,
      },
      geometry: { type: "Point", coordinates: [Math.round(s.lon * 1e5) / 1e5, Math.round(s.lat * 1e5) / 1e5] },
    });
  }
  return { updated: status.last_updated, type: "FeatureCollection", features };
}

const fail = (e: unknown) => ({ error: "upstream", message: String(e) });
export const city = new Hono<{ Bindings: Env }>()
  .get("/weather", async (c) => {
    try { return c.json(await memo(c.executionCtx as ExecutionContext, "weather", 300, weather)); }
    catch (e) { return c.json(fail(e), 502); }
  })
  .get("/citibike", async (c) => {
    try { return c.json(await memo(c.executionCtx as ExecutionContext, "citibike", 60, citibike)); }
    catch (e) { return c.json(fail(e), 502); }
  });
