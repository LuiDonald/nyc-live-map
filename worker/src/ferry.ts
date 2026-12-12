import { Hono } from "hono";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import type { Env } from "./index";

// NYC Ferry live feeds (no key). Boat positions and per-trip delays; the
// browser fills in boats the feed doesn't report from the timetable.
const { transit_realtime } = GtfsRealtimeBindings;
const BASE = "https://nycferry.connexionz.net/rtt/public/utility/gtfsrealtime.aspx";
const TTL = 20;

async function feed(kind: "vehicleposition" | "tripupdate") {
  const r = await fetch(`${BASE}/${kind}`, { cf: { cacheTtl: TTL, cacheEverything: true } } as RequestInit);
  if (!r.ok) throw new Error(`NYC Ferry ${kind} ${r.status}`);
  return transit_realtime.FeedMessage.decode(new Uint8Array(await r.arrayBuffer()));
}

export const ferry = new Hono<{ Bindings: Env }>().get("/", async (c) => {
  const [vp, tu] = await Promise.allSettled([feed("vehicleposition"), feed("tripupdate")]);
  const boats: { trip: string; route: string; lon: number; lat: number; brg: number; name: string }[] = [];
  const delays: Record<string, number> = {};
  if (vp.status === "fulfilled") {
    for (const e of vp.value.entity) {
      const v = e.vehicle;
      if (!v?.position) continue;
      boats.push({
        trip: v.trip?.tripId ? `nf:${v.trip.tripId}` : "",
        route: v.trip?.routeId ? `nf:${v.trip.routeId}` : "",
        lon: Math.round(v.position.longitude * 1e5) / 1e5,
        lat: Math.round(v.position.latitude * 1e5) / 1e5,
        brg: Math.round(v.position.bearing ?? 0),
        name: v.vehicle?.label || v.vehicle?.id || "",
      });
    }
  }
  if (tu.status === "fulfilled") {
    for (const e of tu.value.entity) {
      const t = e.tripUpdate;
      if (!t?.trip?.tripId) continue;
      const d = t.stopTimeUpdate?.find((s) => s.departure?.delay != null || s.arrival?.delay != null);
      const delay = d?.departure?.delay ?? d?.arrival?.delay ?? t.delay;
      if (delay != null) delays[`nf:${t.trip.tripId}`] = Number(delay);
    }
  }
  c.header("Cache-Control", `public, max-age=${TTL}`);
  return c.json({ updated: Math.floor(Date.now() / 1000), live: vp.status === "fulfilled", boats, delays });
});
