import * as maplibregl from "maplibre-gl";
import type { MapLayer, SetStatus } from "./types";

// A layer backed by one JSON endpoint that returns a GeoJSON FeatureCollection,
// refreshed on an interval. Covers most "fetch, draw, click for details" layers.
type Options = {
  source: string;
  url: string;
  refreshMs: number;
  layers: maplibregl.LayerSpecification[];
  clickLayer?: string;
  popup?: (props: Record<string, unknown>) => string;
  status?: (json: any) => string;
  noKeyMessage?: string;
  beforeId?: string; // draw under this layer if it exists (e.g. keep roads under trains)
};

export function polledLayer(o: Options): MapLayer {
  let timer = 0;
  let popup: maplibregl.Popup | null = null;
  let click: ((e: maplibregl.MapLayerMouseEvent) => void) | null = null;
  const enter = (map: maplibregl.Map) => () => (map.getCanvas().style.cursor = "pointer");
  const leave = (map: maplibregl.Map) => () => (map.getCanvas().style.cursor = "");
  let onEnter: (() => void) | null = null, onLeave: (() => void) | null = null;

  let lastOk = 0; // when this layer last got good data; on failure the map keeps showing it
  const down = () =>
    lastOk ? `Source not responding · showing data from ${Math.max(1, Math.round((Date.now() - lastOk) / 60000))} min ago` : "Source not responding · retrying";
  async function load(map: maplibregl.Map, setStatus: SetStatus) {
    try {
      const res = await fetch(o.url);
      const j = await res.json();
      if (!res.ok) {
        setStatus(j.error === "no_key" ? o.noKeyMessage ?? "Needs an API key" : j.error === "not_approved" ? "Waiting on NJ Transit data access" : down());
        return;
      }
      (map.getSource(o.source) as maplibregl.GeoJSONSource | undefined)?.setData(j);
      lastOk = Date.now();
      setStatus(o.status ? o.status(j) : `${j.features.length} shown`);
    } catch {
      setStatus(down());
    }
  }

  return {
    async enable(map, setStatus) {
      map.addSource(o.source, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      const before = o.beforeId && map.getLayer(o.beforeId) ? o.beforeId : undefined;
      for (const l of o.layers) map.addLayer(l, before);
      if (o.clickLayer && o.popup) {
        const html = o.popup;
        click = (e) => {
          const p = e.features?.[0]?.properties; if (!p) return;
          popup?.remove();
          popup = new maplibregl.Popup({ maxWidth: "340px" }).setLngLat(e.lngLat).setHTML(html(p)).addTo(map);
          liveImages(popup);
        };
        map.on("click", o.clickLayer, click);
        map.on("mouseenter", o.clickLayer, (onEnter = enter(map)));
        map.on("mouseleave", o.clickLayer, (onLeave = leave(map)));
      }
      await load(map, setStatus);
      timer = window.setInterval(() => load(map, setStatus), o.refreshMs);
    },
    disable(map) {
      clearInterval(timer);
      if (o.clickLayer) {
        if (click) map.off("click", o.clickLayer, click);
        if (onEnter) map.off("mouseenter", o.clickLayer, onEnter);
        if (onLeave) map.off("mouseleave", o.clickLayer, onLeave);
      }
      popup?.remove(); popup = null;
      for (const l of [...o.layers].reverse()) if (map.getLayer(l.id)) map.removeLayer(l.id);
      if (map.getSource(o.source)) map.removeSource(o.source);
    },
  };
}

// Images marked data-live (traffic cameras) reload every few seconds while their popup is open.
// The next frame loads off-screen first, so the picture never blanks between frames.
const LIVE_MS = 3000;
function liveImages(popup: maplibregl.Popup) {
  const imgs = [...popup.getElement().querySelectorAll<HTMLImageElement>("img[data-live]")];
  if (!imgs.length) return;
  const tick = () => {
    if (document.hidden) return;
    for (const img of imgs) {
      const next = new Image();
      const url = new URL(img.src);
      url.searchParams.set("t", String(Date.now()));
      next.onload = () => (img.src = next.src);
      next.src = url.toString();
    }
  };
  const timer = window.setInterval(tick, LIVE_MS);
  popup.on("close", () => clearInterval(timer));
}

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function ago(iso: string) {
  // NYC Open Data timestamps are local New York time without an offset
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}
