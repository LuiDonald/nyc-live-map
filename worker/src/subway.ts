import { Hono } from "hono";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import type { Env } from "./index";

const { transit_realtime } = GtfsRealtimeBindings;

const BASE = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs";
const FEEDS = ["", "-ace", "-bdfm", "-g", "-jz", "-nqrw", "-l", "-si"].map((s) => BASE + s);
const TTL = 15; // MTA refreshes roughly every 15-30 s

export type Train = {
  id: string;
  r: string; // route
  st: "STOPPED_AT" | "INCOMING_AT" | "IN_TRANSIT_TO" | null;
  at: string | null; // stop the vehicle report refers to
  up: [string, number][]; // upcoming [stopId, unix seconds]
};

const num = (v: unknown) => (v == null ? 0 : Number(v));
const STATUS = ["INCOMING_AT", "STOPPED_AT", "IN_TRANSIT_TO"] as const;

async function readFeed(url: string): Promise<Train[]> {
  const res = await fetch(url, { cf: { cacheTtl: TTL, cacheEverything: true } } as RequestInit);
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  const msg = transit_realtime.FeedMessage.decode(new Uint8Array(await res.arrayBuffer()));
  const byTrip = new Map<string, Train>();
  const get = (tripId: string, route: string) => {
    let t = byTrip.get(tripId);
    if (!t) byTrip.set(tripId, (t = { id: tripId, r: route, st: null, at: null, up: [] }));
    return t;
  };
  for (const e of msg.entity) {
    if (e.tripUpdate?.trip?.tripId) {
      const tu = e.tripUpdate;
      const t = get(tu.trip.tripId!, tu.trip.routeId || "");
      t.up = (tu.stopTimeUpdate || [])
        .map((s) => [s.stopId || "", num(s.arrival?.time) || num(s.departure?.time)] as [string, number])
        .filter(([id, ts]) => id && ts);
    }
    if (e.vehicle?.trip?.tripId) {
      const v = e.vehicle;
      const t = get(v.trip!.tripId!, v.trip!.routeId || "");
      t.st = v.currentStatus == null ? "IN_TRANSIT_TO" : STATUS[v.currentStatus] ?? null;
      t.at = v.stopId || null;
    }
  }
  return [...byTrip.values()].filter((t) => t.up.length);
}

export const subway = new Hono<{ Bindings: Env }>().get("/", async (c) => {
  const results = await Promise.allSettled(FEEDS.map(readFeed));
  const trains = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const failed = results.filter((r) => r.status === "rejected").length;
  c.header("Cache-Control", `public, max-age=${TTL}`);
  return c.json({ updated: Math.floor(Date.now() / 1000), failedFeeds: failed, trains });
});
