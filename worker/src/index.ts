import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { subway } from "./subway";
import { bus } from "./bus";
import { roads, flow } from "./roads";
import { sky } from "./sky";
import { city } from "./city";
import { njt } from "./njt";
import { ferry } from "./ferry";
import { pathTrains } from "./path";
import { njbus } from "./njbus";
import { rail } from "./rail";
import { alerts } from "./alerts";
import { mountDelays } from "./delays";
import { responseCache } from "./cache";

export type Env = {
  MTA_BUSTIME_KEY?: string;
  NY511_KEY?: string;
  AISSTREAM_KEY?: string;
  NJT_USERNAME?: string;
  NJT_PASSWORD?: string;
  TOMTOM_KEY?: string;
  PELYR_KEY?: string;
  // Shared NJ Transit sign-in tokens and bus list (see njtoken.ts, njbus.ts)
  TOKENS?: KVNamespace;
};

const app = new Hono<{ Bindings: Env }>().basePath("/api");

// Standard security headers on every API answer (the site's own pages get theirs from web/public/_headers)
app.use("*", secureHeaders({ crossOriginResourcePolicy: "same-origin" }));

// Every GET answer is kept in memory for its max-age (see cache.ts)
app.use("*", responseCache);

app.get("/health", (c) =>
  c.json({
    ok: true,
    time: new Date().toISOString(),
    keys: {
      mtaBusTime: !!c.env.MTA_BUSTIME_KEY,
      ny511: !!c.env.NY511_KEY,
      aisstream: !!c.env.AISSTREAM_KEY,
      njTransit: !!(c.env.NJT_USERNAME && c.env.NJT_PASSWORD),
      tomtom: !!c.env.TOMTOM_KEY,
      pelyr: !!c.env.PELYR_KEY,
    },
  }),
);

app.route("/subway", subway);
app.route("/bus", bus);
app.route("/roads", roads);
app.route("/flow", flow);
app.route("/sky", sky);
app.route("/city", city);
app.route("/njt", njt);
app.route("/ferry", ferry);
app.route("/path", pathTrains);
app.route("/njbus", njbus);
app.route("/rail", rail);
app.route("/alerts", alerts);
mountDelays(app);

export default app;
