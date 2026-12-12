import { useCallback, useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { REGION } from "./region";
import { LAYERS, type LayerDef } from "./layers";
import type { MapLayer } from "./layers/types";
import { subwayLayer } from "./layers/subway";
import { busLayer } from "./layers/bus";
import { speedsLayer, camerasLayer, incidentsLayer } from "./layers/roads";
import { aircraftLayer, airportsLayer, shipsLayer } from "./layers/sky";

maplibregl.setWorkerUrl(workerUrl);

const STYLE = "https://tiles.openfreemap.org/styles/dark";
const IMPL: Record<string, MapLayer> = {
  subway: subwayLayer,
  bus: busLayer,
  speeds: speedsLayer,
  cameras: camerasLayer,
  incidents: incidentsLayer,
  planes: aircraftLayer,
  airports: airportsLayer,
  ships: shipsLayer,
};
const DEFAULT_ON = ["subway"];

type Health = { ok: boolean; time: string } | null;

export default function App() {
  const mapDiv = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const active = useRef(new Set<string>()); // layers currently on the map
  const [loaded, setLoaded] = useState(false);
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [status, setStatusMap] = useState<Record<string, string | null>>({});
  const [health, setHealth] = useState<Health>(null);

  useEffect(() => {
    const [z, lat, lon] = location.hash.slice(1).split("/").map(Number);
    const urlView = [z, lat, lon].every(Number.isFinite) ? { zoom: z, center: [lon, lat] as [number, number] } : null;
    const map = new maplibregl.Map({
      container: mapDiv.current!,
      style: STYLE,
      // A view in the URL (#zoom/lat/lon) wins over the default framing
      ...(urlView ?? { bounds: REGION.initialView, fitBoundsOptions: { padding: { top: 20, bottom: 20, left: 280, right: 20 } } }),
      maxBounds: [
        [REGION.bounds[0] - 0.5, REGION.bounds[1] - 0.5],
        [REGION.bounds[2] + 0.5, REGION.bounds[3] + 0.5],
      ],
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl(), "bottom-right");
    // Layers can be added once the style is parsed; no need to wait for every tile
    map.once("style.load", () => setLoaded(true));
    map.once("load", () => setLoaded(true));
    // Keep the view in the URL so it can be bookmarked or shared
    map.on("moveend", () => {
      const c = map.getCenter();
      history.replaceState(null, "", `#${map.getZoom().toFixed(2)}/${c.lat.toFixed(4)}/${c.lng.toFixed(4)}`);
    });
    mapRef.current = map;
    if (import.meta.env.DEV) (window as unknown as { __map: maplibregl.Map }).__map = map;
    return () => {
      map.remove();
      mapRef.current = null;
      active.current.clear();
      setLoaded(false);
    };
  }, []);

  const toggle = useCallback(async (id: string, on: boolean) => {
    const map = mapRef.current;
    const impl = IMPL[id];
    if (!map || !impl) return;
    // Safe to call twice (React dev mode runs effects twice)
    if (on === active.current.has(id)) return;
    if (on) active.current.add(id);
    else active.current.delete(id);
    setEnabled((e) => ({ ...e, [id]: on }));
    const setStatus = (msg: string | null) => setStatusMap((s) => ({ ...s, [id]: msg }));
    if (on) await impl.enable(map, setStatus);
    else {
      impl.disable(map);
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    if (loaded) DEFAULT_ON.forEach((id) => toggle(id, true));
  }, [loaded, toggle]);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => setHealth({ ok: false, time: "" }));
  }, []);

  const groups = [...new Set(LAYERS.map((l) => l.group))];

  return (
    <div className="app">
      <div ref={mapDiv} className="map" />
      <aside className="panel">
        <header>
          <h1>NYC Live Map</h1>
          <p className="sub">{REGION.name}</p>
          <p className={`status ${health?.ok ? "ok" : "down"}`}>
            {health === null ? "Connecting…" : health.ok ? "Data proxy online" : "Data proxy offline"}
          </p>
        </header>
        {groups.map((g) => (
          <section key={g}>
            <h2>{g}</h2>
            {LAYERS.filter((l) => l.group === g).map((l: LayerDef) => (
              <div key={l.id} className="row">
                <label className={l.ready ? "" : "soon"}>
                  <input
                    type="checkbox"
                    disabled={!l.ready || !loaded}
                    checked={!!enabled[l.id]}
                    onChange={(e) => toggle(l.id, e.target.checked)}
                  />
                  {l.label}
                  {!l.ready && <span className="tag">Phase {l.phase}</span>}
                </label>
                {enabled[l.id] && status[l.id] && <div className="layer-status">{status[l.id]}</div>}
              </div>
            ))}
          </section>
        ))}
      </aside>
    </div>
  );
}
