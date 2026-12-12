import { polledLayer, esc } from "./polled";

// NJ Transit rail, live GPS (needs NJT developer login)
export const njtRailLayer = polledLayer({
  source: "njt-rail",
  url: "/api/njt/trains",
  refreshMs: 30000,
  noKeyMessage: "Needs NJ Transit login",
  layers: [
    { id: "njt-rail", type: "circle", source: "njt-rail",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 4, 13, 8], "circle-color": "#f0883e",
        "circle-stroke-color": "#0b0f14", "circle-stroke-width": 1.5 } },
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
