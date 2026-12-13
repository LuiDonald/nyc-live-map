import * as maplibregl from "maplibre-gl";
import type { MapLayer } from "./types";

type Net = {
  routes: Record<string, { color: string; text: string; name: string }>;
  stops: Record<string, [number, number, string, string]>; // lon, lat, name, parent
  prev: Record<string, [string, number]>; // `${route}|${stop}` -> [prevStop, secs]
  segments: Record<string, [number, number][]>;
  labels: Record<string, [string, string]>; // parent stop -> [north, south] platform-sign labels ("" = trains end here)
};
type Train = { id: string; r: string; st: string | null; at: string | null; up: [string, number][] };

const REFRESH_MS = 15000;
const FRAME_MS = 250;
let net: Net | null = null;
let trains: Train[] = [];
let timers: number[] = [];
let popup: maplibregl.Popup | null = null;
const handlers: [string, string, (e: maplibregl.MapLayerMouseEvent) => void][] = [];

const now = () => Date.now() / 1000;
const LAYERS = ["subway-lines", "subway-stations", "subway-trains", "subway-train-labels"];
const SOURCES = ["subway-lines", "subway-stations", "subway-trains"];

// Point a fraction of the way along a polyline
function along(coords: [number, number][], f: number): [number, number] {
  if (coords.length === 1 || f <= 0) return coords[0];
  if (f >= 1) return coords[coords.length - 1];
  const lens: number[] = []; let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const l = Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]);
    lens.push(l); total += l;
  }
  let d = f * total;
  for (let i = 0; i < lens.length; i++) {
    if (d <= lens[i]) {
      const t = lens[i] ? d / lens[i] : 0;
      return [coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t, coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t];
    }
    d -= lens[i];
  }
  return coords[coords.length - 1];
}

function stopXY(id: string): [number, number] | null {
  const s = net!.stops[id];
  return s ? [s[0], s[1]] : null;
}

// Estimated position: between the last stop passed and the next stop, by time
function position(t: Train, ts: number): [number, number] | null {
  if (t.st === "STOPPED_AT" && t.at) return stopXY(t.at);
  // No vehicle report and first stop still ahead: scheduled, not yet in service
  if (t.st == null && t.up[0][1] > ts + 60) return null;
  let i = t.up.findIndex(([, at]) => at >= ts);
  if (i < 0) return stopXY(t.up[t.up.length - 1][0]);
  const [next, arr] = t.up[i];
  const p = net!.prev[`${t.r}|${next}`];
  const prevStop = i > 0 ? t.up[i - 1][0] : p?.[0];
  const dur = i > 0 ? Math.max(30, arr - t.up[i - 1][1]) : p?.[1] ?? 90;
  if (!prevStop) return stopXY(next);
  const seg = net!.segments[`${prevStop}>${next}`];
  const f = 1 - (arr - ts) / dur;
  if (!seg) {
    const a = stopXY(prevStop), b = stopXY(next);
    if (!a || !b) return b || a;
    return along([a, b], f);
  }
  return along(seg, f);
}

// Platform-sign direction for a directional stop id ("L08N" -> "Manhattan").
function dirLabel(stopId: string) {
  const d = stopId.slice(-1), parent = net!.stops[stopId]?.[3] ?? stopId.slice(0, -1);
  const l = net!.labels?.[parent]?.[d === "N" ? 0 : 1];
  return l || (d === "N" ? "Northbound" : "Southbound");
}
let stationNames: Set<string> | null = null;
// A label that is just a terminal's name (from the signs' "Outbound") adds nothing next to
// the train's own destination, and is wrong for short-turning trains, so trains skip it.
const isStationName = (label: string) => (stationNames ||= new Set(Object.values(net!.stops).map((s) => s[2]))).has(label);
const headingText = (label: string) => (/bound$|^(Uptown|Downtown)$/.test(label) ? label : `Toward ${label}`);

function destination(t: Train) {
  return net!.stops[t.up[t.up.length - 1][0]]?.[2] ?? "";
}

function trainFeatures() {
  const ts = now();
  const features = [];
  for (const t of trains) {
    const xy = position(t, ts);
    if (!xy) continue;
    const r = net!.routes[t.r] ?? { color: "#808183", text: "#FFFFFF" };
    features.push({
      type: "Feature" as const,
      properties: { id: t.id, route: t.r.replace(/X$/, ""), color: r.color, text: r.text },
      geometry: { type: "Point" as const, coordinates: xy },
    });
  }
  return { type: "FeatureCollection" as const, features };
}

async function refresh() {
  try {
    const res = await fetch("/api/subway");
    if (res.ok) trains = (await res.json()).trains;
  } catch { /* keep last data */ }
}

function fmtMin(ts: number) {
  const m = Math.round((ts - now()) / 60);
  return m <= 0 ? "now" : `${m} min`;
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
function badge(route: string) {
  const r = net!.routes[route] ?? { color: "#808183", text: "#fff" };
  return `<span class="route-badge" style="background:${r.color};color:${r.text}">${esc(route.replace(/X$/, ""))}</span>`;
}

// MTA splits big complexes (e.g. Times Sq) into one station per line group:
// treat stations with the same name within ~300 m as one.
function complexOf(stationId: string, name: string): Set<string> {
  const ids = new Set([stationId]);
  const here = Object.values(net!.stops).find((s) => s[3] === stationId);
  if (!here) return ids;
  for (const s of Object.values(net!.stops)) {
    if (s[2] === name && Math.abs(s[0] - here[0]) < 0.004 && Math.abs(s[1] - here[1]) < 0.003) ids.add(s[3]);
  }
  return ids;
}

function stationHtml(stationId: string, name: string) {
  const ts = now();
  const complex = complexOf(stationId, name);
  const rows: { group: string; route: string; dest: string; at: number }[] = [];
  for (const t of trains) {
    const last = net!.stops[t.up[t.up.length - 1]?.[0]]?.[3];
    if (complex.has(last)) continue; // terminating here: not a departure
    for (const [stop, at] of t.up) {
      if (at < ts - 30) continue;
      if (!complex.has(net!.stops[stop]?.[3])) continue;
      rows.push({ group: dirLabel(stop), route: t.r, dest: destination(t), at });
      break;
    }
  }
  rows.sort((a, b) => a.at - b.at);
  // One list per platform direction, as signed at this station (merged where signs agree)
  const groups = new Map<string, typeof rows>();
  for (const r of rows) (groups.get(r.group) ?? groups.set(r.group, []).get(r.group)!).push(r);
  const per = groups.size > 2 ? 4 : 8;
  const body = [...groups.entries()].map(([label, r]) => `<div class="arr-col"><h4>${esc(label)}</h4>${r.slice(0, per)
    .map((x) => `<div class="arr">${badge(x.route)}<span class="dest">${esc(x.dest)}</span><span class="min">${fmtMin(x.at)}</span></div>`)
    .join("")}</div>`).join("");
  return `<div class="pop"><h3>${esc(name)}</h3>${body || '<p class="muted">No trains reported right now.</p>'}</div>`;
}

function on(map: maplibregl.Map, type: string, layer: string, fn: (e: maplibregl.MapLayerMouseEvent) => void) {
  map.on(type as "click", layer, fn);
  handlers.push([type, layer, fn]);
}

export const subwayLayer: MapLayer = {
  async enable(map, setStatus) {
    net ||= await (await fetch("/data/subway-net.json")).json();
    await refresh();
    const report = () => setStatus(trains.length ? `${trainFeatures().features.length} trains running` : "Source not responding · retrying");
    report();

    map.addSource("subway-lines", { type: "geojson", data: "/data/subway-lines.geojson" });
    map.addSource("subway-stations", { type: "geojson", data: "/data/subway-stations.geojson" });
    map.addSource("subway-trains", { type: "geojson", data: trainFeatures() });

    map.addLayer({ id: "subway-lines", type: "line", source: "subway-lines",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 9, 1.2, 14, 4], "line-opacity": 0.75 } });
    map.addLayer({ id: "subway-stations", type: "circle", source: "subway-stations", minzoom: 11,
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 2, 15, 5], "circle-color": "#0b0f14",
        "circle-stroke-color": "#e6edf3", "circle-stroke-width": 1.2 } });
    map.addLayer({ id: "subway-trains", type: "circle", source: "subway-trains",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 3, 12, 6, 15, 10], "circle-color": ["get", "color"],
        "circle-stroke-color": "#0b0f14", "circle-stroke-width": 1 } });
    map.addLayer({ id: "subway-train-labels", type: "symbol", source: "subway-trains", minzoom: 12,
      layout: { "text-field": ["get", "route"], "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 12, 8, 15, 12],
        "text-allow-overlap": true, "text-ignore-placement": true },
      paint: { "text-color": ["get", "text"] } });

    on(map, "click", "subway-stations", (e) => {
      const f = e.features?.[0]; if (!f) return;
      const p = f.properties as { id: string; name: string };
      popup?.remove();
      popup = new maplibregl.Popup({ maxWidth: "320px" }).setLngLat(e.lngLat).setHTML(stationHtml(p.id, p.name)).addTo(map);
    });
    on(map, "click", "subway-trains", (e) => {
      if (map.queryRenderedFeatures(e.point, { layers: ["subway-stations"] }).length) return; // station popup wins
      const id = e.features?.[0]?.properties?.id as string;
      const t = trains.find((x) => x.id === id); if (!t) return;
      const next = t.up.find(([, at]) => at >= now() - 30);
      popup?.remove();
      popup = new maplibregl.Popup({ maxWidth: "280px" }).setLngLat(e.lngLat).setHTML(
        `<div class="pop"><h3>${badge(t.r)} to ${esc(destination(t))}</h3>` +
        (next && !isStationName(dirLabel(next[0])) ? `<p>${esc(headingText(dirLabel(next[0])))}</p>` : "") +
        (next ? `<p>Next stop <b>${esc(net!.stops[next[0]]?.[2] ?? next[0])}</b> in ${fmtMin(next[1])}</p>` : "") +
        `<p class="muted">Position estimated from MTA arrival times.</p></div>`).addTo(map);
    });
    for (const l of ["subway-stations", "subway-trains"]) {
      on(map, "mouseenter", l, () => (map.getCanvas().style.cursor = "pointer"));
      on(map, "mouseleave", l, () => (map.getCanvas().style.cursor = ""));
    }

    timers.push(window.setInterval(() => refresh().then(report), REFRESH_MS));
    timers.push(window.setInterval(() => {
      (map.getSource("subway-trains") as maplibregl.GeoJSONSource | undefined)?.setData(trainFeatures());
    }, FRAME_MS));
  },
  disable(map) {
    timers.forEach(clearInterval); timers = [];
    for (const [type, layer, fn] of handlers.splice(0)) map.off(type as "click", layer, fn);
    popup?.remove(); popup = null;
    for (const l of LAYERS) if (map.getLayer(l)) map.removeLayer(l);
    for (const s of SOURCES) if (map.getSource(s)) map.removeSource(s);
  },
};

