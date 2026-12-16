import * as maplibregl from "maplibre-gl";
import type { FeatureCollection, Feature } from "geojson";
import type { MapLayer } from "./types";
import { esc } from "./polled";

type Pattern = { route: string; color: string; codes: string[]; secs: number[] };
type Net = { stations: Record<string, [number, number, string]>; routes: Record<string, { name: string; color: string }>; patterns: Pattern[]; segments: Record<string, [number, number][]> };
type Arrival = { dir: string; target: string; secs: number; colors: string[]; head: string };

let net: Net | null = null;
let data: { updated: number; stations: Record<string, Arrival[]> } = { updated: 0, stations: {} };
let fetchedAt = 0;
let timers: number[] = [];
let popup: maplibregl.Popup | null = null;
const handlers: [string, string, (e: maplibregl.MapLayerMouseEvent) => void][] = [];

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

// The feed has countdowns, not positions: a train due at station S in s seconds,
// with the run from the previous station taking T seconds, is (1 - s/T) of the way there.
function trainFeatures(): FeatureCollection {
  const elapsed = (Date.now() - fetchedAt) / 1000;
  const features: Feature[] = [];
  for (const [code, list] of Object.entries(data.stations)) {
    for (const a of list) {
      const s = a.secs - elapsed;
      const cands = net!.patterns.filter((p) => p.codes[p.codes.length - 1] === a.target && p.codes.indexOf(code) > 0);
      const p = cands.find((x) => a.colors.includes(x.color)) ?? cands[0];
      if (!p) continue;
      const i = p.codes.indexOf(code);
      const run = p.secs[i - 1];
      if (s > run || s < -20) continue; // not yet between stations (or already arrived)
      const seg = net!.segments[`${p.codes[i - 1]}>${code}`];
      if (!seg) continue;
      features.push({
        type: "Feature",
        properties: { color: a.colors[0] ?? p.color, color2: a.colors[1] ?? a.colors[0] ?? p.color, head: a.head, next: net!.stations[code][2], secs: Math.max(0, Math.round(s)) },
        geometry: { type: "Point", coordinates: along(seg, 1 - Math.max(0, s) / run) },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

function stationFeatures(): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: Object.entries(net!.stations).map(([code, [x, y, name]]) => ({ type: "Feature", properties: { code, name }, geometry: { type: "Point", coordinates: [x, y] } })),
  };
}

function stationHtml(code: string) {
  const elapsed = (Date.now() - fetchedAt) / 1000;
  const list = (data.stations[code] ?? []).map((a) => ({ ...a, s: a.secs - elapsed })).filter((a) => a.s > -30).sort((a, b) => a.s - b.s);
  const col = (dir: string, label: string) => {
    const rows = list.filter((a) => a.dir === dir).slice(0, 5);
    if (!rows.length) return "";
    return `<h4>${label}</h4>${rows.map((a) => {
      const dots = a.colors.filter((c) => /^#[0-9a-f]{3,8}$/i.test(c)).map((c) => `<i class="path-dot" style="background:${c}"></i>`).join("");
      const m = Math.round(a.s / 60);
      return `<div class="arr">${dots}<span class="dest">${esc(a.head)}</span><span class="min">${m <= 0 ? "now" : `${m} min`}</span></div>`;
    }).join("")}`;
  };
  const body = col("ToNY", "To New York") + col("ToNJ", "To New Jersey");
  return `<div class="pop"><h3>PATH · ${esc(net!.stations[code][2])}</h3>${body || "<p>No trains reported.</p>"}<p class="muted">Port Authority RidePATH</p></div>`;
}

async function refresh() {
  try {
    const r = await fetch("/api/path");
    if (r.ok) { data = await r.json(); fetchedAt = Date.now(); }
  } catch { /* keep last */ }
}

function on(map: maplibregl.Map, type: string, layer: string, fn: (e: maplibregl.MapLayerMouseEvent) => void) {
  map.on(type as "click", layer, fn);
  handlers.push([type, layer, fn]);
}

export const pathLayer: MapLayer = {
  async enable(map, setStatus) {
    net ||= await (await fetch("/data/path-net.json")).json();
    await refresh();
    map.addSource("path-lines", { type: "geojson", data: "/data/path-lines.geojson" });
    map.addSource("path-stations", { type: "geojson", data: stationFeatures() });
    map.addSource("path-trains", { type: "geojson", data: trainFeatures() });
    map.addLayer({ id: "path-lines", type: "line", source: "path-lines", layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 9, 1.5, 14, 4], "line-opacity": 0.7 } });
    map.addLayer({ id: "path-stations", type: "circle", source: "path-stations",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 3, 15, 6], "circle-color": "#0b0f14", "circle-stroke-color": "#e6edf3", "circle-stroke-width": 1.5 } });
    map.addLayer({ id: "path-trains", type: "circle", source: "path-trains",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 4, 13, 7, 15, 10], "circle-color": ["get", "color"],
        "circle-stroke-color": ["get", "color2"], "circle-stroke-width": 2.5 } });
    map.addLayer({ id: "path-labels", type: "symbol", source: "path-trains", minzoom: 12,
      layout: { "text-field": "PATH", "text-font": ["Noto Sans Bold"], "text-size": 9, "text-offset": [0, 1.4] },
      paint: { "text-color": "#c9d1d9", "text-halo-color": "#0b0f14", "text-halo-width": 1.2 } });

    on(map, "click", "path-stations", (e) => {
      const code = e.features?.[0]?.properties?.code as string; if (!code) return;
      popup?.remove();
      popup = new maplibregl.Popup({ maxWidth: "300px" }).setLngLat(e.lngLat).setHTML(stationHtml(code)).addTo(map);
    });
    on(map, "click", "path-trains", (e) => {
      const p = e.features?.[0]?.properties as { head: string; next: string; secs: number } | undefined; if (!p) return;
      popup?.remove();
      popup = new maplibregl.Popup({ maxWidth: "260px" }).setLngLat(e.lngLat).setHTML(
        `<div class="pop"><h3>PATH to ${esc(p.head)}</h3><p>Next stop <b>${esc(p.next)}</b> in ${Math.max(1, Math.round(p.secs / 60))} min</p><p class="muted">Position estimated from RidePATH arrival times</p></div>`).addTo(map);
    });
    for (const l of ["path-stations", "path-trains"]) {
      on(map, "mouseenter", l, () => (map.getCanvas().style.cursor = "pointer"));
      on(map, "mouseleave", l, () => (map.getCanvas().style.cursor = ""));
    }
    const report = () => setStatus(fetchedAt ? `${trainFeatures().features.length} trains between stations` : "Source not responding · retrying");
    report();
    timers.push(window.setInterval(() => refresh().then(report), 15000));
    timers.push(window.setInterval(() => (map.getSource("path-trains") as maplibregl.GeoJSONSource | undefined)?.setData(trainFeatures()), 500));
  },
  disable(map) {
    timers.forEach(clearInterval); timers = [];
    for (const [type, layer, fn] of handlers.splice(0)) map.off(type as "click", layer, fn);
    popup?.remove(); popup = null;
    for (const l of ["path-labels", "path-trains", "path-stations", "path-lines"]) if (map.getLayer(l)) map.removeLayer(l);
    for (const s of ["path-trains", "path-stations", "path-lines"]) if (map.getSource(s)) map.removeSource(s);
  },
};
