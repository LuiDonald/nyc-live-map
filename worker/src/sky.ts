import { Hono } from "hono";
import type { Env } from "./index";

const edge = () => (caches as unknown as { default: Cache }).default;
async function getCached<T>(key: string): Promise<T | null> {
  const hit = await edge().match(`https://cache.internal/${key}`);
  return hit ? hit.json() : null;
}
function putCached(ctx: ExecutionContext, key: string, value: unknown, ttl: number) {
  ctx.waitUntil(edge().put(`https://cache.internal/${key}`, new Response(JSON.stringify(value), { headers: { "Cache-Control": `public, max-age=${ttl}` } })));
}
async function memo<T>(ctx: ExecutionContext, key: string, ttl: number, build: () => Promise<T>): Promise<T> {
  const hit = await getCached<T>(key);
  if (hit) return hit;
  const v = await build();
  putCached(ctx, key, v, ttl);
  return v;
}
const r5 = (n: number) => Math.round(n * 1e5) / 1e5;

// ---- Aircraft: adsb.lol (open ADS-B data, ODbL). 45 nm around the harbour reaches Edison.
async function aircraft() {
  const res = await fetch("https://api.adsb.lol/v2/lat/40.65/lon/-74.1/dist/45", { headers: { "User-Agent": "nyc-live-map (prototype)" } });
  if (!res.ok) throw new Error(`adsb.lol ${res.status}`);
  const j = (await res.json()) as { ac?: Record<string, any>[] };
  return {
    type: "FeatureCollection",
    features: (j.ac ?? [])
      .filter((a) => typeof a.lat === "number" && typeof a.lon === "number")
      .map((a) => ({
        type: "Feature",
        properties: {
          hex: a.hex,
          flight: String(a.flight ?? "").trim(),
          reg: a.r ?? "",
          type: a.t ?? "",
          alt: a.alt_baro === "ground" ? 0 : Math.round(Number(a.alt_baro ?? a.alt_geom ?? 0)),
          gs: Math.round(Number(a.gs ?? 0)),
          track: Math.round(Number(a.track ?? a.true_heading ?? 0)),
          vr: Math.round(Number(a.baro_rate ?? 0)),
          ground: a.alt_baro === "ground",
        },
        geometry: { type: "Point", coordinates: [r5(a.lon), r5(a.lat)] },
      })),
  };
}

// ---- Airport status: FAA NAS Status (XML)
const AIRPORTS: Record<string, { name: string; lon: number; lat: number }> = {
  JFK: { name: "John F. Kennedy", lon: -73.7781, lat: 40.6413 },
  LGA: { name: "LaGuardia", lon: -73.874, lat: 40.7769 },
  EWR: { name: "Newark Liberty", lon: -74.1745, lat: 40.6895 },
  TEB: { name: "Teterboro", lon: -74.0608, lat: 40.8501 },
};
const tag = (xml: string, t: string) => xml.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1]?.trim() ?? "";

// Translate the most common FAA closure NOTAM; otherwise show it trimmed.
function plainNotam(raw: string) {
  const r = raw.replace(/^!\S+\s\S+\s\S+\s/, "").replace(/\s\d{10}-\d{10}$/, "");
  if (/CLSD TO NON SKED TRANSIENT GA/.test(r))
    return `Closed to unscheduled private flights without ${r.match(/(\d+)\s?HR PPR/)?.[1] ?? "prior"}${/HR PPR/.test(r) ? "-hour" : ""} prior permission. Airline service is normal.`;
  return `FAA notice: ${r.replace(/\b\d{3}-\d{3}-\d{4}\b/g, "").slice(0, 160)}`;
}

async function airports() {
  const res = await fetch("https://nasstatus.faa.gov/api/airport-status-information");
  if (!res.ok) throw new Error(`FAA ${res.status}`);
  const xml = await res.text();
  const issues: Record<string, { kind: string; text: string; severity: number }[]> = {};
  for (const block of xml.match(/<Delay_type>[\s\S]*?<\/Delay_type>/g) ?? []) {
    const kind = tag(block, "Name");
    // Each airport entry is the smallest element holding an <ARPT>
    for (const m of block.matchAll(/<(Ground_Delay|Program|Delay|Airport)>([\s\S]*?)<\/\1>/g)) {
      const body = m[2];
      const code = tag(body, "ARPT");
      if (!AIRPORTS[code]) continue;
      let text = "", severity = 1;
      if (/Ground Stop/i.test(kind)) { text = `Ground stop until ${tag(body, "End_Time")} (${tag(body, "Reason")})`; severity = 3; }
      else if (/Ground Delay/i.test(kind)) { text = `Ground delay, avg ${tag(body, "Avg")}, max ${tag(body, "Max")} (${tag(body, "Reason")})`; severity = 2; }
      else if (/Closure/i.test(kind)) { text = plainNotam(tag(body, "Reason")); severity = /AD AP CLSD(?! TO)/.test(body) ? 3 : 1; }
      else {
        const ad = tag(body, "Arrival_Departure");
        text = `${tag(ad, "Type") || "Delays"} ${tag(ad, "Min")}–${tag(ad, "Max")}${tag(ad, "Trend") ? `, ${tag(ad, "Trend").toLowerCase()}` : ""} (${tag(body, "Reason")})`;
        severity = 2;
      }
      (issues[code] ||= []).push({ kind, text, severity });
    }
  }
  return {
    updated: tag(xml, "Update_Time"),
    type: "FeatureCollection",
    features: Object.entries(AIRPORTS).map(([code, a]) => {
      const list = issues[code] ?? [];
      return {
        type: "Feature",
        properties: { code, name: a.name, severity: Math.max(0, ...list.map((i) => i.severity)), issues: JSON.stringify(list) },
        geometry: { type: "Point", coordinates: [a.lon, a.lat] },
      };
    }),
  };
}

// ---- Ships: aisstream.io WebSocket (needs key). Each refresh listens briefly and
// merges into the last snapshot, so the picture fills in across refreshes.
type Ship = { mmsi: number; name: string; lon: number; lat: number; sog: number; cog: number; hdg: number; seen: number };
async function ships(key: string, ctx: ExecutionContext) {
  const prev = (await getCached<Record<string, Ship>>("ships:state")) ?? {};
  const resp = await fetch("https://stream.aisstream.io/v0/stream", { headers: { Upgrade: "websocket" } });
  const ws = (resp as unknown as { webSocket: WebSocket | null }).webSocket;
  if (!ws) throw new Error(`aisstream ${resp.status}`);
  (ws as unknown as { accept(): void }).accept();
  ws.send(JSON.stringify({ APIKey: key, BoundingBoxes: [[[40.38, -74.4], [40.95, -73.6]]], FilterMessageTypes: ["PositionReport"] }));
  await new Promise<void>((resolve) => {
    const done = () => { try { ws.close(); } catch { /* closed */ } resolve(); };
    const t = setTimeout(done, 6000);
    ws.addEventListener("message", (ev) => {
      try {
        const m = JSON.parse(typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer));
        const md = m.MetaData, pr = m.Message?.PositionReport;
        if (!md || !pr) return;
        prev[md.MMSI] = {
          mmsi: md.MMSI, name: String(md.ShipName ?? "").trim(), lon: r5(md.longitude), lat: r5(md.latitude),
          sog: pr.Sog ?? 0, cog: Math.round(pr.Cog ?? 0), hdg: pr.TrueHeading === 511 ? Math.round(pr.Cog ?? 0) : pr.TrueHeading ?? 0,
          seen: Date.now(),
        };
      } catch { /* ignore bad frame */ }
    });
    ws.addEventListener("close", () => { clearTimeout(t); resolve(); });
    ws.addEventListener("error", () => { clearTimeout(t); resolve(); });
  });
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const k of Object.keys(prev)) if (prev[k].seen < cutoff) delete prev[k];
  putCached(ctx, "ships:state", prev, 1800);
  return {
    type: "FeatureCollection",
    features: Object.values(prev).map((s) => ({ type: "Feature", properties: { ...s }, geometry: { type: "Point", coordinates: [s.lon, s.lat] } })),
  };
}

// ---- Ships: Pelyr OPEN-AIS HTTPS API (free, non-commercial; key). One request per refresh
// returns every vessel in the box. Free plan allows 2 requests a minute; we make 1.
const SHIP_TYPES: [number, number, string][] = [
  [30, 30, "Fishing"], [31, 32, "Towing"], [35, 35, "Military"], [36, 36, "Sailing"], [37, 37, "Pleasure craft"],
  [50, 50, "Pilot"], [51, 51, "Search and rescue"], [52, 52, "Tug"], [55, 55, "Law enforcement"],
  [60, 69, "Passenger"], [70, 79, "Cargo"], [80, 89, "Tanker"],
];
const shipType = (t: number | null | undefined) => (t == null ? "" : SHIP_TYPES.find(([a, b]) => t >= a && t <= b)?.[2] ?? "");

async function pelyrShips(key: string, ctx: ExecutionContext) {
  const headers = { Authorization: `Bearer ${key}`, "User-Agent": "nyc-live-map prototype" };
  const sources = await memo(ctx, "pelyr:sources", 86400, async () => {
    const r = await fetch("https://api.pelyr.com/v1/sources", { headers });
    if (!r.ok) return {} as Record<string, string>;
    const j = (await r.json()) as { sources: { id: string; attribution: string }[] };
    return Object.fromEntries(j.sources.map((x) => [x.id, x.attribution]));
  });
  const r = await fetch("https://api.pelyr.com/v1/vessels?bbox=-74.4,40.38,-73.6,40.95&max=1000", { headers });
  if (r.status === 401 || r.status === 403) throw new Error(`Pelyr rejected the key (${r.status})`);
  if (!r.ok) throw new Error(`Pelyr ${r.status}`);
  const j = (await r.json()) as { vessels: { mmsi: number; position: any; static?: any }[] };
  const features = [];
  for (const v of j.vessels) {
    const p = v.position;
    if (!/^[2-7]\d{8}$/.test(String(v.mmsi))) continue; // ships only: skip buoys, beacons, aircraft
    if (p.plausibility === "low") continue;
    const age = (Date.now() - Date.parse(p.ts)) / 1000;
    if (age > 30 * 60) continue;
    const st = v.static ?? {};
    features.push({
      type: "Feature",
      properties: {
        mmsi: v.mmsi, name: String(st.name ?? "").trim(), sog: p.sog ?? 0, cog: Math.round(p.cog ?? 0),
        hdg: p.heading == null || p.heading === 511 ? Math.round(p.cog ?? 0) : p.heading,
        kind: shipType(st.type), dest: String(st.dest ?? "").trim(), len: st.length ?? null, age: Math.round(age),
        src: sources[p.license] || "Pelyr",
      },
      geometry: { type: "Point", coordinates: [r5(p.lon), r5(p.lat)] },
    });
  }
  return { type: "FeatureCollection", features };
}

const fail = (e: unknown) => ({ error: "upstream", message: String(e) });

export const sky = new Hono<{ Bindings: Env }>()
  .get("/aircraft", async (c) => {
    try { return c.json(await memo(c.executionCtx as ExecutionContext, "aircraft", 10, aircraft)); }
    catch (e) { return c.json(fail(e), 502); }
  })
  .get("/airports", async (c) => {
    try { return c.json(await memo(c.executionCtx as ExecutionContext, "airports:v3", 120, airports)); }
    catch (e) { return c.json(fail(e), 502); }
  })
  .get("/ships", async (c) => {
    const ctx = c.executionCtx as ExecutionContext;
    const pelyr = c.env.PELYR_KEY, ais = c.env.AISSTREAM_KEY;
    if (!pelyr && !ais) return c.json({ error: "no_key", message: "Add PELYR_KEY to worker/.dev.vars" }, 503);
    try {
      return c.json(pelyr
        ? await memo(ctx, "ships:pelyr", 60, () => pelyrShips(pelyr, ctx))
        : await memo(ctx, "ships", 60, () => ships(ais!, ctx)));
    }
    catch (e) { return c.json(fail(e), 502); }
  });
