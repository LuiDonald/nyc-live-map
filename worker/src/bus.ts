import { Hono } from "hono";
import type { Env } from "./index";

// MTA Bus Time SIRI VehicleMonitoring: real GPS positions for the whole fleet.
// One upstream call per TTL; every viewer is served a bbox-filtered slice.
const TTL = 30;
const UPSTREAM = "https://bustime.mta.info/api/siri/vehicle-monitoring.json";
const CACHE_KEY = "https://cache.internal/bus-fleet";

export type Bus = { id: string; line: string; dest: string; lon: number; lat: number; brg: number };

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v) as string | undefined;

async function fleet(env: Env, ctx: ExecutionContext): Promise<Bus[]> {
  const cache = (caches as unknown as { default: Cache }).default;
  const hit = await cache.match(CACHE_KEY);
  if (hit) return hit.json();

  const res = await fetch(`${UPSTREAM}?key=${encodeURIComponent(env.MTA_BUSTIME_KEY!)}&VehicleMonitoringDetailLevel=minimum`);
  if (!res.ok) throw new Error(`Bus Time ${res.status}`);
  const j = (await res.json()) as any;
  const acts = j?.Siri?.ServiceDelivery?.VehicleMonitoringDelivery?.[0]?.VehicleActivity ?? [];
  const buses: Bus[] = [];
  for (const a of acts) {
    const m = a.MonitoredVehicleJourney;
    const loc = m?.VehicleLocation;
    if (!loc?.Longitude) continue;
    buses.push({
      id: m.VehicleRef ?? "",
      line: first(m.PublishedLineName) ?? String(m.LineRef ?? "").replace(/^.*_/, ""),
      dest: first(m.DestinationName) ?? "",
      lon: Math.round(loc.Longitude * 1e5) / 1e5,
      lat: Math.round(loc.Latitude * 1e5) / 1e5,
      brg: Math.round(m.Bearing ?? 0),
    });
  }
  ctx.waitUntil(cache.put(CACHE_KEY, new Response(JSON.stringify(buses), { headers: { "Cache-Control": `public, max-age=${TTL}` } })));
  return buses;
}

export const bus = new Hono<{ Bindings: Env }>().get("/", async (c) => {
  if (!c.env.MTA_BUSTIME_KEY) return c.json({ error: "no_key", message: "Add MTA_BUSTIME_KEY to worker/.dev.vars" }, 503);
  const bbox = (c.req.query("bbox") ?? "").split(",").map(Number);
  const [w, s, e, n] = bbox.length === 4 && bbox.every(Number.isFinite) ? bbox : [-180, -90, 180, 90];
  try {
    const all = await fleet(c.env, c.executionCtx as ExecutionContext);
    const buses = all.filter((b) => b.lon >= w && b.lon <= e && b.lat >= s && b.lat <= n);
    c.header("Cache-Control", "no-store");
    return c.json({ updated: Math.floor(Date.now() / 1000), total: all.length, buses });
  } catch (err) {
    return c.json({ error: "upstream", message: String(err) }, 502);
  }
});
