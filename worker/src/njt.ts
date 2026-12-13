import { Hono } from "hono";
import type { Env } from "./index";

// NJ Transit RailData API. Every method is a multipart POST to
// https://raildata.njtransit.com/api/TrainData/<method>. Sign in once with
// getToken (username/password) and reuse the token: NJ Transit limits how
// often tokens can be requested, so it is cached for 20 hours.
// Endpoint and field names follow the open-source jtarrio/raildata client;
// they are untested here until NJT_USERNAME / NJT_PASSWORD are set.
// "Missing user account" means NJ Transit hasn't approved the API request for this login yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const njtError = (c: any, e: unknown) =>
  /missing user account/i.test(String(e))
    ? c.json({ error: "not_approved", message: "NJ Transit has not approved RailData access for this login yet" }, 503)
    : c.json({ error: "upstream", message: String(e) }, 502);

const BASE = "https://raildata.njtransit.com/api/TrainData";
const edge = () => (caches as unknown as { default: Cache }).default;
const ck = (k: string) => `https://cache.internal/njt/${k}`;

async function post(method: string, fields: Record<string, string>) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  const res = await fetch(`${BASE}/${method}`, { method: "POST", body });
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { throw new Error(`NJT ${method} ${res.status}: ${text.slice(0, 120)}`); }
  if (json?.errorMessage) throw new Error(`NJT ${method}: ${json.errorMessage}`);
  return json;
}

async function token(env: Env, ctx: ExecutionContext, fresh = false): Promise<string> {
  if (!fresh) {
    const hit = await edge().match(ck("token"));
    if (hit) return (await hit.json() as { t: string }).t;
  }
  const r = await post("getToken", { username: env.NJT_USERNAME!, password: env.NJT_PASSWORD! });
  if (!r?.UserToken) throw new Error("NJT sign-in failed (check NJT_USERNAME / NJT_PASSWORD)");
  ctx.waitUntil(edge().put(ck("token"), new Response(JSON.stringify({ t: r.UserToken }), { headers: { "Cache-Control": "public, max-age=72000" } })));
  return r.UserToken;
}

// Call with the cached token; on "Invalid token" sign in again once.
async function call(env: Env, ctx: ExecutionContext, method: string, fields: Record<string, string> = {}) {
  try {
    return await post(method, { token: await token(env, ctx), ...fields });
  } catch (e) {
    if (!/invalid token/i.test(String(e))) throw e;
    return post(method, { token: await token(env, ctx, true), ...fields });
  }
}

async function memo<T>(ctx: ExecutionContext, key: string, ttl: number, build: () => Promise<T>): Promise<T> {
  const hit = await edge().match(ck(key));
  if (hit) return hit.json();
  const v = await build();
  ctx.waitUntil(edge().put(ck(key), new Response(JSON.stringify(v), { headers: { "Cache-Control": `public, max-age=${ttl}` } })));
  return v;
}

export type Departure = { train: string; line: string; dest: string; time: string; track: string; status: string; lateMin: number; color: string; stops?: string[] };

function departures(r: any): Departure[] {
  return (r?.ITEMS ?? []).map((i: any) => ({
    train: i.TRAIN_ID ?? "", line: i.LINEABBREVIATION || i.LINE || "", dest: (i.DESTINATION ?? "").replace(/\s*-SEC.*$/, ""),
    time: i.SCHED_DEP_DATE ?? "", track: i.TRACK ?? "", status: (i.STATUS ?? "").trim(),
    lateMin: Math.round(Number(i.SEC_LATE ?? 0) / 60), color: i.BACKCOLOR ?? "",
    stops: Array.isArray(i.STOPS) ? i.STOPS.map((s: any) => s.STATION_2CHAR) : undefined,
  }));
}

const noKey = { error: "no_key", message: "Add NJT_USERNAME and NJT_PASSWORD to worker/.dev.vars" };
const hasKey = (env: Env) => !!(env.NJT_USERNAME && env.NJT_PASSWORD);

export const njt = new Hono<{ Bindings: Env }>()
  // Live train positions
  .get("/trains", async (c) => {
    if (!hasKey(c.env)) return c.json(noKey, 503);
    const ctx = c.executionCtx as ExecutionContext;
    try {
      return c.json(await memo(ctx, "trains", 30, async () => {
        const rows = (await call(c.env, ctx, "getVehicleData")) as any[];
        return {
          type: "FeatureCollection",
          features: (rows ?? [])
            .filter((v) => Number(v.LATITUDE) && Number(v.LONGITUDE))
            .map((v) => ({
              type: "Feature",
              properties: { id: v.ID, line: v.TRAIN_LINE, dir: v.DIRECTION, next: v.NEXT_STOP, lateMin: Math.round(Number(v.SEC_LATE ?? 0) / 60) },
              geometry: { type: "Point", coordinates: [Number(v.LONGITUDE), Number(v.LATITUDE)] },
            })),
        };
      }));
    } catch (e) {
      return njtError(c, e);
    }
  })
  // Edison <-> New York Penn: next trains each way
  .get("/commute", async (c) => {
    if (!hasKey(c.env)) return c.json(noKey, 503);
    const ctx = c.executionCtx as ExecutionContext;
    try {
      return c.json(await memo(ctx, "commute", 60, async () => {
        const [ed, ny] = await Promise.all([
          call(c.env, ctx, "getTrainSchedule19Rec", { station: "ED" }),
          call(c.env, ctx, "getTrainSchedule", { station: "NY" }),
        ]);
        const toNY = departures(ed).filter((d) => /new york|penn/i.test(d.dest)).slice(0, 4);
        // From Penn, keep trains that actually stop at Edison
        const toEdison = departures(ny).filter((d) => d.stops?.includes("ED")).map(({ stops, ...d }) => d).slice(0, 4);
        return { toNY, toEdison };
      }));
    } catch (e) {
      return njtError(c, e);
    }
  });
