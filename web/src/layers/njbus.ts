import * as maplibregl from "maplibre-gl";
import type { MapLayer } from "./types";
import { esc } from "./polled";

// NJ Transit buses: routes and stops from the NJT bus timetable (no key), plus live
// bus GPS and stop departures from NJ Transit's BusData API (needs the NJT login).
// Green, so buses stand apart from the orange NJ Transit trains
const COLOR = "#56d364";
let timer = 0;
let popup: maplibregl.Popup | null = null;
let liveState: "ok" | "no_key" | "not_approved" | "error" = "error";
const handlers: [string, string, (e: maplibregl.MapLayerMouseEvent) => void][] = [];
const empty = { type: "FeatureCollection" as const, features: [] };

function on(map: maplibregl.Map, type: string, layer: string, fn: (e: maplibregl.MapLayerMouseEvent) => void) {
  map.on(type as "click", layer, fn);
  handlers.push([type, layer, fn]);
}

const liveNote = () =>
  liveState === "no_key" ? "Live times need your NJ Transit developer login."
  : liveState === "not_approved" ? "Live times appear once NJ Transit approves your BusData access."
  : "Live times unavailable right now.";

const routeChips = (routes: string) =>
  routes.split(" ").filter(Boolean).map((r) => `<span class="njb-chip">${esc(r)}</span>`).join("");

async function stopPopup(map: maplibregl.Map, lngLat: maplibregl.LngLat, p: { code: string; name: string; routes: string }) {
  const head = `<h3>🚌 ${esc(p.name)}</h3><div class="njb-chips">${routeChips(p.routes)}</div>`;
  const foot = `<p class="muted">Stop #${esc(p.code)} · NJ Transit</p>`;
  popup?.remove();
  popup = new maplibregl.Popup({ maxWidth: "300px" }).setLngLat(lngLat).setHTML(`<div class="pop">${head}<p class="muted">Loading departures…</p>${foot}</div>`).addTo(map);
  const mine = popup;
  let body = "";
  try {
    const r = await fetch(`/api/njbus/stop/${encodeURIComponent(p.code)}`);
    const j = await r.json();
    if (r.ok) {
      const rows = (j.departures as { route: string; to: string; time: string; status: string; live: boolean }[]);
      body = rows.length
        ? `<h4>Next buses</h4>${rows.slice(0, 8).map((d) => `<div class="arr"><span class="njb-chip">${esc(d.route)}</span><span class="dest">${esc(d.to)}</span><span class="min">${esc(d.time)}${d.live ? " ●" : ""}</span></div>`).join("")}`
        : "<p>No buses in the next 90 minutes.</p>";
      if (j.message) body += `<p class="muted">${esc(j.message)}</p>`;
    } else {
      liveState = j.error === "no_key" || j.error === "not_approved" ? j.error : "error";
      body = `<p class="key-note">${liveNote()}</p>`;
    }
  } catch {
    body = `<p class="muted">${liveNote()}</p>`;
  }
  if (popup === mine) mine.setHTML(`<div class="pop">${head}${body}${foot}</div>`);
}

async function refresh(map: maplibregl.Map, setStatus: (s: string) => void) {
  try {
    const r = await fetch("/api/njbus/buses");
    const j = await r.json();
    if (r.ok) {
      liveState = "ok";
      (map.getSource("njbus-live") as maplibregl.GeoJSONSource | undefined)?.setData(j);
      setStatus(`${j.features.length} buses live`);
      return;
    }
    liveState = j.error === "no_key" || j.error === "not_approved" ? j.error : "error";
  } catch {
    liveState = "error";
  }
  setStatus(liveState === "no_key" ? "Routes & stops · live buses need NJT login"
    : liveState === "not_approved" ? "Routes & stops · live buses after NJT approval"
    : "Routes & stops · live feed unavailable");
}

export const njbusLayer: MapLayer = {
  async enable(map, setStatus) {
    map.addSource("njbus-lines", { type: "geojson", data: "/data/njbus-lines.geojson" });
    map.addSource("njbus-stops", { type: "geojson", data: "/data/njbus-stops.geojson" });
    map.addSource("njbus-live", { type: "geojson", data: empty });
    map.addLayer({ id: "njbus-lines", type: "line", source: "njbus-lines", minzoom: 9,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": COLOR, "line-opacity": ["interpolate", ["linear"], ["zoom"], 9, 0.18, 13, 0.4], "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.6, 14, 2] } });
    map.addLayer({ id: "njbus-line-labels", type: "symbol", source: "njbus-lines", minzoom: 13,
      layout: { "symbol-placement": "line", "symbol-spacing": 300, "text-field": ["get", "route"], "text-font": ["Noto Sans Bold"], "text-size": 10 },
      paint: { "text-color": COLOR, "text-halo-color": "#0b0f14", "text-halo-width": 1.5 } });
    map.addLayer({ id: "njbus-stops", type: "circle", source: "njbus-stops", minzoom: 13.5,
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 13.5, 2.5, 17, 5], "circle-color": "#0b0f14", "circle-stroke-color": COLOR, "circle-stroke-width": 1.5 } });
    map.addLayer({ id: "njbus-live", type: "circle", source: "njbus-live",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 3, 14, 6], "circle-color": COLOR, "circle-stroke-color": "#0b0f14", "circle-stroke-width": 1 } });
    map.addLayer({ id: "njbus-live-labels", type: "symbol", source: "njbus-live", minzoom: 12,
      layout: { "text-field": ["get", "route"], "text-font": ["Noto Sans Bold"], "text-size": 10, "text-offset": [0, 1.2], "text-allow-overlap": false },
      paint: { "text-color": "#e6edf3", "text-halo-color": "#0b0f14", "text-halo-width": 1.2 } });

    on(map, "click", "njbus-stops", (e) => {
      const f = e.features?.[0];
      if (f) stopPopup(map, e.lngLat, f.properties as { code: string; name: string; routes: string });
    });
    on(map, "click", "njbus-live", (e) => {
      const p = e.features?.[0]?.properties as { route: string; dest: string; late: number; load: string } | undefined;
      if (!p) return;
      const late = Number(p.late), mins = Math.round(Math.abs(late) / 60);
      const status = mins < 2 ? "On time" : late > 0 ? `${mins} min late` : `${mins} min early`;
      popup?.remove();
      popup = new maplibregl.Popup({ maxWidth: "260px" }).setLngLat(e.lngLat).setHTML(
        `<div class="pop"><h3><span class="njb-chip">${esc(p.route)}</span> ${esc(p.dest)}</h3><p><b>${status}</b>${p.load ? ` · ${esc(p.load)}` : ""}</p><p class="muted">Live GPS · NJ Transit BusData</p></div>`).addTo(map);
    });
    for (const l of ["njbus-stops", "njbus-live"]) {
      on(map, "mouseenter", l, () => (map.getCanvas().style.cursor = "pointer"));
      on(map, "mouseleave", l, () => (map.getCanvas().style.cursor = ""));
    }
    await refresh(map, setStatus);
    timer = window.setInterval(() => refresh(map, setStatus), 30000);
  },
  disable(map) {
    clearInterval(timer);
    for (const [type, layer, fn] of handlers.splice(0)) map.off(type as "click", layer, fn);
    popup?.remove(); popup = null;
    for (const l of ["njbus-live-labels", "njbus-live", "njbus-stops", "njbus-line-labels", "njbus-lines"]) if (map.getLayer(l)) map.removeLayer(l);
    for (const s of ["njbus-live", "njbus-stops", "njbus-lines"]) if (map.getSource(s)) map.removeSource(s);
  },
};
