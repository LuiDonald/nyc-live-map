import type * as maplibregl from "maplibre-gl";
import { polledLayer, esc, ago } from "./polled";

const SPEED_COLOR = [
  "case",
  ["<=", ["get", "mph"], 0], "#6e7681", // no reading
  ["<", ["get", "mph"], 15], "#f85149",
  ["<", ["get", "mph"], 30], "#d29922",
  "#3fb950",
] as unknown as maplibregl.ExpressionSpecification;

export const speedsLayer = polledLayer({
  source: "speeds",
  url: "/api/roads/speeds",
  refreshMs: 120000,
  beforeId: "subway-lines",
  layers: [
    { id: "speeds", type: "line", source: "speeds",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": SPEED_COLOR, "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 14, 6], "line-opacity": 0.85 } },
  ],
  clickLayer: "speeds",
  popup: (p) =>
    `<div class="pop"><h3>${esc(p.name)}</h3><p><b>${Number(p.mph) > 0 ? `${esc(p.mph)} mph` : "No reading"}</b> · ${esc(p.borough)}</p><p class="muted">NYC DOT sensor, ${esc(ago(String(p.asOf)))}</p></div>`,
  status: (j) => `${j.features.length} road links · ${ago(j.asOf)}`,
});

export const camerasLayer = polledLayer({
  source: "cameras",
  url: "/api/roads/cameras",
  refreshMs: 3600000,
  layers: [
    { id: "cameras", type: "circle", source: "cameras", minzoom: 10,
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 2.5, 13, 4.5, 16, 7], "circle-color": "#a371f7",
        "circle-stroke-color": "#0b0f14", "circle-stroke-width": 1 } },
  ],
  clickLayer: "cameras",
  popup: (p) => {
    const src = `https://webcams.nyctmc.org/api/cameras/${encodeURIComponent(String(p.id))}/image?t=${Date.now()}`;
    return `<div class="pop cam"><h3>${esc(p.name)}</h3><img data-live src="${src}" alt="Live view: ${esc(p.name)}" title="Click for a bigger view" /><div class="cam-foot"><p class="muted">${esc(p.area)} · NYC DOT · live, updates every few seconds</p><button type="button" class="cam-zoom" data-zoom>⤢ Bigger</button></div></div>`;
  },
  status: (j) => `${j.features.length} cameras online`,
});

const KIND_COLOR = [
  "match", ["get", "kind"],
  "incident", "#f85149",
  "closure", "#ff7b72",
  "roadwork", "#d29922",
  "#8b98a5",
] as unknown as maplibregl.ExpressionSpecification;

export const incidentsLayer = polledLayer({
  source: "incidents",
  url: "/api/roads/incidents",
  refreshMs: 60000,
  noKeyMessage: "Needs 511NY key",
  layers: [
    { id: "incidents", type: "circle", source: "incidents",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 3, 14, 7], "circle-color": KIND_COLOR,
        "circle-stroke-color": "#0b0f14", "circle-stroke-width": 1.5 } },
  ],
  clickLayer: "incidents",
  popup: (p) =>
    `<div class="pop"><h3>${esc(p.road || "Traffic event")}${p.dir ? ` <span class="muted">${esc(p.dir)}</span>` : ""}</h3><p>${esc(p.desc)}</p><p class="muted">${esc(p.kind)}${p.full === true || p.full === "true" ? " · full closure" : ""}${p.updated ? ` · updated ${esc(p.updated)}` : ""}</p></div>`,
  status: (j) => {
    const f = j.features as { properties: { kind: string } }[];
    const n = (k: string) => f.filter((x) => x.properties.kind === k).length;
    return `${n("incident")} incidents · ${n("closure")} closures · ${n("roadwork")} roadworks`;
  },
});

// Bridge and tunnel crossings: worst NYC DOT reading on each crossing and its approaches
const CROSS_COLOR = [
  "case",
  ["<=", ["get", "mph"], 0], "#6e7681",
  ["<", ["get", "mph"], 15], "#f85149",
  ["<", ["get", "mph"], 30], "#d29922",
  "#3fb950",
] as unknown as maplibregl.ExpressionSpecification;

export const crossingsLayer = polledLayer({
  source: "crossings",
  url: "/api/roads/crossings",
  refreshMs: 120000,
  layers: [
    { id: "crossings", type: "circle", source: "crossings",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 6, 14, 11], "circle-color": "#0b0f14",
        "circle-stroke-color": CROSS_COLOR, "circle-stroke-width": 3 } },
    { id: "crossing-labels", type: "symbol", source: "crossings", minzoom: 10,
      layout: {
        "text-field": ["concat", ["get", "name"], "\n", ["case", [">", ["get", "mph"], 0], ["concat", ["to-string", ["get", "mph"]], " mph"], "no reading"]],
        "text-font": ["Noto Sans Bold"], "text-size": 10, "text-offset": [0, 1.6], "text-anchor": "top" },
      paint: { "text-color": CROSS_COLOR, "text-halo-color": "#0b0f14", "text-halo-width": 1.4 } },
  ],
  clickLayer: "crossings",
  popup: (p) => {
    const links = JSON.parse(String(p.links || "[]")) as { name: string; mph: number; min: number }[];
    const rows = links
      .map((l) => `<div class="arr"><span class="dest" title="${esc(l.name)}">${esc(l.name)}</span><span class="min">${l.mph > 0 ? `${l.mph} mph · ${l.min} min` : "no reading"}</span></div>`)
      .join("");
    return `<div class="pop"><h3>${esc(p.name)}</h3>${rows || "<p>No sensors on this crossing.</p>"}<p class="muted">NYC DOT sensors on the crossing and its approaches</p></div>`;
  },
  status: (j) => `${j.features.length} crossings · ${ago(j.asOf)}`,
});

// New Jersey road events from 511NJ (crashes, congestion, closures, roadworks, events)
const NJ_COLOR = ["match", ["get", "kind"], "incident", "#f85149", "congestion", "#ff7b72", "weather", "#58a6ff", "event", "#a371f7", "#d29922"] as unknown as maplibregl.ExpressionSpecification;
export const njRoadsLayer = polledLayer({
  source: "nj-roads",
  url: "/api/roads/nj",
  refreshMs: 60000,
  layers: [
    // roadworks and events only when zoomed in; incidents, congestion and closures always
    { id: "nj-roads", type: "circle", source: "nj-roads",
      filter: ["any", ["in", ["get", "kind"], ["literal", ["incident", "congestion", "weather"]]], ["get", "closed"], [">=", ["zoom"], 11]],
      paint: {
        "circle-radius": ["case", ["in", ["get", "kind"], ["literal", ["incident", "congestion"]]], ["interpolate", ["linear"], ["zoom"], 8, 5, 14, 9], ["interpolate", ["linear"], ["zoom"], 8, 2.5, 14, 6]],
        "circle-color": NJ_COLOR, "circle-stroke-color": ["case", ["get", "closed"], "#ffffff", "#0b0f14"], "circle-stroke-width": ["case", ["get", "closed"], 2, 1] } },
  ],
  clickLayer: "nj-roads",
  popup: (p) =>
    `<div class="pop"><h3>${esc(p.road)} <span class="muted">${esc(p.type)}</span></h3><p>${esc(p.desc)}</p><p class="muted">${p.closed === true || p.closed === "true" ? "Closure · " : ""}511NJ · ${esc(p.time)}</p></div>`,
  status: (j) => {
    const f = j.features as { properties: { kind: string; closed: boolean } }[];
    const n = (k: string) => f.filter((x) => x.properties.kind === k).length;
    return `${n("incident")} incidents · ${n("congestion")} congestion · ${f.filter((x) => x.properties.closed).length} closures · ${n("roadwork")} roadworks`;
  },
});
