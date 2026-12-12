import * as maplibregl from "maplibre-gl";
import type { FeatureCollection, Feature } from "geojson";
import type { MapLayer } from "./types";
import { esc } from "./polled";

type Service = { days: number[]; start: string; end: string; add: string[]; remove: string[] };
type Trip = [route: string, service: string, headsign: string, stops: [string, number][], id: string];
type Net = {
  routes: Record<string, { name: string; short: string; color: string; text: string }>;
  stops: Record<string, [number, number, string]>;
  services: Record<string, Service>;
  trips: Trip[];
  segments: Record<string, [number, number][]>;
  piers: FeatureCollection;
};
type Live = { boats: { trip: string; route: string; lon: number; lat: number; brg: number; name: string }[]; delays: Record<string, number> };

let net: Net | null = null;
let live: Live = { boats: [], delays: {} };
let timers: number[] = [];
let popup: maplibregl.Popup | null = null;
const handlers: [string, string, (e: maplibregl.MapLayerMouseEvent) => void][] = [];

// Timetables are in New York local time
function nyNow() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", weekday: "short" })
      .formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}${parts.month}${parts.day}`;
  const dow = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday);
  return { date, dow, secs: +parts.hour * 3600 + +parts.minute * 60 + +parts.second };
}
function shiftDate(date: string, days: number) {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8) + days));
  return { date: d.toISOString().slice(0, 10).replace(/-/g, ""), dow: (d.getUTCDay() + 6) % 7 };
}
function runs(s: Service | undefined, date: string, dow: number) {
  if (!s) return false;
  if (s.remove.includes(date)) return false;
  if (s.add.includes(date)) return true;
  return !!s.days[dow] && (!s.start || date >= s.start) && (!s.end || date <= s.end);
}

// Trips running today, plus yesterday's trips that run past midnight (times > 24:00)
function activeTrips() {
  const { date, dow, secs } = nyNow();
  const y = shiftDate(date, -1);
  const out: { t: Trip; now: number }[] = [];
  for (const t of net!.trips) {
    const svc = net!.services[t[1]];
    const first = t[3][0][1], last = t[3][t[3].length - 1][1];
    if (runs(svc, date, dow) && secs >= first - 60 && secs <= last + 60) out.push({ t, now: secs });
    else if (runs(svc, y.date, y.dow) && secs + 86400 >= first && secs + 86400 <= last) out.push({ t, now: secs + 86400 });
  }
  return out;
}

function along(c: [number, number][], f: number): [number, number] {
  if (f <= 0) return c[0];
  if (f >= 1) return c[c.length - 1];
  const L: number[] = []; let T = 0;
  for (let i = 1; i < c.length; i++) { const l = Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]); L.push(l); T += l; }
  let d = f * T;
  for (let i = 0; i < L.length; i++) {
    if (d <= L[i]) { const k = L[i] ? d / L[i] : 0; return [c[i][0] + (c[i + 1][0] - c[i][0]) * k, c[i][1] + (c[i + 1][1] - c[i][1]) * k]; }
    d -= L[i];
  }
  return c[c.length - 1];
}
function bearing(a: [number, number], b: [number, number]) {
  const y = Math.sin(((b[0] - a[0]) * Math.PI) / 180) * Math.cos((b[1] * Math.PI) / 180);
  const x = Math.cos((a[1] * Math.PI) / 180) * Math.sin((b[1] * Math.PI) / 180) - Math.sin((a[1] * Math.PI) / 180) * Math.cos((b[1] * Math.PI) / 180) * Math.cos(((b[0] - a[0]) * Math.PI) / 180);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function boatFeatures(): FeatureCollection {
  const features: Feature[] = [];
  const liveTrips = new Set(live.boats.map((b) => b.trip));
  for (const { t, now } of activeTrips()) {
    if (liveTrips.has(t[4])) continue; // the live feed has this boat
    const delay = live.delays[t[4]] ?? 0;
    const at = now - delay;
    const seq = t[3];
    let i = seq.findIndex(([, d]) => d >= at);
    if (i < 0) i = seq.length - 1;
    let xy: [number, number], brg = 0;
    if (i === 0) xy = [net!.stops[seq[0][0]][0], net!.stops[seq[0][0]][1]];
    else {
      const [a, ta] = seq[i - 1], [b, tb] = seq[i];
      const seg = net!.segments[`${a}>${b}`] ?? [[net!.stops[a][0], net!.stops[a][1]], [net!.stops[b][0], net!.stops[b][1]]];
      const f = (at - ta) / Math.max(60, tb - ta);
      xy = along(seg, f);
      brg = bearing(along(seg, Math.max(0, f - 0.02)), along(seg, Math.min(1, f + 0.02)));
    }
    const r = net!.routes[t[0]];
    features.push({ type: "Feature", properties: { trip: t[4], route: t[0], color: r?.color ?? "#1d9bf0", head: t[2], brg, src: "timetable" }, geometry: { type: "Point", coordinates: xy } });
  }
  for (const b of live.boats) {
    const t = net!.trips.find((x) => x[4] === b.trip);
    const r = net!.routes[b.route || t?.[0] || ""];
    features.push({ type: "Feature", properties: { trip: b.trip, route: b.route || t?.[0] || "", color: r?.color ?? "#1d9bf0", head: t?.[2] ?? "", brg: b.brg, src: "live", name: b.name }, geometry: { type: "Point", coordinates: [b.lon, b.lat] } });
  }
  return { type: "FeatureCollection", features };
}

function clock(s: number) {
  s = ((s % 86400) + 86400) % 86400;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

function pierHtml(id: string, name: string) {
  const { date, dow, secs } = nyNow();
  const y = shiftDate(date, -1);
  // Treat terminals within ~250 m as one pier (NYC Ferry and SI Ferry at St. George, Whitehall)
  const here = net!.stops[id];
  const ids = new Set(Object.entries(net!.stops).filter(([, s]) => Math.abs(s[0] - here[0]) < 0.003 && Math.abs(s[1] - here[1]) < 0.0023).map(([k]) => k));
  const deps: { route: string; head: string; at: number; delay: number }[] = [];
  for (const t of net!.trips) {
    const today = runs(net!.services[t[1]], date, dow);
    const yesterday = runs(net!.services[t[1]], y.date, y.dow);
    if (!today && !yesterday) continue;
    const idx = t[3].findIndex(([s]) => ids.has(s));
    if (idx < 0 || idx === t[3].length - 1) continue; // not a departure from here
    const delay = live.delays[t[4]] ?? 0;
    // yesterday's trips after midnight are stored as 24:xx+
    const cands = [today ? t[3][idx][1] : null, yesterday ? t[3][idx][1] - 86400 : null];
    for (const base of cands) {
      if (base == null) continue;
      const at = base + delay;
      if (at >= secs - 60 && at <= secs + 3 * 3600) deps.push({ route: t[0], head: t[2], at, delay });
    }
  }
  deps.sort((a, b) => a.at - b.at);
  const rows = deps.slice(0, 8).map((d) => {
    const r = net!.routes[d.route];
    const min = Math.round((d.at - secs) / 60);
    return `<div class="arr"><span class="route-badge" style="background:${r.color};color:${r.text}">${esc(r.short || "SI")}</span><span class="dest">${esc(d.head)}</span><span class="min">${clock(d.at)}${min <= 30 ? ` · ${min <= 0 ? "now" : `${min} min`}` : ""}${d.delay > 60 ? ` <span style="color:#f85149">+${Math.round(d.delay / 60)}</span>` : ""}</span></div>`;
  }).join("");
  return `<div class="pop"><h3>⛴ ${esc(name)}</h3>${rows || "<p>No departures in the next 3 hours.</p>"}<p class="muted">Timetable${Object.keys(live.delays).length ? ", adjusted by NYC Ferry live delays" : ""}</p></div>`;
}

async function refreshLive() {
  try {
    const r = await fetch("/api/ferry");
    if (r.ok) live = await r.json();
  } catch { /* keep last */ }
}

function on(map: maplibregl.Map, type: string, layer: string, fn: (e: maplibregl.MapLayerMouseEvent) => void) {
  map.on(type as "click", layer, fn);
  handlers.push([type, layer, fn]);
}

// Boat silhouette pointing up (SDF so it takes the route colour)
function boatIcon(size = 32) {
  const c = document.createElement("canvas"); c.width = c.height = size;
  const g = c.getContext("2d")!; g.scale(size / 32, size / 32); g.fillStyle = "#fff";
  g.beginPath(); g.moveTo(16, 3); g.lineTo(24, 12); g.lineTo(24, 29); g.lineTo(8, 29); g.lineTo(8, 12); g.closePath(); g.fill();
  return g.getImageData(0, 0, size, size);
}

export const ferryLayer: MapLayer = {
  async enable(map, setStatus) {
    net ||= await (await fetch("/data/ferry-net.json")).json();
    await refreshLive();
    if (!map.hasImage("boat")) map.addImage("boat", boatIcon(), { sdf: true, pixelRatio: 1 });
    map.addSource("ferry-lines", { type: "geojson", data: "/data/ferry-lines.geojson" });
    map.addSource("ferry-piers", { type: "geojson", data: net!.piers });
    map.addSource("ferry-boats", { type: "geojson", data: boatFeatures() });
    map.addLayer({ id: "ferry-lines", type: "line", source: "ferry-lines",
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 9, 1, 14, 3], "line-dasharray": [3, 2], "line-opacity": 0.7 } });
    map.addLayer({ id: "ferry-piers", type: "circle", source: "ferry-piers",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 2.5, 14, 6], "circle-color": "#0b0f14", "circle-stroke-color": "#39d0d8", "circle-stroke-width": 1.5 } });
    map.addLayer({ id: "ferry-boats", type: "symbol", source: "ferry-boats",
      layout: { "icon-image": "boat", "icon-size": ["interpolate", ["linear"], ["zoom"], 9, 0.45, 14, 0.85], "icon-rotate": ["get", "brg"],
        "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true },
      paint: { "icon-color": ["get", "color"], "icon-halo-color": "#0b0f14", "icon-halo-width": 1.5,
        "icon-opacity": ["case", ["==", ["get", "src"], "live"], 1, 0.8] } });

    on(map, "click", "ferry-piers", (e) => {
      const p = e.features?.[0]?.properties as { id: string; name: string } | undefined; if (!p) return;
      popup?.remove();
      popup = new maplibregl.Popup({ maxWidth: "320px" }).setLngLat(e.lngLat).setHTML(pierHtml(p.id, p.name)).addTo(map);
    });
    on(map, "click", "ferry-boats", (e) => {
      const p = e.features?.[0]?.properties as { route: string; head: string; src: string; name?: string } | undefined; if (!p) return;
      const r = net!.routes[p.route];
      popup?.remove();
      popup = new maplibregl.Popup({ maxWidth: "280px" }).setLngLat(e.lngLat).setHTML(
        `<div class="pop"><h3>⛴ ${esc(r?.name ?? "Ferry")}${p.head ? ` to ${esc(p.head)}` : ""}</h3><p class="muted">${p.src === "live" ? `Live position from NYC Ferry${p.name ? ` · ${esc(p.name)}` : ""}` : "Position estimated from the timetable"}</p></div>`,
      ).addTo(map);
    });
    for (const l of ["ferry-piers", "ferry-boats"]) {
      on(map, "mouseenter", l, () => (map.getCanvas().style.cursor = "pointer"));
      on(map, "mouseleave", l, () => (map.getCanvas().style.cursor = ""));
    }
    const report = () => {
      const f = boatFeatures().features;
      const nLive = f.filter((x) => x.properties!.src === "live").length;
      setStatus(`${f.length} boats running${nLive ? ` · ${nLive} live GPS` : " · timetable"}`);
    };
    report();
    timers.push(window.setInterval(() => refreshLive().then(report), 20000));
    timers.push(window.setInterval(() => (map.getSource("ferry-boats") as maplibregl.GeoJSONSource | undefined)?.setData(boatFeatures()), 1000));
  },
  disable(map) {
    timers.forEach(clearInterval); timers = [];
    for (const [type, layer, fn] of handlers.splice(0)) map.off(type as "click", layer, fn);
    popup?.remove(); popup = null;
    for (const l of ["ferry-boats", "ferry-piers", "ferry-lines"]) if (map.getLayer(l)) map.removeLayer(l);
    for (const s of ["ferry-boats", "ferry-piers", "ferry-lines"]) if (map.getSource(s)) map.removeSource(s);
  },
};
