import { Hono } from "hono";
import { memo as sharedMemo } from "./cache";
import { sharedToken } from "./njtoken";
import type { Env } from "./index";

// NJ Transit BusData API (BUSDV2). Multipart POSTs to
// https://pcsdata.njtransit.com/api/BUSDV2/<method>, field names from NJ Transit's
// published spec (pcsdata.njtransit.com/swagger/BUSDV2/swagger.json). Same developer
// login as RailData; the account must be approved for BusData.
const BASE = "https://pcsdata.njtransit.com/api/BUSDV2";

class NotApproved extends Error {}

// getVehicleLocations lists each bus 5-6 times as identical rows (about 1 MB for the
// region). Dropping exact repeats before parsing keeps the Worker under its CPU limit.
function parseRows(text: string): unknown {
  const t = text.trim();
  if (t.startsWith("[{") && t.endsWith("}]")) {
    const uniq = [...new Set(t.slice(2, -2).split("},{"))];
    try { return JSON.parse(`[{${uniq.join("},{")}}]`); } catch { /* unusual text: parse it whole */ }
  }
  return JSON.parse(text);
}

async function post(method: string, fields: Record<string, string>) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  const res = await fetch(`${BASE}/${method}`, { method: "POST", body });
  const text = await res.text();
  let json: any;
  try { json = method === "getVehicleLocations" ? parseRows(text) : JSON.parse(text); } catch { throw new Error(`NJT bus ${method} ${res.status}: ${text.slice(0, 120)}`); }
  if (json?.errorMessage) throw new Error(`NJT bus ${method}: ${json.errorMessage}`);
  return json;
}

const token = (env: Env, stale?: string) =>
  sharedToken(env, "njbus", async () => {
    const r = await post("authenticateUser", { username: env.NJT_USERNAME!, password: env.NJT_PASSWORD! });
    if (String(r?.Authenticated).toLowerCase() !== "true" || !r?.UserToken) throw new NotApproved("BusData login not accepted");
    return r.UserToken as string;
  }, stale);

// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function call(env: Env, _ctx: ExecutionContext, method: string, fields: Record<string, string>) {
  const t = await token(env);
  try {
    return await post(method, { token: t, ...fields });
  } catch (e) {
    if (!/invalid token|token.*expired/i.test(String(e))) throw e;
    return post(method, { token: await token(env, t), ...fields });
  }
}

const memo = <T,>(ctx: ExecutionContext, key: string, ttl: number, build: () => Promise<T>) => sharedMemo(ctx, `njbus/${key}`, ttl, build);

// One 30-mile circle (the API takes feet) covers Bergen/Hudson/Essex down to Middlesex/Monmouth.
const CENTERS: [number, number, number][] = [[40.66, -74.25, 30]];
type VL = { VehicleLat: string; VehicleLong: string; VehicleID: string; VehiclePassengerLoad: string; VehicleRoute: string;
  VehicleDestination: string; VehicleInternalTripNumber: string; VehicleScheduledDeparture: string; VehicleSecondsLate: string };

async function buses(env: Env, ctx: ExecutionContext) {
  const seen = new Map<string, VL>();
  const lists = await Promise.all(CENTERS.map(([lat, lon, radius]) =>
    call(env, ctx, "getVehicleLocations", { lat: String(lat), lon: String(lon), radius: String(Math.round(radius * 5280)), mode: "BUS" }) as Promise<VL[]>));
  for (const list of lists) for (const v of list ?? []) if (v?.VehicleID) seen.set(v.VehicleID, v);
  const features = [];
  for (const v of seen.values()) {
    const lat = Number(v.VehicleLat), lon = Number(v.VehicleLong);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !lat) continue;
    features.push({
      type: "Feature",
      properties: { id: v.VehicleID, route: (v.VehicleRoute ?? "").trim(), dest: (v.VehicleDestination ?? "").trim(),
        late: Number(v.VehicleSecondsLate) || 0, load: v.VehiclePassengerLoad ?? "", sched: v.VehicleScheduledDeparture ?? "" },
      geometry: { type: "Point", coordinates: [Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5] },
    });
  }
  return { type: "FeatureCollection", features };
}

// The bus list is shared by every copy of the Worker through KV and rebuilt at most
// every 2 minutes (about 720 KV writes a day; the free plan allows 1,000). A copy that
// finds an older list serves it at once and refreshes it in the background.
const SHARE_MS = 120_000, STALE_MS = 15 * 60_000;
type Shared = { at: number; v: Awaited<ReturnType<typeof buses>> };
let refreshing: Promise<unknown> | null = null;

async function sharedBuses(env: Env, ctx: ExecutionContext) {
  const kv = env.TOKENS;
  if (!kv) return buses(env, ctx);
  const hit = await kv.get<Shared>("data:njbus", "json");
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < SHARE_MS) return hit.v;
  const build = async () => {
    const v = await buses(env, ctx);
    await kv.put("data:njbus", JSON.stringify({ at: Date.now(), v }), { expirationTtl: 3600 });
    return v;
  };
  if (hit && age < STALE_MS) {
    if (!refreshing) {
      refreshing = build().catch(() => {}).finally(() => (refreshing = null));
      ctx.waitUntil(refreshing);
    }
    return hit.v;
  }
  return build();
}

type DVTrip = { public_route: string; header: string; lanegate: string; departuretime: string; departurestatus: string;
  remarks: string; sched_dep_time: string; passload: string; vehicle_id: string };

async function stopDepartures(env: Env, ctx: ExecutionContext, stop: string) {
  const r = await call(env, ctx, "getBusDV", { stop, direction: "", route: "", IP: "", minutesRequested: "90", maxVariants: "0", sortMode: "" });
  const trips: DVTrip[] = r?.DVTrip ?? [];
  return {
    stop,
    message: (r?.message?.message ?? "").trim(),
    departures: trips.slice(0, 12).map((t) => ({
      route: (t.public_route ?? "").trim(), to: (t.header ?? "").trim(), time: t.departuretime ?? "",
      status: (t.departurestatus ?? "").trim(), live: !!(t.vehicle_id ?? "").trim(), gate: (t.lanegate ?? "").trim(),
    })),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fail(c: any, e: unknown) {
  if (e instanceof NotApproved || /missing user account/i.test(String(e)))
    return c.json({ error: "not_approved", message: "NJ Transit has not approved BusData access for this login yet (or the login is wrong)" }, 503);
  return c.json({ error: "upstream", message: String(e) }, 502);
}

export const njbus = new Hono<{ Bindings: Env }>()
  .use("*", async (c, next) => {
    if (!c.env.NJT_USERNAME || !c.env.NJT_PASSWORD) return c.json({ error: "no_key", message: "Add NJT_USERNAME / NJT_PASSWORD to worker/.dev.vars" }, 503);
    await next();
  })
  .get("/buses", async (c) => {
    const ctx = c.executionCtx as ExecutionContext;
    try { return c.json(await memo(ctx, "buses", 30, () => sharedBuses(c.env, ctx))); } catch (e) { return fail(c, e); }
  })
  .get("/stop/:code", async (c) => {
    const code = c.req.param("code");
    if (!/^\d{1,6}$/.test(code)) return c.json({ error: "bad_stop" }, 400);
    const ctx = c.executionCtx as ExecutionContext;
    try { return c.json(await memo(ctx, `stop:${code}`, 30, () => stopDepartures(c.env, ctx, code))); } catch (e) { return fail(c, e); }
  });
