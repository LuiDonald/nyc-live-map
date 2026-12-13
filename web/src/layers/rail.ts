import * as maplibregl from "maplibre-gl";
import type { FeatureCollection, Feature } from "geojson";
import type { MapLayer } from "./types";
import { esc } from "./polled";

// LIRR and Metro-North. Trains use their GPS when it is fresh; otherwise they are
// placed along the track between the last and next stop by time, like the subway.
type Net = { stations: Record<string, [number, number, string]>; routes: Record<string, { name: string; color: string }>; segments: Record<string, [number, number][]> };
type Train = { sys: string; id: string; r: string; stops: [string, number][]; gps: [number, number, number] | null; delay: number | null };

let net: Net | null = null;
let adj: Record<string, string[]> = {};
let trains: Train[] = [];
let timers: number[] = [];
let popup: maplibregl.Popup | null = null;
const handlers: [string, string, (e: maplibregl.MapLayerMouseEvent) => void][] = [];
const pathCache = new Map<string, [number, number][]>();
const SYS = { L: "LIRR", M: "Metro-North" } as Record<string, string>;
const now = () => Date.now() / 1000;

// Track between two stops: the direct segment, or the shortest chain of segments
// (express trains skip stations), or a straight line as a last resort.
function trackPath(a: string, b: string): [number, number][] {
  const k = `${a}>${b}`;
  const hit = pathCache.get(k); if (hit) return hit;
  let coords = net!.segments[k];
  if (!coords) {
    const prev = new Map<string, string>([[a, ""]]);
    const queue = [a];
    while (queue.length && !prev.has(b)) {
      const cur = queue.shift()!;
      for (const n of adj[cur] ?? []) if (!prev.has(n)) { prev.set(n, cur); queue.push(n); }
      if (prev.size > 400) break;
    }
    if (prev.has(b)) {
      const chain: string[] = [b];
      while (chain[0] !== a) chain.unshift(prev.get(chain[0])!);
      coords = chain.slice(1).flatMap((s, i) => net!.segments[`${chain[i]}>${s}`].slice(i ? 1 : 0));
    } else {
      const A = net!.stations[a], B = net!.stations[b];
      coords = A && B ? [[A[0], A[1]], [B[0], B[1]]] : [];
    }
  }
  pathCache.set(k, coords);
  return coords;
}

function along(c: [number, number][], f: number): [number, number] {
  if (c.length === 1 || f <= 0) return c[0];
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

const stationName = (id: string) => net!.stations[id]?.[2] ?? "";
const dest = (t: Train) => stationName(t.stops[t.stops.length - 1]?.[0] ?? "");

function trainFeatures(): FeatureCollection {
  const t0 = now();
  const features: Feature[] = [];
  for (const t of trains) {
    const i = t.stops.findIndex((s) => s[1] > t0);
    const next = i >= 0 ? t.stops[i] : null;
    let pos: [number, number] | null = null, live = false;
    if (t.gps && t0 - t.gps[2] < 240) { pos = [t.gps[0], t.gps[1]]; live = true; }
    else if (i > 0) {
      const [a, ta] = t.stops[i - 1], [b, tb] = t.stops[i];
      const path = trackPath(a, b);
      if (path.length) pos = along(path, tb > ta ? (t0 - ta) / (tb - ta) : 1);
    } else if (i === 0 && next![1] - t0 < 180) {
      const s = net!.stations[next![0]]; if (s) pos = [s[0], s[1]]; // boarding at the first stop
    }
    if (!pos) continue;
    const route = net!.routes[t.r];
    features.push({
      type: "Feature",
      properties: { id: t.id, sys: t.sys, color: route?.color ?? "#8b949e", route: route?.name ?? "", dest: dest(t), live,
        next: next ? stationName(next[0]) : "", first: i === 0, nextIn: next ? Math.max(0, Math.round((next[1] - t0) / 60)) : -1, delay: t.delay ?? 0 },
      geometry: { type: "Point", coordinates: pos },
    });
  }
  return { type: "FeatureCollection", features };
}

function stationFeatures(): FeatureCollection {
  return { type: "FeatureCollection", features: Object.entries(net!.stations).map(([id, [x, y, name]]) => ({
    type: "Feature", properties: { id, name, sys: id[0] }, geometry: { type: "Point", coordinates: [x, y] } })) };
}

const fmtTime = (unix: number) => new Date(unix * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
const lateText = (d: number) => (d >= 120 ? `<span class="late">${Math.round(d / 60)} min late</span>` : "");

function stationHtml(id: string) {
  const t0 = now();
  const rows = trains
    .map((t) => ({ t, s: t.stops.find((s) => s[0] === id && s[1] > t0 - 30) }))
    .filter((x) => x.s && x.t.stops[x.t.stops.length - 1][0] !== id) // departures, not terminating trains
    .sort((a, b) => a.s![1] - b.s![1]).slice(0, 8);
  const body = rows.length
    ? rows.map(({ t, s }) => {
        const m = Math.round((s![1] - t0) / 60);
        const color = net!.routes[t.r]?.color ?? "#8b949e";
        return `<div class="arr"><i class="path-dot" style="background:${color}"></i><span class="dest">${esc(dest(t))}</span>${lateText(t.delay ?? 0)}<span class="min">${m <= 0 ? "now" : m < 60 ? `${m} min` : fmtTime(s![1])}</span></div>`;
      }).join("")
    : "<p>No departures reported in the feed right now.</p>";
  return `<div class="pop"><h3>${esc(SYS[id[0]])} · ${esc(stationName(id))}</h3>${body}<p class="muted">MTA real-time feed</p></div>`;
}

async function refresh() {
  try {
    const r = await fetch("/api/rail");
    if (r.ok) trains = (await r.json()).trains;
  } catch { /* keep last */ }
}

function on(map: maplibregl.Map, type: string, layer: string, fn: (e: maplibregl.MapLayerMouseEvent) => void) {
  map.on(type as "click", layer, fn);
  handlers.push([type, layer, fn]);
}

export const railLayer: MapLayer = {
  async enable(map, setStatus) {
    if (!net) {
      net = await (await fetch("/data/rail-net.json")).json();
      adj = {};
      for (const k of Object.keys(net!.segments)) { const [a, b] = k.split(">"); (adj[a] ||= []).push(b); }
    }
    await refresh();
    map.addSource("rail-lines", { type: "geojson", data: "/data/rail-lines.geojson" });
    map.addSource("rail-stations", { type: "geojson", data: stationFeatures() });
    map.addSource("rail-trains", { type: "geojson", data: trainFeatures() });
    map.addLayer({ id: "rail-lines", type: "line", source: "rail-lines", layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["get", "color"], "line-opacity": 0.55, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1, 13, 3] } });
    map.addLayer({ id: "rail-stations", type: "circle", source: "rail-stations", minzoom: 9,
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 2, 14, 5], "circle-color": "#0b0f14", "circle-stroke-color": "#c9d1d9", "circle-stroke-width": 1.2 } });
    map.addLayer({ id: "rail-station-labels", type: "symbol", source: "rail-stations", minzoom: 12,
      layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 10, "text-offset": [0, 1.1], "text-anchor": "top" },
      paint: { "text-color": "#8b949e", "text-halo-color": "#0b0f14", "text-halo-width": 1.2 } });
    map.addLayer({ id: "rail-trains", type: "circle", source: "rail-trains",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 4, 13, 7, 15, 9], "circle-color": ["get", "color"],
        "circle-stroke-color": ["case", ["get", "live"], "#ffffff", "#0b0f14"], "circle-stroke-width": 2 } });
    map.addLayer({ id: "rail-train-labels", type: "symbol", source: "rail-trains", minzoom: 11,
      layout: { "text-field": ["get", "id"], "text-font": ["Noto Sans Bold"], "text-size": 10, "text-offset": [0, 1.3] },
      paint: { "text-color": "#e6edf3", "text-halo-color": "#0b0f14", "text-halo-width": 1.2 } });

    on(map, "click", "rail-stations", (e) => {
      const id = e.features?.[0]?.properties?.id as string; if (!id) return;
      popup?.remove();
      popup = new maplibregl.Popup({ maxWidth: "300px" }).setLngLat(e.lngLat).setHTML(stationHtml(id)).addTo(map);
    });
    on(map, "click", "rail-trains", (e) => {
      if (map.getLayer("rail-stations") && map.queryRenderedFeatures(e.point, { layers: ["rail-stations"] }).length) return; // station popup wins
      const p = e.features?.[0]?.properties as { id: string; sys: string; route: string; dest: string; next: string; nextIn: number; delay: number; live: boolean; first: boolean } | undefined;
      if (!p) return;
      const d = Number(p.delay);
      const status = d >= 120 ? `<span class="late">${Math.round(d / 60)} min late</span>` : p.sys === "L" ? "On time" : "";
      popup?.remove();
      popup = new maplibregl.Popup({ maxWidth: "280px" }).setLngLat(e.lngLat).setHTML(
        `<div class="pop"><h3>${esc(SYS[p.sys])} ${esc(p.id)} to ${esc(p.dest)}</h3><p>${esc(p.route)}${status ? ` · ${status}` : ""}</p>${p.next ? `<p>${String(p.first) === "true" ? "Departs" : "Next stop"} <b>${esc(p.next)}</b>${Number(p.nextIn) >= 0 ? ` in ${Math.max(1, Number(p.nextIn))} min` : ""}</p>` : ""}<p class="muted">${String(p.live) === "true" ? "Live GPS" : "Position estimated from arrival times"} · MTA</p></div>`).addTo(map);
    });
    for (const l of ["rail-stations", "rail-trains"]) {
      on(map, "mouseenter", l, () => (map.getCanvas().style.cursor = "pointer"));
      on(map, "mouseleave", l, () => (map.getCanvas().style.cursor = ""));
    }
    const report = () => {
      const f = trainFeatures().features;
      const n = (s: string) => f.filter((x) => x.properties!.sys === s).length;
      setStatus(trains.length ? `${n("L")} LIRR · ${n("M")} Metro-North trains` : "Source not responding · retrying");
    };
    report();
    timers.push(window.setInterval(() => refresh().then(report), 15000));
    timers.push(window.setInterval(() => (map.getSource("rail-trains") as maplibregl.GeoJSONSource | undefined)?.setData(trainFeatures()), 1000));
  },
  disable(map) {
    timers.forEach(clearInterval); timers = [];
    for (const [type, layer, fn] of handlers.splice(0)) map.off(type as "click", layer, fn);
    popup?.remove(); popup = null;
    for (const l of ["rail-train-labels", "rail-trains", "rail-station-labels", "rail-stations", "rail-lines"]) if (map.getLayer(l)) map.removeLayer(l);
    for (const s of ["rail-trains", "rail-stations", "rail-lines"]) if (map.getSource(s)) map.removeSource(s);
  },
};
