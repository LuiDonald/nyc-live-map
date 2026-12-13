import { Hono } from "hono";
import type { Env } from "./index";

// Service alerts from every transit agency in the region, in one shape:
// what is delayed, cancelled, suspended or detoured right now, plus planned work in effect.
// No keys needed: MTA's alert feed, NJ Transit's advisory RSS and the Port Authority's PATH alerts are public.

export type Sys = "subway" | "bus" | "lirr" | "mnr" | "njt-rail" | "njt-bus" | "njt-lr" | "path";
export type Alert = {
  id: string;
  sys: Sys;
  routes: string[]; // subway: "N"; bus: "Q26"; LIRR/Metro-North: "L1" / "M2" (as in rail-net.json)
  type: string; // agency's own label, e.g. "Delays", "Detour", "Planned - Part Suspended"
  sev: 1 | 2 | 3; // 3 = suspended / severe, 2 = delays / cancellations, 1 = detours and minor
  planned: boolean;
  title: string;
  detail?: string;
  since?: number; // unix seconds
  link?: string;
};

const edge = () => (caches as unknown as { default: Cache }).default;
async function memo<T>(ctx: ExecutionContext, key: string, ttl: number, build: () => Promise<T>): Promise<T> {
  const k = `https://cache.internal/${key}`;
  const hit = await edge().match(k);
  if (hit) return hit.json();
  const value = await build();
  ctx.waitUntil(edge().put(k, new Response(JSON.stringify(value), { headers: { "Cache-Control": `public, max-age=${ttl}` } })));
  return value;
}

const UA = { "User-Agent": "nyc-live-map (personal, non-commercial)" };
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

// ---- MTA: subway, buses, LIRR, Metro-North (GTFS-RT alerts with MTA's "Mercury" extension, JSON form)
const MTA = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/camsys%2Fall-alerts.json";
// Labels that don't affect how long a trip takes
const MTA_SKIP = /^(Boarding Change|Station Notice|Extra Service|Special Notice|Special Schedule|.*Schedule|Planned - Extra Service)$/i;
function mtaSev(type: string): 1 | 2 | 3 {
  if (/suspend|severe|no service/i.test(type)) return 3;
  if (/delay|cancel|reduced|skipped|reroute|express|local|substitute/i.test(type)) return 2;
  return 1; // detours, information outages
}
const text = (t: any) => (t?.translation ?? []).find((x: any) => x.language === "en")?.text ?? t?.translation?.[0]?.text ?? "";

async function mta(now: number): Promise<Alert[]> {
  const r = await fetch(MTA, { headers: UA });
  if (!r.ok) throw new Error(`MTA alerts ${r.status}`);
  const d: any = await r.json();
  const out: Alert[] = [];
  for (const e of d.entity ?? []) {
    const a = e.alert;
    if (!a) continue;
    const m = a["transit_realtime.mercury_alert"] ?? {};
    const type: string = m.alert_type ?? "Alert";
    if (MTA_SKIP.test(type)) continue;
    const periods: any[] = a.active_period ?? [];
    if (periods.length && !periods.some((p) => (p.start ?? 0) <= now && now <= (p.end ?? Infinity))) continue;
    // One MTA alert can cover several agencies (rare); split by system so each lands in its own group
    const bySys = new Map<Sys, Set<string>>();
    for (const ie of a.informed_entity ?? []) {
      const ag = ie.agency_id;
      const sys: Sys | null = ag === "MTASBWY" ? "subway" : ag === "MTA NYCT" || ag === "MTABC" ? "bus" : ag === "LI" ? "lirr" : ag === "MNR" ? "mnr" : null;
      if (!sys) continue;
      const set = bySys.get(sys) ?? new Set<string>();
      if (ie.route_id) set.add(sys === "lirr" ? `L${ie.route_id}` : sys === "mnr" ? `M${ie.route_id}` : ie.route_id);
      bySys.set(sys, set);
    }
    const planned = /^planned/i.test(type);
    for (const [sys, routes] of bySys) {
      out.push({
        id: `${e.id}:${sys}`,
        sys,
        routes: [...routes],
        type: !planned && RECOVERED.test(text(a.header_text)) ? "Recovering" : type.replace(/^Planned - /, ""),
        sev: planned || RECOVERED.test(text(a.header_text)) ? 1 : mtaSev(type),
        planned,
        title: clip(text(a.header_text).replace(/\s+/g, " ").trim(), 260),
        detail: clip(text(a.description_text).trim(), 600) || undefined,
        since: m.updated_at ?? m.created_at ?? periods[0]?.start,
      });
    }
  }
  return out;
}

// ---- NJ Transit advisories (RSS). <advisoryAlert>0</advisoryAlert> marks a live travel alert,
// 1 a planned service change, empty a station notice (elevators, parking), which we skip.
const NJT_FEEDS: [Sys, string][] = [
  ["njt-rail", "https://www.njtransit.com/rss/RailAdvisories_feed.xml"],
  ["njt-bus", "https://www.njtransit.com/rss/BusAdvisories_feed.xml"],
  ["njt-lr", "https://www.njtransit.com/rss/LightRailAdvisories_feed.xml"],
];
const decode = (s: string) => {
  let out = s;
  for (let i = 0; i < 2; i++) // NJT double-escapes some entities ("&amp;amp;")
    out = out
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&#0*39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&");
  return out.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
};
const tag = (item: string, name: string) => item.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim() ?? "";

// "Dec 13, 2026 12:20:55 AM" in New York time -> unix seconds
function nyTime(s: string): number | undefined {
  const m = s.match(/^(\w{3}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}):(\d{2}) (AM|PM)$/);
  if (!m) return undefined;
  const mon = "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(m[1]) / 3;
  let h = Number(m[4]) % 12;
  if (m[7] === "PM") h += 12;
  const asUtc = Date.UTC(Number(m[3]), mon, Number(m[2]), h, Number(m[5]), Number(m[6]));
  // New York's offset at that moment ("GMT-5" or "GMT-4")
  const off = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "shortOffset" })
    .formatToParts(new Date(asUtc))
    .find((p) => p.type === "timeZoneName")?.value.match(/GMT([+-]\d+)/)?.[1];
  return Math.round((asUtc - Number(off ?? -5) * 3600000) / 1000);
}

// The first "H:MM AM/PM" in an alert about one train is its departure; 90 minutes later it has arrived.
function trainGone(title: string, posted: number, now: number): boolean {
  if (!/train #?\d+/i.test(title)) return false;
  const m = title.match(/(\d{1,2}):(\d{2}) ?(AM|PM)/i);
  if (!m) return false;
  // Clock time on the posting day, in New York time; a time well before the post means after midnight
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" }).format(new Date(posted * 1000));
  let t = nyTime(`${day} ${m[1]}:${m[2]}:00 ${m[3].toUpperCase()}`);
  if (t == null) return false;
  if (t < posted - 3 * 3600) t += 86400;
  return now > t + 90 * 60;
}

const RECOVERED = /no longer|resumed|back to normal|running normally|on or close to schedule|good service/i;

function njtSev(t: string): 1 | 2 | 3 {
  if (RECOVERED.test(t)) return 1;
  if (/suspend|no service|not operating|bus(es)? replac|shuttle bus/i.test(t)) return 3;
  if (/delay|cancel|late|congest|crowd|signal|disabled|police|fire|medical|weather|subject to/i.test(t)) return 2;
  return 1;
}

async function njt(sys: Sys, url: string, now: number): Promise<Alert[]> {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`${sys} ${r.status}`);
  const xml = await r.text();
  // The bus feed repeats one advisory per route ("BUS 22 - …", "BUS 89 - …"): merge by link
  const merged = new Map<string, Alert>();
  for (const item of xml.match(/<item>[\s\S]*?<\/item>/g) ?? []) {
    const flag = tag(item, "advisoryAlert");
    if (flag !== "0" && flag !== "1") continue;
    const live = flag === "0";
    const since = nyTime(tag(item, "pubDate"));
    // Live alerts are posted and left in the feed; after a few hours they describe the past
    if (live && since && now - since > (sys === "njt-bus" ? 12 : 4) * 3600) continue;
    const title = decode(tag(item, "description"));
    if (!title) continue;
    // Planned items that only announce service extras or fares don't explain a delay
    if (!live && !/delay|cancel|suspend|detour|change|replac|closed|shuttle|single.track|track ?work|maintenance/i.test(title)) continue;
    // "the 10:07 PM departure from PSNY … is cancelled": once that train has come and gone, so has the alert
    if (live && since && trainGone(title, since, now)) continue;
    const link = decode(tag(item, "link")) || tag(item, "guid");
    const route = tag(item, "title").match(/^BUS ([\w-]+) -/)?.[1];
    const prev = merged.get(link || title);
    if (prev) {
      if (route && !prev.routes.includes(route)) prev.routes.push(route);
      continue;
    }
    merged.set(link || title, {
      id: `${sys}:${link || title}`,
      sys,
      routes: route ? [route] : [],
      type: live ? (RECOVERED.test(title) ? "Recovering" : /cancel/i.test(title) ? "Cancellation" : /detour/i.test(title) ? "Detour" : /delay|late/i.test(title) ? "Delays" : "Alert") : "Service change",
      sev: live ? njtSev(title) : 1,
      planned: !live,
      title: clip(title, 700), // NJT has no separate description: keep the whole message
      since,
      link: link.startsWith("https://www.njtransit.com/") ? link : undefined,
    });
  }
  return [...merged.values()];
}

// ---- PATH (Port Authority alert system; unofficial endpoint behind panynj.gov)
const PATH = "https://www.panynj.gov/bin/portauthority/everbridge/incidents?status=All&department=Path";
async function path(now: number): Promise<Alert[]> {
  const r = await fetch(PATH, { headers: UA });
  if (!r.ok) throw new Error(`PATH alerts ${r.status}`);
  const d: any = await r.json();
  const out: Alert[] = [];
  for (const it of Array.isArray(d?.data) ? d.data : []) {
    // The shape isn't documented: read the usual fields wherever they sit
    const msg = it.incidentMessage ?? it;
    const body = decode(String(msg.preMessage ?? msg.message ?? msg.subject ?? msg.title ?? ""));
    if (!body) continue;
    const t = Date.parse(it.modifiedDate ?? it.lastModifiedDate ?? it.createdDate ?? "");
    const since = Number.isFinite(t) ? Math.round(t / 1000) : undefined;
    if (since && now - since > 6 * 3600) continue;
    out.push({
      id: `path:${it.id ?? body.slice(0, 40)}`,
      sys: "path",
      routes: [],
      type: /delay/i.test(body) ? "Delays" : /suspend/i.test(body) ? "Suspended" : "Alert",
      sev: njtSev(body),
      planned: false,
      title: clip(body, 700),
      since,
    });
  }
  return out;
}

async function all() {
  const now = Math.round(Date.now() / 1000);
  const sources: [string, () => Promise<Alert[]>][] = [
    ["MTA", () => mta(now)],
    ...NJT_FEEDS.map(([sys, url]) => [sys, () => njt(sys, url, now)] as [string, () => Promise<Alert[]>]),
    ["PATH", () => path(now)],
  ];
  const results = await Promise.allSettled(sources.map(([, f]) => f()));
  const alerts: Alert[] = [];
  const failed: string[] = [];
  results.forEach((r, i) => (r.status === "fulfilled" ? alerts.push(...r.value) : failed.push(sources[i][0])));
  alerts.sort((a, b) => Number(a.planned) - Number(b.planned) || b.sev - a.sev || (b.since ?? 0) - (a.since ?? 0));
  return { updated: new Date().toISOString(), failed, alerts };
}

export const alerts = new Hono<{ Bindings: Env }>();
alerts.get("/", async (c) => {
  try {
    const v = await memo(c.executionCtx as ExecutionContext, "alerts:v3", 60, all);
    if (v.failed.length === 5) return c.json({ error: "upstream", message: "No alert feed answered" }, 502);
    c.header("Cache-Control", "public, max-age=60");
    return c.json(v);
  } catch (e) {
    return c.json({ error: "upstream", message: String(e) }, 502);
  }
});
