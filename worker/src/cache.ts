// Shared edge cache: every viewer reuses one copy of each upstream feed
// until it is due for renewal, so upstream servers see a fixed request rate.
export async function cachedFetch(
  ctx: ExecutionContext,
  url: string,
  ttlSeconds: number,
  init?: RequestInit,
): Promise<Response> {
  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(url, { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;

  const upstream = await fetch(url, init);
  if (!upstream.ok) return upstream;
  const res = new Response(upstream.body, upstream);
  res.headers.set("Cache-Control", `public, max-age=${ttlSeconds}`);
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

const edge = () => (caches as unknown as { default: Cache }).default;

// Two cache layers. The edge cache (caches.default) is shared by everyone in a data centre,
// but it does nothing on a *.workers.dev address. The memory layer lives inside each running
// copy of the Worker: it works everywhere, and a busy copy serves many viewers from one fetch.
const MEM = new Map<string, { exp: number; v: unknown }>();
const LAST = new Map<string, { t: number; v: unknown }>(); // last good value, for upstream outages
const FLIGHT = new Map<string, Promise<unknown>>(); // one build at a time per key
const MEM_MAX = 400;
const remember = <V>(m: Map<string, V>, k: string, v: V) => {
  m.delete(k);
  m.set(k, v);
  if (m.size > MEM_MAX) m.delete(m.keys().next().value!);
};

// Cache a computed JSON payload under a synthetic key for `ttl` seconds.
// If the upstream feed fails, viewers get the last good copy (up to `staleMax` seconds old) instead of an error.
export async function memo<T>(ctx: ExecutionContext, key: string, ttl: number, build: () => Promise<T>, staleMax = 900): Promise<T> {
  const now = Date.now();
  const m = MEM.get(key);
  if (m && m.exp > now) return m.v as T;
  const pending = FLIGHT.get(key);
  if (pending) return pending as Promise<T>;
  const run = (async () => {
    const k = `https://cache.internal/${key}`;
    const last = `https://cache.internal/last/${key}`;
    const hit = await edge().match(k);
    if (hit) {
      const v = (await hit.json()) as T;
      remember(MEM, key, { exp: Date.now() + ttl * 1000, v });
      return v;
    }
    try {
      const v = await build();
      remember(MEM, key, { exp: Date.now() + ttl * 1000, v });
      remember(LAST, key, { t: Date.now(), v });
      const body = JSON.stringify(v);
      ctx.waitUntil(
        Promise.all([
          edge().put(k, new Response(body, { headers: { "Cache-Control": `public, max-age=${ttl}` } })),
          edge().put(last, new Response(JSON.stringify({ t: Date.now(), v }), { headers: { "Cache-Control": `public, max-age=${staleMax}` } })),
        ]).catch(() => {}),
      );
      return v;
    } catch (e) {
      const mem = LAST.get(key);
      if (mem && Date.now() - mem.t < staleMax * 1000) return mem.v as T;
      const prev = await edge().match(last);
      if (prev) {
        const { t, v } = (await prev.json()) as { t: number; v: T };
        if (Date.now() - t < staleMax * 1000) return v;
      }
      throw e;
    }
  })();
  FLIGHT.set(key, run);
  try {
    return await run;
  } finally {
    FLIGHT.delete(key);
  }
}

// Whole-response memory cache for GET /api/* JSON, keyed by path and query.
// Uses the route's own Cache-Control max-age, or the default below; "no-store" opts out.
// A 502 from a route is replaced by its last good answer when that is under 15 minutes old.
type Entry = { exp: number; at: number; body: string; type: string; cc: string };
const RESP = new Map<string, Entry>();
const RESP_LAST = new Map<string, Entry>();
const RESP_FLIGHT = new Map<string, Promise<Entry | null>>();
const DEFAULT_TTL: [RegExp, number][] = [
  [/^\/api\/roads\/cameras/, 3600],
  [/^\/api\/city\/weather/, 300],
  [/^\/api\/sky\/airports/, 120],
  [/^\/api\/sky\/aircraft/, 10],
  [/^\/api\/(roads|city|sky|njt|njbus)\//, 60],
];
const ttlFor = (path: string, cc: string | null) => {
  if (cc && /no-store|private/.test(cc)) return 0;
  const m = cc?.match(/max-age=(\d+)/);
  if (m) return Number(m[1]);
  return DEFAULT_TTL.find(([re]) => re.test(path))?.[1] ?? 0;
};
const send = (e: Entry, stale = false) =>
  new Response(e.body, { headers: { "Content-Type": e.type, "Cache-Control": e.cc, ...(stale ? { "X-Served-Stale": "1" } : {}) } });

// Only query parameters a route actually reads are part of the cache key, so adding
// random ones (?x=123) can't skip the cache and make every request hit the agencies.
const QUERY_PARAMS = ["bbox"];
const cacheKey = (url: URL) => {
  const kept = QUERY_PARAMS.filter((k) => url.searchParams.has(k)).map((k) => `${k}=${url.searchParams.get(k)}`);
  return url.pathname + (kept.length ? `?${kept.join("&")}` : "");
};

export const responseCache = async (c: { req: { method: string; url: string }; res: Response }, next: () => Promise<void>) => {
  const url = new URL(c.req.url);
  if (c.req.method !== "GET" || url.pathname === "/api/health") return next();
  const key = cacheKey(url);
  const hit = RESP.get(key);
  if (hit && hit.exp > Date.now()) {
    c.res = send(hit);
    return;
  }
  const pending = RESP_FLIGHT.get(key);
  if (pending) {
    const e = await pending;
    if (e) {
      c.res = send(e);
      return;
    }
  }
  let done!: (e: Entry | null) => void;
  RESP_FLIGHT.set(key, new Promise((r) => (done = r)));
  let entry: Entry | null = null;
  try {
    await next();
    const res = c.res;
    const type = res.headers.get("Content-Type") ?? "";
    const ttl = ttlFor(url.pathname, res.headers.get("Cache-Control"));
    if (res.status === 200 && ttl > 0 && type.includes("json")) {
      const now = Date.now();
      entry = { exp: now + ttl * 1000, at: now, body: await res.clone().text(), type, cc: `public, max-age=${ttl}` };
      remember(RESP, key, entry);
      remember(RESP_LAST, key, entry);
      c.res = send(entry);
    } else if (res.status === 502 || res.status === 500) {
      const last = RESP_LAST.get(key);
      if (last && Date.now() - last.at < 15 * 60 * 1000) c.res = send(last, true);
    }
  } finally {
    done(entry);
    RESP_FLIGHT.delete(key);
  }
};
