import { Hono } from "hono";

export type Env = {
  MTA_BUSTIME_KEY?: string;
  NY511_KEY?: string;
  AISSTREAM_KEY?: string;
  NJT_USERNAME?: string;
  NJT_PASSWORD?: string;
};

const app = new Hono<{ Bindings: Env }>().basePath("/api");

app.get("/health", (c) =>
  c.json({
    ok: true,
    time: new Date().toISOString(),
    keys: {
      mtaBusTime: !!c.env.MTA_BUSTIME_KEY,
      ny511: !!c.env.NY511_KEY,
      aisstream: !!c.env.AISSTREAM_KEY,
      njTransit: !!(c.env.NJT_USERNAME && c.env.NJT_PASSWORD),
    },
  }),
);

// Phase 1+ feed routes are added here, e.g. app.route("/subway", subway)

export default app;
