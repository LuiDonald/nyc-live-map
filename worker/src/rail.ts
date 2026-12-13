import { Hono } from "hono";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import type { Env } from "./index";

const { transit_realtime } = GtfsRealtimeBindings;

// LIRR and Metro-North GTFS-Realtime (MTA, no key). LIRR sends trip updates and
// vehicle positions as separate entities joined by trip id; Metro-North puts both
// in one entity, keyed by train number. Stop ids are prefixed L / M to match
// web/public/data/rail-net.json.
const FEEDS: [string, string][] = [
  ["L", "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/lirr%2Fgtfs-lirr"],
  ["M", "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/mnr%2Fgtfs-mnr"],
];
const TTL = 15;

export type RailTrain = {
  sys: string;
  id: string; // train number shown to riders
  r: string; // route id, prefixed
  stops: [string, number][]; // [stopId, unix] for every stop the update lists
  gps: [number, number, number] | null; // lon, lat, unix
  delay: number | null; // seconds late at the next stop (LIRR only)
};

const num = (v: unknown) => (v == null ? 0 : Number(v));
const r5 = (n: number) => Math.round(n * 1e5) / 1e5;

async function readFeed(sys: string, url: string, now: number): Promise<RailTrain[]> {
  const res = await fetch(url, { cf: { cacheTtl: TTL, cacheEverything: true } } as RequestInit);
  if (!res.ok) throw new Error(`${sys} ${res.status}`);
  const msg = transit_realtime.FeedMessage.decode(new Uint8Array(await res.arrayBuffer()));
  const byTrip = new Map<string, RailTrain>();
  const get = (trip: string) => {
    let t = byTrip.get(trip);
    if (!t) byTrip.set(trip, (t = { sys, id: "", r: "", stops: [], gps: null, delay: null }));
    return t;
  };
  for (const e of msg.entity) {
    // Metro-North: entity id is the train number and holds both parts
    const key = sys === "M" ? e.id : (e.tripUpdate?.trip?.tripId ?? e.vehicle?.trip?.tripId ?? e.id);
    const tu = e.tripUpdate, v = e.vehicle;
    if (tu) {
      const t = get(key);
      t.r = sys + (tu.trip?.routeId ?? "");
      t.stops = (tu.stopTimeUpdate ?? []).map((s) => [sys + s.stopId, num(s.arrival?.time ?? s.departure?.time ?? s.departure?.time)] as [string, number]).filter((s) => s[1] > 0);
      const next = (tu.stopTimeUpdate ?? []).find((s) => num(s.arrival?.time ?? s.departure?.time) > now);
      const d = next?.arrival?.delay ?? next?.departure?.delay;
      t.delay = d == null ? null : Number(d);
      if (sys === "L") t.id = (tu.trip?.tripId ?? "").split("_")[2] ?? "";
    }
    if (v?.position) {
      const t = get(key);
      t.gps = [r5(v.position.longitude), r5(v.position.latitude), num(v.timestamp) || now];
    }
    if (sys === "M") get(key).id = e.id;
  }
  // drop finished trips (all stops more than 2 min past) unless GPS is fresh
  return [...byTrip.values()].filter((t) => t.r && (t.stops.some((s) => s[1] > now - 120) || (t.gps && now - t.gps[2] < 300)));
}

export const rail = new Hono<{ Bindings: Env }>().get("/", async (c) => {
  const now = Math.floor(Date.now() / 1000);
  const results = await Promise.allSettled(FEEDS.map(([sys, url]) => readFeed(sys, url, now)));
  const trains = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const failed = FEEDS.filter((_, i) => results[i].status === "rejected").map(([s]) => s);
  if (failed.length === FEEDS.length) return c.json({ error: "upstream", message: "LIRR and Metro-North feeds unavailable" }, 502);
  c.header("Cache-Control", `public, max-age=${TTL}`);
  return c.json({ updated: now, failed, trains });
});
