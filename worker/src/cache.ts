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

// Cache a computed JSON payload under a synthetic key for `ttl` seconds.
// A second copy is kept as the "last good" answer: if the upstream feed fails,
// viewers get that copy (up to `staleMax` seconds old) instead of an error.
export async function memo<T>(ctx: ExecutionContext, key: string, ttl: number, build: () => Promise<T>, staleMax = 900): Promise<T> {
  const k = `https://cache.internal/${key}`;
  const last = `https://cache.internal/last/${key}`;
  const hit = await edge().match(k);
  if (hit) return hit.json();
  try {
    const v = await build();
    const body = JSON.stringify(v);
    ctx.waitUntil(
      Promise.all([
        edge().put(k, new Response(body, { headers: { "Cache-Control": `public, max-age=${ttl}` } })),
        edge().put(last, new Response(JSON.stringify({ t: Date.now(), v }), { headers: { "Cache-Control": `public, max-age=${staleMax}` } })),
      ]),
    );
    return v;
  } catch (e) {
    const prev = await edge().match(last);
    if (prev) {
      const { t, v } = (await prev.json()) as { t: number; v: T };
      if (Date.now() - t < staleMax * 1000) return v;
    }
    throw e;
  }
}
