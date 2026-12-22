import { Hono } from "hono";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { memo as sharedMemo } from "./cache";
import { sharedToken } from "./njtoken";
import { boardStop, joinFeeds, type NjFeed, type NjStop } from "./njttrains";
import type { Env } from "./index";

const { transit_realtime } = GtfsRealtimeBindings;

// NJ Transit rail. Every method is a multipart POST to
// https://raildata.njtransit.com/api/<api>/<method>, in two APIs with separate sign-ins:
//   TrainData: JSON (running trains, station departures); fields follow jtarrio/raildata
//   GTFSRT: GTFS-realtime protobuf (real positions, expected times at every stop)
// Each API gives only about 5 new tokens a day, so tokens are shared through KV (see njtoken.ts).
// "Missing user account" means NJ Transit hasn't approved the API request for this login yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const njtError = (c: any, e: unknown) =>
  /missing user account/i.test(String(e))
    ? c.json({ error: "not_approved", message: "NJ Transit has not approved RailData access for this login yet" }, 503)
    : c.json({ error: "upstream", message: String(e) }, 502);

const BASE = "https://raildata.njtransit.com/api";
type Api = "TrainData" | "GTFSRT";
const TOKEN_NAME: Record<Api, string> = { TrainData: "njt", GTFSRT: "njt-gtfsrt" };

async function send(api: Api, method: string, fields: Record<string, string>) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  const res = await fetch(`${BASE}/${api}/${method}`, { method: "POST", body });
  return { status: res.status, date: res.headers.get("Date"), bytes: new Uint8Array(await res.arrayBuffer()) };
}

function parse(method: string, status: number, bytes: Uint8Array) {
  const text = new TextDecoder().decode(bytes);
  let json: any;
  try { json = JSON.parse(text); } catch { throw new Error(`NJT ${method} ${status}: ${text.slice(0, 120)}`); }
  if (json?.errorMessage) throw new Error(`NJT ${method}: ${json.errorMessage}`);
  return json;
}

const token = (env: Env, api: Api, stale?: string) =>
  sharedToken(env, TOKEN_NAME[api], async () => {
    const r = await send(api, "getToken", { username: env.NJT_USERNAME!, password: env.NJT_PASSWORD! });
    const j = parse("getToken", r.status, r.bytes);
    if (!j?.UserToken) throw new Error("NJT sign-in failed (check NJT_USERNAME / NJT_PASSWORD)");
    return j.UserToken as string;
  }, stale);

// Call with the shared token; on "Invalid token" get a new one once.
async function call<T>(env: Env, api: Api, method: string, fields: Record<string, string>, read: (r: Awaited<ReturnType<typeof send>>) => T): Promise<T> {
  const t = await token(env, api);
  try {
    return read(await send(api, method, { token: t, ...fields }));
  } catch (e) {
    if (!/invalid token/i.test(String(e))) throw e;
    return read(await send(api, method, { token: await token(env, api, t), ...fields }));
  }
}

const getJson = (env: Env, method: string, fields: Record<string, string> = {}) =>
  call(env, "TrainData", method, fields, (r) => ({ json: parse(method, r.status, r.bytes), date: r.date }));
const getFeed = (env: Env, method: string) =>
  call(env, "GTFSRT", method, {}, (r) => {
    if (r.status !== 200 || r.bytes[0] === 0x7b) parse(method, r.status, r.bytes); // errors come back as JSON
    if (r.status !== 200) throw new Error(`NJT ${method} ${r.status}`);
    return transit_realtime.FeedMessage.decode(r.bytes);
  });

const memo = <T,>(ctx: ExecutionContext, key: string, ttl: number, build: () => Promise<T>) => sharedMemo(ctx, `njt/${key}`, ttl, build);

// All live trains, at most 20 s old. `skew` corrects this machine's clock to NJ Transit's.
const liveTrains = (env: Env, ctx: ExecutionContext) =>
  memo(ctx, "live:v1", 20, async (): Promise<NjFeed & { skew: number }> => {
    const [vehicles, updates, positions] = await Promise.all([
      getJson(env, "getVehicleData"),
      getFeed(env, "getTripUpdates"),
      getFeed(env, "getVehiclePositions").catch(() => null), // without it, trains are placed by their stop times
    ]);
    const here = Date.now() / 1000, there = Date.parse(vehicles.date ?? "") / 1000 || here;
    return { ...joinFeeds(vehicles.json ?? [], updates, positions, Math.round(there)), skew: there - here };
  });

// The two ends of the commute: station code on the departure boards, stop id in the GTFS feeds
const EDISON = { code: "ED", id: "38" };
const PENN = { code: "NY", id: "105" };

export type Departure = { train: string; line: string; dest: string; time: string; track: string; status: string; lateMin: number; color: string; arrives: NjStop | null };

// A station's next trains that also stop at `to`, with the board's own time there
function departures(r: any, to: typeof EDISON): Departure[] {
  return (r?.ITEMS ?? []).flatMap((i: any) => {
    const stop = i.STOPS?.find((s: any) => s.STATION_2CHAR === to.code);
    return stop ? [{
      train: i.TRAIN_ID ?? "", line: i.LINEABBREVIATION || i.LINE || "", dest: (i.DESTINATION ?? "").replace(/\s*-SEC.*$/, ""),
      time: i.SCHED_DEP_DATE ?? "", track: i.TRACK ?? "", status: (i.STATUS ?? "").trim(),
      lateMin: Math.round(Number(i.SEC_LATE ?? 0) / 60), color: i.BACKCOLOR ?? "",
      arrives: boardStop(to.id, stop, Number(i.SEC_LATE ?? 0)),
    }] : [];
  });
}

const noKey = { error: "no_key", message: "Add NJT_USERNAME and NJT_PASSWORD to worker/.dev.vars" };
const hasKey = (env: Env) => !!(env.NJT_USERNAME && env.NJT_PASSWORD);

export const njt = new Hono<{ Bindings: Env }>()
  // Running trains: last reported position and the times at each stop. The browser works out where
  // each one is now (web/src/njtrain.ts). Not cached downstream: an older copy would move trains backwards.
  .get("/trains", async (c) => {
    if (!hasKey(c.env)) return c.json(noKey, 503);
    try {
      const { updated, trains, skew } = await liveTrains(c.env, c.executionCtx as ExecutionContext);
      c.header("Cache-Control", "no-store");
      return c.json({ now: Math.round(Date.now() / 1000 + skew), updated, trains });
    } catch (e) {
      return njtError(c, e);
    }
  })
  // Edison <-> New York Penn: next trains each way, with the expected time at both ends
  .get("/commute", async (c) => {
    if (!hasKey(c.env)) return c.json(noKey, 503);
    const ctx = c.executionCtx as ExecutionContext;
    try {
      const [board, live] = await Promise.all([
        memo(ctx, "commute:v2", 30, async () => {
          const [ed, ny] = await Promise.all([EDISON, PENN].map(({ code }) => getJson(c.env, "getTrainSchedule", { station: code })));
          return {
            toNY: departures(ed.json, PENN).filter((d) => /new york|penn/i.test(d.dest)).slice(0, 4),
            toEdison: departures(ny.json, EDISON).slice(0, 4),
          };
        }),
        liveTrains(c.env, ctx).catch(() => null), // the departure list still works without it
      ]);
      // The live feed's times win; the board covers later trains the feed doesn't list yet
      const withTimes = (list: Departure[], from: string, to: string) =>
        list.map((d) => {
          const at = (id: string) => live?.upcoming[d.train]?.find((s) => s[0] === id);
          return { ...d, leaves: at(from) ?? null, arrives: at(to) ?? d.arrives, cancelled: !!live?.cancelled.includes(d.train) };
        });
      c.header("Cache-Control", "no-store");
      return c.json({ toNY: withTimes(board.toNY, EDISON.id, PENN.id), toEdison: withTimes(board.toEdison, PENN.id, EDISON.id) });
    } catch (e) {
      return njtError(c, e);
    }
  });
