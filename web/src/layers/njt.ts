import * as maplibregl from "maplibre-gl";
import type { FeatureCollection } from "geojson";
import { esc } from "./polled";
import type { MapLayer, SetStatus } from "./types";
import { HOME, clock, locate, nextIndex, settle, timing, type Net, type Spot, type Stop, type Train } from "../njtrain";

// NJ Transit rail. NJ Transit reports a train's position about once a minute; in between, the dot
// moves along the track toward its next stop at the expected pace (see ../njtrain.ts).
const REFRESH_MS = 20000;
const STALE_S = 120;

let net: Net | null = null;
let trains: Train[] = [];
let spots = new Map<string, Spot>(); // where each train is drawn now
let updated = 0; // NJ Transit's time for the data on screen
let skew = 0; // NJ Transit's clock minus this device's, so a wrong device clock can't shift an ETA
let picked: { id: string; popup: maplibregl.Popup; html: string } | null = null;
let timers: number[] = [];
let cleanup: (() => void)[] = [];
const now = () => Date.now() / 1000 + skew;

// Returns a problem to show in the layer list, or null when the data is good
async function refresh(): Promise<string | null> {
  try {
    const res = await fetch("/api/njt/trains");
    const j = await res.json();
    if (res.ok) {
      skew = j.now - Date.now() / 1000;
      // The site runs as several copies that refresh separately: never go back to older data
      if (j.updated >= updated) ({ trains, updated } = j);
    } else if (j.error === "no_key") return "Needs NJ Transit login";
    else if (j.error === "not_approved") return "Waiting on NJ Transit data access";
  } catch { /* keep the last good data */ }
  if (!updated) return "Source not responding · retrying";
  const age = now() - updated;
  return age > STALE_S ? `Source not responding · showing data from ${Math.round(age / 60)} min ago` : null;
}

function place(): FeatureCollection {
  const t0 = now(), next = new Map<string, Spot>();
  for (const t of trains) {
    const s = locate(t, net!, t0);
    if (s) next.set(t.id, settle(spots.get(t.id), s));
  }
  spots = next;
  return { type: "FeatureCollection", features: [...spots].map(([id, s]) => ({ type: "Feature", properties: { id, live: s.how === "live" }, geometry: { type: "Point", coordinates: s.at } })) };
}

const name = (id: string) => net!.stations[id]?.[2] ?? "";
function eta(s: Stop) {
  const { sched, eta, late } = timing(s);
  return `<b>${clock(eta)}</b>${late > 0 ? ` <span class="muted">(was ${clock(sched)})</span>` : ""}`;
}

function popupHtml(t: Train, spot: Spot) {
  const t0 = now(), i = nextIndex(t, net!, t0), stop = t.stops[i];
  const last = t.stops[t.stops.length - 1];
  let body = "";
  if (stop) {
    const { eta: at, late } = timing(stop), min = Math.round((at - t0) / 60);
    const home = t.stops.findIndex((s) => s[0] === HOME);
    body = `<p>${late > 0 ? `<span class="late">${late} min late</span>` : "On time"}</p>
      <p>${i === 0 ? "Departs" : "Next stop"} <b>${esc(name(stop[0]))}</b> ${eta(stop)} · ${min > 0 ? `in ${min} min` : "due now"}</p>
      ${home > i ? `<p>${esc(name(HOME))} ${eta(t.stops[home])}</p>` : ""}`;
  }
  const age = t.gps ? Math.max(0, t0 - t.gps[2]) : 0;
  const source = spot.how === "live" ? `Position reported ${age < 60 ? "under a minute" : `${Math.round(age / 60)} min`} ago` : spot.how === "station" ? "Waiting at its first stop" : "Position estimated from stop times";
  return `<div class="pop"><h3>NJ Transit #${esc(t.id)}${last ? ` to ${esc(name(last[0]))}` : ""}</h3><p>${esc(t.line)} · ${esc(t.dir)}</p>${body}<p class="muted">${source} · NJ Transit</p></div>`;
}

function draw(map: maplibregl.Map) {
  (map.getSource("njt-rail") as maplibregl.GeoJSONSource | undefined)?.setData(place());
  if (!picked) return;
  // The open popup follows its train and keeps its times current
  const t = trains.find((x) => x.id === picked!.id), s = spots.get(picked.id);
  if (!t || !s) return void picked.popup.remove();
  picked.popup.setLngLat(s.at);
  const html = popupHtml(t, s);
  if (html !== picked.html) picked.popup.setHTML((picked.html = html));
}

function pick(map: maplibregl.Map, id: string) {
  const t = trains.find((x) => x.id === id), s = spots.get(id);
  if (!t || !s) return;
  picked?.popup.remove();
  const html = popupHtml(t, s), popup = new maplibregl.Popup({ maxWidth: "340px" }).setLngLat(s.at).setHTML(html).addTo(map);
  const mine = (picked = { id, popup, html });
  popup.on("close", () => { if (picked === mine) picked = null; });
}

const live: MapLayer = {
  async enable(map, setStatus: SetStatus) {
    net ??= (await (await fetch("/data/njrail-net.json")).json()) as Net;
    map.addSource("njt-rail", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "njt-rail", type: "circle", source: "njt-rail",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 4, 13, 8], "circle-color": "#f0883e",
        "circle-stroke-color": ["case", ["get", "live"], "#ffffff", "#0b0f14"], "circle-stroke-width": 1.5 } });
    map.addLayer({ id: "njt-rail-labels", type: "symbol", source: "njt-rail", minzoom: 10,
      layout: { "text-field": ["get", "id"], "text-font": ["Noto Sans Bold"], "text-size": 10, "text-offset": [0, 1.3] },
      paint: { "text-color": "#ffc58a", "text-halo-color": "#0b0f14", "text-halo-width": 1.2 } });
    const on = (type: "click" | "mouseenter" | "mouseleave", fn: (e: maplibregl.MapLayerMouseEvent) => void) => {
      map.on(type, "njt-rail", fn);
      cleanup.push(() => map.off(type, "njt-rail", fn));
    };
    on("click", (e) => pick(map, String(e.features?.[0]?.properties?.id ?? "")));
    on("mouseenter", () => (map.getCanvas().style.cursor = "pointer"));
    on("mouseleave", () => (map.getCanvas().style.cursor = ""));
    const update = async () => {
      const problem = await refresh();
      draw(map);
      const n = [...spots.values()].filter((s) => s.how === "live").length;
      setStatus(problem ?? `${spots.size} trains · ${n} with live position`);
    };
    // Phones pause timers in the background: catch up as soon as the page is back on screen
    const wake = () => { if (!document.hidden) void update(); };
    document.addEventListener("visibilitychange", wake);
    cleanup.push(() => document.removeEventListener("visibilitychange", wake));
    await update();
    timers = [window.setInterval(update, REFRESH_MS), window.setInterval(() => draw(map), 1000)];
  },
  disable(map) {
    timers.forEach(clearInterval); timers = [];
    cleanup.splice(0).forEach((fn) => fn());
    picked?.popup.remove(); picked = null;
    spots = new Map();
    for (const l of ["njt-rail-labels", "njt-rail"]) if (map.getLayer(l)) map.removeLayer(l);
    if (map.getSource("njt-rail")) map.removeSource("njt-rail");
  },
};

// Track lines in NJ Transit's line colours (from the NJT rail timetable, see
// scripts/build-njrail.mjs), drawn under the live trains. Light rail is thinner.
const TRACK = ["njt-track-labels", "njt-track"];
export const njtRailLayer: MapLayer = {
  async enable(map, setStatus) {
    map.addSource("njt-track", { type: "geojson", data: "/data/njrail-lines.geojson" });
    map.addLayer({ id: "njt-track", type: "line", source: "njt-track", layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["get", "color"], "line-opacity": 0.7,
        "line-width": ["interpolate", ["linear"], ["zoom"], 8, ["case", ["get", "light"], 0.8, 1.4], 13, ["case", ["get", "light"], 2, 3.5]] } });
    map.addLayer({ id: "njt-track-labels", type: "symbol", source: "njt-track", minzoom: 12,
      layout: { "symbol-placement": "line", "symbol-spacing": 400, "text-field": ["get", "line"], "text-font": ["Noto Sans Bold"], "text-size": 10 },
      paint: { "text-color": ["get", "color"], "text-halo-color": "#0b0f14", "text-halo-width": 1.5 } });
    return live.enable(map, setStatus);
  },
  disable(map) {
    live.disable(map);
    for (const l of TRACK) if (map.getLayer(l)) map.removeLayer(l);
    if (map.getSource("njt-track")) map.removeSource("njt-track");
  },
};
