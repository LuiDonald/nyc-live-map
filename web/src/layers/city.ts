import type * as maplibregl from "maplibre-gl";
import { polledLayer, esc } from "./polled";

export type Conditions = { id: string; label: string; ok: boolean; tempF: number | null; text: string; windMph: number | null; time: string }[];

const ALERT_COLOR = ["match", ["get", "severity"], 4, "#ff4d6d", 3, "#f85149", 2, "#d29922", "#58a6ff"] as unknown as maplibregl.ExpressionSpecification;

export const weatherLayer = polledLayer({
  source: "weather",
  url: "/api/city/weather",
  refreshMs: 300000,
  beforeId: "subway-lines",
  layers: [
    { id: "weather-fill", type: "fill", source: "weather", paint: { "fill-color": ALERT_COLOR, "fill-opacity": 0.12 } },
    { id: "weather-line", type: "line", source: "weather", paint: { "line-color": ALERT_COLOR, "line-width": 1.5, "line-dasharray": [2, 1] } },
  ],
  clickLayer: "weather-fill",
  popup: (p) =>
    `<div class="pop"><h3>${esc(p.event)}</h3><p>${esc(p.headline)}</p>${p.instruction ? `<p class="muted">${esc(p.instruction)}</p>` : ""}<p class="muted">National Weather Service</p></div>`,
  status: (j) => {
    const c = (j.conditions as Conditions).filter((x) => x.ok && x.tempF != null).map((x) => `${x.label.split(" ")[0]} ${x.tempF}°F`).join(" · ");
    const n = j.features.length;
    return `${n ? `${n} active alert${n > 1 ? "s" : ""}` : "No active alerts"}${c ? ` · ${c}` : ""}`;
  },
});

// Share of the dock that has bikes: red empty, amber low, green plenty
const BIKE_COLOR = [
  "case",
  ["!", ["get", "renting"]], "#6e7681",
  ["==", ["get", "bikes"], 0], "#f85149",
  ["<", ["/", ["get", "bikes"], ["max", ["get", "cap"], 1]], 0.2], "#d29922",
  "#3fb950",
] as unknown as maplibregl.ExpressionSpecification;

export const citibikeLayer = polledLayer({
  source: "citibike",
  url: "/api/city/citibike",
  refreshMs: 60000,
  layers: [
    { id: "citibike", type: "circle", source: "citibike", minzoom: 11.5,
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 2.5, 16, 7], "circle-color": BIKE_COLOR,
        "circle-stroke-color": "#0b0f14", "circle-stroke-width": 0.8 } },
  ],
  clickLayer: "citibike",
  popup: (p) =>
    `<div class="pop"><h3>🚲 ${esc(p.name)}</h3><p><b>${esc(p.bikes)}</b> bikes (${esc(p.ebikes)} e-bikes) · <b>${esc(p.docks)}</b> open docks</p><p class="muted">${p.renting === true || p.renting === "true" ? "" : "Not renting right now · "}Citi Bike GBFS</p></div>`,
  status: (j) => {
    const f = j.features as { properties: { bikes: number; ebikes: number } }[];
    return `${f.length.toLocaleString()} stations · ${f.reduce((a, x) => a + x.properties.bikes, 0).toLocaleString()} bikes · zoom in`;
  },
});
