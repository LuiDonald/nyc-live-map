import { Hono } from "hono";
import type { Env } from "./index";

// PATH arrivals from the Port Authority's RidePATH feed (the same JSON the
// RidePATH app reads; unofficial, no key). Countdown per station and direction.
const TTL = 15;
export type PathArrival = { dir: string; target: string; secs: number; colors: string[]; head: string };

export const pathTrains = new Hono<{ Bindings: Env }>().get("/", async (c) => {
  try {
    const r = await fetch("https://www.panynj.gov/bin/portauthority/ridepath.json", {
      headers: { "User-Agent": "Mozilla/5.0 (nyc-live-map prototype)" },
      cf: { cacheTtl: TTL, cacheEverything: true },
    } as RequestInit);
    if (!r.ok) throw new Error(`RidePATH ${r.status}`);
    const j = (await r.json()) as { results: { consideredStation: string; destinations: { label: string; messages: any[] }[] }[] };
    const stations: Record<string, PathArrival[]> = {};
    for (const s of j.results ?? []) {
      stations[s.consideredStation] = (s.destinations ?? []).flatMap((d) =>
        (d.messages ?? []).map((m) => ({
          dir: d.label, // ToNY / ToNJ
          target: m.target,
          secs: Number(m.secondsToArrival),
          colors: String(m.lineColor ?? "").split(",").map((x: string) => "#" + x.trim().toLowerCase()).filter((x: string) => /^#[0-9a-f]{3,8}$/.test(x)),
          head: m.headSign ?? "",
        })),
      );
    }
    c.header("Cache-Control", `public, max-age=${TTL}`);
    return c.json({ updated: Math.floor(Date.now() / 1000), stations });
  } catch (e) {
    return c.json({ error: "upstream", message: String(e) }, 502);
  }
});
