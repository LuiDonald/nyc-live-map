import type * as maplibregl from "maplibre-gl";
import { polledLayer, esc } from "./polled";
import type { MapLayer } from "./types";

// Plane silhouette drawn once as an SDF icon, so it can be tinted by altitude.
function planeIcon(size = 48) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const s = size / 48;
  g.scale(s, s);
  g.fillStyle = "#fff";
  g.beginPath();
  // nose up; fuselage, wings, tail
  g.moveTo(24, 3); g.lineTo(27, 10); g.lineTo(27, 19); g.lineTo(44, 28); g.lineTo(44, 32); g.lineTo(27, 27);
  g.lineTo(27, 37); g.lineTo(33, 42); g.lineTo(33, 45); g.lineTo(24, 42); g.lineTo(15, 45); g.lineTo(15, 42);
  g.lineTo(21, 37); g.lineTo(21, 27); g.lineTo(4, 32); g.lineTo(4, 28); g.lineTo(21, 19); g.lineTo(21, 10);
  g.closePath(); g.fill();
  return g.getImageData(0, 0, size, size);
}

// Hull shape pointing up, also SDF
function shipIcon(size = 32) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  g.scale(size / 32, size / 32);
  g.fillStyle = "#fff";
  g.beginPath();
  g.moveTo(16, 2); g.quadraticCurveTo(25, 12, 23, 29); g.lineTo(9, 29); g.quadraticCurveTo(7, 12, 16, 2);
  g.closePath(); g.fill();
  return g.getImageData(0, 0, size, size);
}

const ALT_COLOR = [
  "case", ["get", "ground"], "#8b98a5",
  ["interpolate", ["linear"], ["get", "alt"], 0, "#ffd33d", 3000, "#ffa657", 10000, "#f778ba", 25000, "#a5d6ff", 40000, "#79c0ff"],
] as unknown as maplibregl.ExpressionSpecification;

const aircraftBase = polledLayer({
  source: "aircraft",
  url: "/api/sky/aircraft",
  refreshMs: 10000,
  layers: [
    { id: "aircraft", type: "symbol", source: "aircraft",
      layout: { "icon-image": "plane", "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 0.35, 12, 0.6, 15, 0.8],
        "icon-rotate": ["get", "track"], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true },
      paint: { "icon-color": ALT_COLOR, "icon-halo-color": "#0b0f14", "icon-halo-width": 1.5 } },
    { id: "aircraft-labels", type: "symbol", source: "aircraft", minzoom: 11,
      layout: { "text-field": ["get", "flight"], "text-font": ["Noto Sans Bold"], "text-size": 10, "text-offset": [0, 1.6] },
      paint: { "text-color": "#c9d1d9", "text-halo-color": "#0b0f14", "text-halo-width": 1.2 } },
  ],
  clickLayer: "aircraft",
  popup: (p) => {
    const alt = p.ground === true || p.ground === "true" ? "On the ground" : `${Number(p.alt).toLocaleString()} ft`;
    const vr = Number(p.vr);
    const trend = vr > 300 ? " ↑ climbing" : vr < -300 ? " ↓ descending" : "";
    return `<div class="pop"><h3>✈ ${esc(p.flight || p.reg || p.hex)}</h3>
      <p><b>${esc(alt)}</b>${trend} · ${esc(p.gs)} kt · heading ${esc(p.track)}°</p>
      <p class="muted">${esc(p.type)}${p.reg ? ` · ${esc(p.reg)}` : ""} · ADS-B via adsb.lol</p></div>`;
  },
  status: (j) => `${j.features.length} aircraft`,
});

export const aircraftLayer: MapLayer = {
  enable(map, setStatus) {
    if (!map.hasImage("plane")) map.addImage("plane", planeIcon(), { sdf: true, pixelRatio: 1 });
    return aircraftBase.enable(map, setStatus);
  },
  disable: (map) => aircraftBase.disable(map),
};

const SEV_COLOR = ["match", ["get", "severity"], 3, "#f85149", 2, "#d29922", 1, "#58a6ff", "#3fb950"] as unknown as maplibregl.ExpressionSpecification;

export const airportsLayer = polledLayer({
  source: "airports",
  url: "/api/sky/airports",
  refreshMs: 120000,
  layers: [
    { id: "airports", type: "circle", source: "airports",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 9, 13, 14], "circle-color": "#0b0f14",
        "circle-stroke-color": SEV_COLOR, "circle-stroke-width": 3 } },
    { id: "airport-labels", type: "symbol", source: "airports",
      layout: { "text-field": ["get", "code"], "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 8, 8, 13, 11],
        "text-allow-overlap": true },
      paint: { "text-color": SEV_COLOR } },
  ],
  clickLayer: "airports",
  popup: (p) => {
    const issues = JSON.parse(String(p.issues || "[]")) as { text: string }[];
    const body = issues.length
      ? issues.map((i) => `<p>${esc(i.text)}</p>`).join("")
      : "<p><b>Normal operations</b>: no FAA delays reported.</p>";
    return `<div class="pop"><h3>${esc(p.code)} · ${esc(p.name)}</h3>${body}<p class="muted">FAA National Airspace System status</p></div>`;
  },
  status: (j) => {
    const bad = (j.features as { properties: { code: string; severity: number } }[]).filter((f) => f.properties.severity >= 2);
    return bad.length ? `Delays: ${bad.map((f) => f.properties.code).join(", ")}` : "No delays at JFK, LGA, EWR, TEB";
  },
});

const shipsBase = polledLayer({
  source: "ships",
  url: "/api/sky/ships",
  refreshMs: 60000,
  noKeyMessage: "Needs Pelyr key",
  layers: [
    { id: "ships", type: "symbol", source: "ships",
      layout: { "icon-image": "ship", "icon-size": ["interpolate", ["linear"], ["zoom"], 9, 0.4, 14, 0.8],
        "icon-rotate": ["get", "hdg"], "icon-rotation-alignment": "map", "icon-allow-overlap": true },
      paint: { "icon-color": ["case", [">", ["get", "sog"], 0.5], "#39d0d8", "#4c6b70"], "icon-halo-color": "#0b0f14", "icon-halo-width": 1 } },
  ],
  clickLayer: "ships",
  popup: (p) =>
    `<div class="pop"><h3>⚓ ${esc(p.name || `MMSI ${p.mmsi}`)}</h3>${p.kind ? `<p>${esc(p.kind)}${p.len && p.len !== "null" ? ` · ${esc(p.len)} m` : ""}</p>` : ""}<p><b>${esc(Number(p.sog).toFixed(1))} kn</b> · course ${esc(p.cog)}°${p.dest ? ` · to ${esc(p.dest)}` : ""}</p><p class="muted">MMSI ${esc(p.mmsi)}${p.age != null && p.age !== "null" ? ` · ${Math.max(1, Math.round(Number(p.age) / 60))} min ago` : ""} · ${esc(p.src || "AIS")}</p><p class="muted">AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0. May be incomplete, delayed or inaccurate; not for navigation.</p></div>`,
  status: (j) => `${j.features.length} vessels · AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0 · not for navigation`,
});

export const shipsLayer: MapLayer = {
  enable(map, setStatus) {
    if (!map.hasImage("ship")) map.addImage("ship", shipIcon(), { sdf: true, pixelRatio: 1 });
    return shipsBase.enable(map, setStatus);
  },
  disable: (map) => shipsBase.disable(map),
};
