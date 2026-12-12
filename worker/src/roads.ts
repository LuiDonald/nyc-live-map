import { Hono } from "hono";
import type { Env } from "./index";

const edge = () => (caches as unknown as { default: Cache }).default;

// Cache a computed JSON payload under a synthetic key for `ttl` seconds.
async function memo<T>(ctx: ExecutionContext, key: string, ttl: number, build: () => Promise<T>): Promise<T> {
  const k = `https://cache.internal/${key}`;
  const hit = await edge().match(k);
  if (hit) return hit.json();
  const value = await build();
  ctx.waitUntil(edge().put(k, new Response(JSON.stringify(value), { headers: { "Cache-Control": `public, max-age=${ttl}` } })));
  return value;
}

const r5 = (n: number) => Math.round(n * 1e5) / 1e5;

// ---- Road speeds: NYC DOT Traffic Speeds (NYC Open Data i4gi-tjb9)
const SPEEDS = "https://data.cityofnewyork.us/resource/i4gi-tjb9.json?$order=data_as_of%20DESC&$limit=3000";

// The feed has typos ("40.76" for "40.70") and truncated numbers at the end of
// link_points. Drop any point far from both its neighbours (vertices are ~100 m apart).
function dropOutliers(pts: number[][], max = 0.01): number[][] {
  const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const out: number[][] = [];
  for (let i = 0; i < pts.length; i++) {
    const prev = out[out.length - 1], next = pts[i + 1];
    const farPrev = prev ? d(pts[i], prev) > max : false;
    const farNext = next ? d(pts[i], next) > max : true;
    if (prev && farPrev && farNext) continue;
    if (!prev && next && farNext && pts[i + 2] && d(next, pts[i + 2]) < max) continue; // bad first point
    out.push(pts[i]);
  }
  return out;
}

async function speeds() {
  const res = await fetch(SPEEDS);
  if (!res.ok) throw new Error(`speeds ${res.status}`);
  const rows = (await res.json()) as Record<string, string>[];
  const seen = new Set<string>();
  const features = [];
  let asOf = "";
  for (const r of rows) {
    if (seen.has(r.link_id)) continue; // rows are newest first: keep the latest per link
    seen.add(r.link_id);
    asOf ||= r.data_as_of;
    const coords = (r.link_points || "")
      .trim()
      .split(/\s+/)
      .map((p) => p.split(",").map(Number))
      .filter((p) => p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) > 30 && Math.abs(p[1]) > 60) // drop truncated pairs
      .map(([lat, lon]) => [r5(lon), r5(lat)]);
    const clean = dropOutliers(coords);
    if (clean.length < 2) continue;
    features.push({
      type: "Feature",
      properties: { id: r.link_id, name: r.link_name, borough: r.borough, mph: Math.round(Number(r.speed)), tt: Math.round(Number(r.travel_time) || 0), asOf: r.data_as_of },
      geometry: { type: "LineString", coordinates: clean },
    });
  }
  return { asOf, type: "FeatureCollection", features };
}

// ---- Bridge and tunnel crossings, from the NYC DOT links that cross them.
// No open feed publishes Port Authority (GWB, Lincoln, Holland) crossing times,
// so this uses NYC DOT's own sensors on the crossings and their approaches.
const CROSSINGS: { name: string; match: RegExp; at: [number, number] }[] = [
  { name: "Lincoln Tunnel", match: /LINCOLN TUNNEL/i, at: [-74.0111, 40.7625] },
  { name: "George Washington Bridge", match: /GWB/i, at: [-73.9528, 40.8517] },
  { name: "Hugh L. Carey Tunnel", match: /^BBT|BBT Manhattan Portal/i, at: [-74.0115, 40.6955] },
  { name: "Queens-Midtown Tunnel", match: /^QMT/i, at: [-73.9655, 40.7445] },
  { name: "Brooklyn Bridge", match: /BKN Bridge/i, at: [-73.9969, 40.7061] },
  { name: "Manhattan Bridge", match: /MAN Bridge/i, at: [-73.9907, 40.7075] },
  { name: "RFK Bridge", match: /TBB|RFK Bridge/i, at: [-73.9265, 40.7799] },
  { name: "Whitestone Bridge", match: /BWB/i, at: [-73.8295, 40.8013] },
  { name: "Throgs Neck Bridge", match: /TNB/i, at: [-73.7945, 40.8005] },
  { name: "Verrazzano-Narrows Bridge", match: /VNB/i, at: [-74.0455, 40.6066] },
];

type SpeedFeature = { properties: { name: string; mph: number; tt: number; asOf: string } };
function crossingsFrom(sp: { asOf: string; features: SpeedFeature[] }) {
  return {
    asOf: sp.asOf,
    type: "FeatureCollection",
    features: CROSSINGS.map((c) => {
      const links = sp.features.map((f) => f.properties).filter((p) => c.match.test(p.name));
      const live = links.filter((l) => l.mph > 0);
      const slowest = live.length ? Math.min(...live.map((l) => l.mph)) : 0;
      return {
        type: "Feature",
        properties: {
          name: c.name,
          mph: slowest, // worst reading on the crossing or its approaches; 0 = no reading
          links: JSON.stringify(links.map((l) => ({ name: l.name, mph: l.mph, min: Math.round(l.tt / 6) / 10 }))),
          readings: live.length,
        },
        geometry: { type: "Point", coordinates: c.at },
      };
    }),
  };
}

// ---- Traffic cameras: NYC DOT
async function cameras() {
  const res = await fetch("https://webcams.nyctmc.org/api/cameras");
  if (!res.ok) throw new Error(`cameras ${res.status}`);
  const rows = (await res.json()) as { id: string; name: string; latitude: number; longitude: number; area: string; isOnline: string; imageUrl: string }[];
  return {
    type: "FeatureCollection",
    features: rows
      .filter((c) => c.isOnline === "true" && c.latitude && c.longitude)
      .map((c) => ({
        type: "Feature",
        properties: { id: c.id, name: c.name, area: c.area }, // image: /api/cameras/{id}/image upstream
        geometry: { type: "Point", coordinates: [r5(c.longitude), r5(c.latitude)] },
      })),
  };
}

// ---- Incidents, roadworks, closures: 511NY (needs key)
const REGION = { w: -74.75, s: 40.38, e: -73.55, n: 41.0 };
async function incidents(key: string) {
  const res = await fetch(`https://511ny.org/api/getevents?key=${encodeURIComponent(key)}&format=json`);
  if (!res.ok || !(res.headers.get("content-type") || "").includes("json")) throw new Error(`511NY ${res.status}`);
  const rows = (await res.json()) as Record<string, unknown>[];
  const features = [];
  for (const e of rows) {
    const lat = Number(e.Latitude), lon = Number(e.Longitude);
    if (!(lon >= REGION.w && lon <= REGION.e && lat >= REGION.s && lat <= REGION.n)) continue;
    const type = String(e.EventType ?? "");
    const kind = /accident|incident/i.test(type) ? "incident" : /roadwork|construction/i.test(type) ? "roadwork" : /closure/i.test(type) ? "closure" : "other";
    features.push({
      type: "Feature",
      properties: {
        id: String(e.ID ?? ""),
        kind,
        road: String(e.RoadwayName ?? ""),
        dir: String(e.DirectionOfTravel ?? ""),
        desc: String(e.Description ?? ""),
        severity: String(e.Severity ?? ""),
        full: !!e.IsFullClosure,
        updated: String(e.LastUpdated ?? ""),
      },
      geometry: { type: "Point", coordinates: [r5(lon), r5(lat)] },
    });
  }
  return { type: "FeatureCollection", features };
}

export const roads = new Hono<{ Bindings: Env }>()
  .get("/speeds", async (c) => {
    try {
      return c.json(await memo(c.executionCtx as ExecutionContext, "speeds:v3", 120, speeds));
    } catch (e) {
      return c.json({ error: "upstream", message: String(e) }, 502);
    }
  })
  .get("/crossings", async (c) => {
    try {
      const sp = await memo(c.executionCtx as ExecutionContext, "speeds:v3", 120, speeds);
      return c.json(crossingsFrom(sp as unknown as { asOf: string; features: SpeedFeature[] }));
    } catch (e) {
      return c.json({ error: "upstream", message: String(e) }, 502);
    }
  })
  .get("/nj", async (c) => {
    try {
      return c.json(await memo(c.executionCtx as ExecutionContext, "nj-events:v2", 60, njEvents));
    } catch (e) {
      return c.json({ error: "upstream", message: String(e) }, 502);
    }
  })
  .get("/cameras", async (c) => {
    try {
      return c.json(await memo(c.executionCtx as ExecutionContext, "cameras", 3600, cameras));
    } catch (e) {
      return c.json({ error: "upstream", message: String(e) }, 502);
    }
  })
  .get("/incidents", async (c) => {
    const key = c.env.NY511_KEY;
    if (!key) return c.json({ error: "no_key", message: "Add NY511_KEY to worker/.dev.vars" }, 503);
    try {
      return c.json(await memo(c.executionCtx as ExecutionContext, "incidents", 60, () => incidents(key)));
    } catch (e) {
      return c.json({ error: "upstream", message: String(e) }, 502);
    }
  });

// ---- New Jersey road events: 511NJ's public RSS feed (all active NJ events, refreshed each minute)
const NJ_BOX = { w: -74.8, s: 40.3, e: -73.9, n: 41.0 };
export async function njEvents() {
  const res = await fetch("https://511nj.org/client/rest/rss/RSSAllNJActiveEvents", { headers: { "User-Agent": "Mozilla/5.0 (nyc-live-map prototype)" } });
  if (!res.ok) throw new Error(`511NJ ${res.status}`);
  const xml = await res.text();
  const tagv = (b: string, t: string) => (b.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1] ?? "").replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").trim();
  const features = [];
  for (const item of xml.match(/<item>[\s\S]*?<\/item>/g) ?? []) {
    const [lat, lon] = tagv(item, "georss:point").split(/\s+/).map(Number);
    if (!(lon >= NJ_BOX.w && lon <= NJ_BOX.e && lat >= NJ_BOX.s && lat <= NJ_BOX.n)) continue;
    const title = tagv(item, "title");
    const [road, type = ""] = title.split(" : ");
    const desc = tagv(item, "description");
    const kind = /crash|incident|disabled|fire|police|debris|pole down|spill|overturn/i.test(type) ? "incident"
      : /congestion|delay/i.test(type) ? "congestion"
      : /weather|flood|ice|snow/i.test(type) ? "weather"
      : /concert|game|show|event|parade|festival|market|wrestling|skating|racing|race/i.test(type) ? "event"
      : "roadwork"; // construction, repairs, milling, striping, inspections, restrictions
    features.push({
      type: "Feature",
      properties: { road, type, kind, desc: desc.replace(/^[^:]+:\s*/, ""), closed: /all lanes closed|road closed|ramp closed/i.test(desc), time: tagv(item, "pubDate") },
      geometry: { type: "Point", coordinates: [Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5] },
    });
  }
  return { type: "FeatureCollection", features };
}

// ---- Traffic flow tiles for every road (TomTom; optional key). Proxied so the key stays server-side.
export const flow = new Hono<{ Bindings: Env & { TOMTOM_KEY?: string } }>().get("/:z/:x/:y", async (c) => {
  const key = c.env.TOMTOM_KEY;
  if (!key) return c.json({ error: "no_key", message: "Add TOMTOM_KEY to worker/.dev.vars" }, 503);
  const { z, x, y } = c.req.param();
  if (![z, x, y].every((v) => /^\d+$/.test(v))) return c.text("bad tile", 400);
  const url = `https://api.tomtom.com/traffic/map/4/tile/flow/relative0-dark/${z}/${x}/${y.replace(/\.png$/, "")}.png?key=${encodeURIComponent(key)}&tileSize=256`;
  const r = await fetch(url, { cf: { cacheTtl: 120, cacheEverything: true } } as RequestInit);
  return new Response(r.body, { status: r.status, headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=120" } });
});
