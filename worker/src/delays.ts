import type { Hono } from "hono";
import { memo } from "./cache";
import type { Env } from "./index";

// Everything the Delays panel needs in one request (one call a minute per viewer instead of eight).
// Reads the other routes of this same Worker, so their caches and fallbacks still apply,
// and trims each answer down to what the panel shows.
export function mountDelays(app: Hono<{ Bindings: Env }>) {
  app.get("/delays", async (c) => {
    const ctx = c.executionCtx as ExecutionContext;
    const origin = new URL(c.req.url).origin;
    const get = async (path: string): Promise<any> => {
      try {
        const r = await app.fetch(new Request(`${origin}/api${path}`), c.env, ctx);
        return r.ok ? r.json() : null;
      } catch {
        return null;
      }
    };
    const v = await memo(ctx, "delays:v1", 60, async () => {
      const [alerts, rail, weather, airports, speeds, incidents, nj] = await Promise.all(
        ["/alerts", "/rail", "/city/weather", "/sky/airports", "/roads/speeds", "/roads/incidents", "/roads/nj"].map(get),
      );
      const trains: any[] = rail?.trains ?? [];
      return {
        updated: new Date().toISOString(),
        alerts: alerts ? { failed: alerts.failed, alerts: alerts.alerts } : null,
        rail: rail && {
          total: { L: trains.filter((t) => t.sys === "L").length, M: trains.filter((t) => t.sys === "M").length },
          late: trains.filter((t) => (t.delay ?? 0) >= 300).map((t) => ({ sys: t.sys, id: t.id, r: t.r, delay: t.delay })),
        },
        weather: weather && { conditions: weather.conditions, features: weather.features.map((f: any) => ({ properties: f.properties })) },
        airports: airports && { features: airports.features.filter((f: any) => f.properties.severity >= 2) },
        speeds: speeds && {
          asOf: speeds.asOf,
          slow: speeds.features
            .filter((f: any) => f.properties.mph > 0 && f.properties.mph < 15)
            .map((f: any) => ({ name: f.properties.name, mph: f.properties.mph, at: f.geometry.coordinates[0] })),
        },
        incidents: incidents && { features: incidents.features.filter((f: any) => f.properties.full === true || f.properties.kind === "incident") },
        nj: nj && { features: nj.features.filter((f: any) => f.properties.kind === "incident" || f.properties.kind === "congestion") },
      };
    });
    c.header("Cache-Control", "public, max-age=60");
    return c.json(v);
  });
}
