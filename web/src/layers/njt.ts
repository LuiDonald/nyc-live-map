import { polledLayer, esc } from "./polled";
import type { MapLayer } from "./types";

// NJ Transit rail, live GPS (needs NJT developer login)
const trains = polledLayer({
  source: "njt-rail",
  url: "/api/njt/trains",
  refreshMs: 30000,
  noKeyMessage: "Needs NJ Transit login",
  layers: [
    { id: "njt-rail", type: "circle", source: "njt-rail",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 4, 13, 8], "circle-color": "#f0883e",
        "circle-stroke-color": "#ffffff", "circle-stroke-width": 1.5 } },
    { id: "njt-rail-labels", type: "symbol", source: "njt-rail", minzoom: 10,
      layout: { "text-field": ["get", "id"], "text-font": ["Noto Sans Bold"], "text-size": 10, "text-offset": [0, 1.3] },
      paint: { "text-color": "#ffc58a", "text-halo-color": "#0b0f14", "text-halo-width": 1.2 } },
  ],
  clickLayer: "njt-rail",
  popup: (p) => {
    const late = Number(p.lateMin);
    return `<div class="pop"><h3>NJ Transit #${esc(p.id)}</h3><p>${esc(p.line)} · ${esc(p.dir)}</p>
      <p>Next stop <b>${esc(p.next)}</b> · ${late > 0 ? `<span style="color:#f85149">${late} min late</span>` : "on time"}</p>
      <p class="muted">Live GPS from NJ Transit</p></div>`;
  },
  status: (j) => `${j.features.length} trains`,
});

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
    return trains.enable(map, setStatus);
  },
  disable(map) {
    trains.disable(map);
    for (const l of TRACK) if (map.getLayer(l)) map.removeLayer(l);
    if (map.getSource("njt-track")) map.removeSource("njt-track");
  },
};
