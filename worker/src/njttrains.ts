import type { transit_realtime } from "gtfs-realtime-bindings";

// Joins NJ Transit's three live rail feeds by train number:
//  - RailData getVehicleData: which trains are running and each one's next stop. Its
//    latitude/longitude is the NEXT STATION, not the train (checked 22 Dec 2026: 57 of 57).
//  - GTFS-realtime vehicle positions: where most trains really are, with the time of the report.
//  - GTFS-realtime trip updates: scheduled and expected times at every stop.
export type NjStop = [id: string, sched: number, dep: number, arr: number]; // unix seconds
export type NjTrain = {
  id: string; // train number
  line: string;
  dir: string;
  next: [number, number] | null; // the next stop's station, as NJ Transit reports it
  gps: [number, number, number] | null; // lon, lat, unix time of the report
  stops: NjStop[];
};
export type NjFeed = {
  updated: number; // NJ Transit's clock when this copy was fetched
  trains: NjTrain[]; // running now
  upcoming: Record<string, NjStop[]>; // every train with times, running or not
  cancelled: string[];
};

type Msg = transit_realtime.IFeedMessage | null;
type Vehicle = Record<"ID" | "TRAIN_LINE" | "DIRECTION" | "LATITUDE" | "LONGITUDE", string>;

const CANCELED = 3, SKIPPED = 1; // GTFS-realtime enum values
const trainNo = (id: string) => id.replace(/^0+/, "");
const r5 = (n: number) => Math.round(n * 1e5) / 1e5;

export function joinFeeds(vehicles: Vehicle[], updates: Msg, positions: Msg, updated: number): NjFeed {
  const upcoming: Record<string, NjStop[]> = {}, cancelled: string[] = [];
  for (const e of updates?.entity ?? []) {
    const tu = e.tripUpdate;
    if (!tu) continue;
    if (tu.trip?.scheduleRelationship === CANCELED) {
      cancelled.push(trainNo(e.id));
      continue;
    }
    upcoming[trainNo(e.id)] = (tu.stopTimeUpdate ?? []).flatMap((s): NjStop[] => {
      const dep = Number(s.departure?.time ?? s.arrival?.time ?? 0), arr = Number(s.arrival?.time ?? dep);
      if (!dep || !s.stopId || s.scheduleRelationship === SKIPPED) return [];
      const sched = Number((s.departure as { scheduledTime?: unknown } | null)?.scheduledTime ?? dep - Number(s.departure?.delay ?? s.arrival?.delay ?? 0));
      return [[s.stopId, sched, dep, arr]];
    });
  }
  const gps = new Map<string, [number, number, number]>();
  for (const e of positions?.entity ?? []) {
    const p = e.vehicle?.position, at = Number(e.vehicle?.timestamp ?? 0);
    if (p?.longitude && p.latitude && at) gps.set(trainNo(e.id), [r5(p.longitude), r5(p.latitude), at]);
  }
  const off = new Set(cancelled);
  const trains = vehicles
    .map((v) => ({ v, id: trainNo(String(v.ID ?? "")) }))
    .filter(({ id }) => id && !off.has(id))
    .map(({ v, id }): NjTrain => {
      const lon = Number(v.LONGITUDE), lat = Number(v.LATITUDE);
      return { id, line: v.TRAIN_LINE ?? "", dir: v.DIRECTION ?? "", next: lon && lat ? [lon, lat] : null, gps: gps.get(id) ?? null, stops: upcoming[id] ?? [] };
    });
  return { updated, trains, upcoming, cancelled };
}

// The same, from a station board's stop list, for later trains the live feed doesn't list yet.
// Its times are New York clock times; only TIME also comes in UTC, so DEP_TIME (the timetable
// time) is measured from it.
const asUtc = (s?: string) => {
  const m = s?.match(/^(\d+)-(\w{3})-(\d{4}) (\d+):(\d+):(\d+) (AM|PM)$/);
  if (!m) return NaN;
  const month = "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(m[2]) / 3;
  return Date.UTC(+m[3], month, +m[1], (+m[4] % 12) + (m[7] === "PM" ? 12 : 0), +m[5], +m[6]) / 1000;
};
export function boardStop(id: string, s: { TIME?: string; DEP_TIME?: string; TIME_UTC_FORMAT?: string } | undefined, late: number): NjStop | null {
  const arr = asUtc(s?.TIME_UTC_FORMAT), sched = arr + asUtc(s?.DEP_TIME) - asUtc(s?.TIME);
  return Number.isFinite(sched) ? [id, sched, sched + Math.max(0, late), arr] : null;
}
