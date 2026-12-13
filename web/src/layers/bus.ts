import * as maplibregl from "maplibre-gl";
import type { MapLayer, SetStatus } from "./types";

type Bus = { id: string; line: string; dest: string; lon: number; lat: number; brg: number };

const REFRESH_MS = 30000;
const MIN_ZOOM = 12; // only load buses for a neighbourhood-sized view
let timer = 0;
let popup: maplibregl.Popup | null = null;
let moveHandler: (() => void) | null = null;
let clickHandler: ((e: maplibregl.MapLayerMouseEvent) => void) | null = null;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

async function load(map: maplibregl.Map, setStatus: SetStatus) {
  const src = map.getSource("buses") as maplibregl.GeoJSONSource | undefined;
  if (!src) return;
  if (map.getZoom() < MIN_ZOOM) {
    src.setData({ type: "FeatureCollection", features: [] });
    setStatus("Zoom in to see buses");
    return;
  }
  const b = map.getBounds();
  const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((n) => n.toFixed(4)).join(",");
  try {
    const res = await fetch(`/api/bus?bbox=${bbox}`);
    const j = await res.json();
    if (!res.ok) { setStatus(j.error === "no_key" ? "Needs MTA Bus Time key" : "Source not responding · retrying"); return; }
    src.setData({
      type: "FeatureCollection",
      features: (j.buses as Bus[]).map((x) => ({ type: "Feature", properties: { ...x }, geometry: { type: "Point", coordinates: [x.lon, x.lat] } })),
    });
    setStatus(`${j.buses.length} in view`);
  } catch {
    setStatus("Source not responding · retrying");
  }
}

export const busLayer: MapLayer = {
  enable(map, setStatus) {
    map.addSource("buses", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "buses", type: "circle", source: "buses",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 3.5, 16, 7], "circle-color": "#1d9bf0",
        "circle-stroke-color": "#0b0f14", "circle-stroke-width": 1 } });
    map.addLayer({ id: "bus-labels", type: "symbol", source: "buses", minzoom: 14,
      layout: { "text-field": ["get", "line"], "text-font": ["Noto Sans Bold"], "text-size": 10, "text-offset": [0, 1.2] },
      paint: { "text-color": "#9fd3ff", "text-halo-color": "#0b0f14", "text-halo-width": 1.2 } });
    clickHandler = (e) => {
      const p = e.features?.[0]?.properties as Bus | undefined; if (!p) return;
      popup?.remove();
      popup = new maplibregl.Popup({ maxWidth: "260px" }).setLngLat(e.lngLat)
        .setHTML(`<div class="pop"><h3><span class="route-badge" style="background:#1d9bf0;color:#fff">${esc(p.line)}</span> to ${esc(p.dest)}</h3><p class="muted">Live GPS from MTA Bus Time</p></div>`)
        .addTo(map);
    };
    map.on("click", "buses", clickHandler);
    moveHandler = () => load(map, setStatus);
    map.on("moveend", moveHandler);
    timer = window.setInterval(moveHandler, REFRESH_MS);
    load(map, setStatus);
  },
  disable(map) {
    clearInterval(timer);
    if (moveHandler) map.off("moveend", moveHandler);
    if (clickHandler) map.off("click", "buses", clickHandler);
    popup?.remove(); popup = null;
    for (const l of ["bus-labels", "buses"]) if (map.getLayer(l)) map.removeLayer(l);
    if (map.getSource("buses")) map.removeSource("buses");
  },
};
