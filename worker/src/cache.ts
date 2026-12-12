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
