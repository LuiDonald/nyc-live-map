import { useCallback, useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { REGION } from "./region";
import { LAYERS, hasAccess, type Keys, type LayerDef } from "./layers";
import { Delays } from "./Delays";
import { Commute } from "./Commute";
import { njtRailLayer } from "./layers/njt";
import { ferryLayer } from "./layers/ferry";
import { pathLayer } from "./layers/path";
import { njbusLayer } from "./layers/njbus";
import { railLayer } from "./layers/rail";
import type { MapLayer } from "./layers/types";
import { subwayLayer } from "./layers/subway";
import { busLayer } from "./layers/bus";
import { speedsLayer, camerasLayer, incidentsLayer, crossingsLayer, njRoadsLayer } from "./layers/roads";
import { flowLayer } from "./layers/flow";
import { aircraftLayer, airportsLayer, shipsLayer } from "./layers/sky";
import { weatherLayer, citibikeLayer } from "./layers/city";

maplibregl.setWorkerUrl(workerUrl);

const STYLE = "https://tiles.openfreemap.org/styles/dark";
const IMPL: Record<string, MapLayer> = {
  subway: subwayLayer,
  bus: busLayer,
  speeds: speedsLayer,
  crossings: crossingsLayer,
  cameras: camerasLayer,
  incidents: incidentsLayer,
  planes: aircraftLayer,
  airports: airportsLayer,
  ships: shipsLayer,
  weather: weatherLayer,
  citibike: citibikeLayer,
  "njt-rail": njtRailLayer,
  "njt-bus": njbusLayer,
  rail: railLayer,
  ferry: ferryLayer,
  path: pathLayer,
  "nj-roads": njRoadsLayer,
  flow: flowLayer,
};
const DEFAULT_ON = ["subway"];

type Health = { ok: boolean; time: string; keys?: Keys } | null;

export default function App() {
  const mapDiv = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const active = useRef(new Set<string>()); // layers currently on the map
  const [loaded, setLoaded] = useState(false);
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [status, setStatusMap] = useState<Record<string, string | null>>({});
  const [health, setHealth] = useState<Health>(null);
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 600);
  const [showCommute, setShowCommute] = useState(() => localStorage.getItem("showCommute") === "on"); // off unless asked for
  useEffect(() => localStorage.setItem("showCommute", showCommute ? "on" : "off"), [showCommute]);

  useEffect(() => {
    const [z, lat, lon] = location.hash.slice(1).split("/").map(Number);
    const urlView = [z, lat, lon].every(Number.isFinite) ? { zoom: z, center: [lon, lat] as [number, number] } : null;
    const map = new maplibregl.Map({
      container: mapDiv.current!,
      style: STYLE,
      // A view in the URL (#zoom/lat/lon) wins over the default framing
      ...(urlView ?? {
        bounds: REGION.initialView,
        // leave room for the panel: on the left on desktop, on top on phones
        fitBoundsOptions: { padding: window.innerWidth < 600 ? { top: 110, bottom: 20, left: 10, right: 10 } : { top: 20, bottom: 20, left: 280, right: 20 } },
      }),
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
      <aside className={`panel${collapsed ? " collapsed" : ""}`}>
        <header>
          <button className="collapse" onClick={() => setCollapsed((c) => !c)} aria-label={collapsed ? "Show panel" : "Hide panel"}>
            {collapsed ? "▾" : "▴"}
          </button>
          <h1>NYC Live Map</h1>
          <p className="sub">{REGION.name}</p>
          <p className={`status ${health?.ok ? "ok" : "down"}`}>
            {health === null ? "Connecting…" : health.ok ? "Data proxy online" : "Data proxy offline"}
          </p>
        </header>
        <div className="panel-body">
        <Delays onPick={(at) => mapRef.current?.flyTo({ center: at, zoom: 12.5 })} />
        <button className="commute-toggle" onClick={() => setShowCommute((v) => !v)}>
          {showCommute ? "Hide" : "Show"} Edison ⇄ Penn times
        </button>
        {showCommute && <Commute />}
        {groups.map((g) => (
          <section key={g}>
            <h2>{g}</h2>
            {LAYERS.filter((l) => l.group === g && (hasAccess(l.needs, health?.keys) || !l.optional)).map((l: LayerDef) => {
              const usable = l.ready && hasAccess(l.needs, health?.keys);
              return (
              <div key={l.id} className="row">
                <label className={usable ? "" : "soon"} title={usable ? undefined : "This data source isn't connected on this site yet"}>
                  <input
                    type="checkbox"
                    disabled={!usable || !loaded}
                    checked={!!enabled[l.id]}
                    onChange={(e) => toggle(l.id, e.target.checked)}
                  />
                  {l.label}
                  {!l.ready ? <span className="tag">Phase {l.phase}</span> : !usable && <span className="tag">Coming soon</span>}
                </label>
                {enabled[l.id] && status[l.id] && <div className="layer-status">{status[l.id]}</div>}
                {enabled[l.id] && l.legend && (
                  <div className="legend">
                    {l.legend.map(([c, t]) => (
                      <span key={t}>
                        <i style={{ background: c }} />
                        {t}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              );
            })}
          </section>
        ))}
        <footer className="credits">
          <p>
            Data obtained from MTA, NJ TRANSIT, Port Authority of NY &amp; NJ, NYC DOT, NYC Open Data, 511NY, 511NJ, FAA, National Weather
            Service, Citi Bike (Lyft), adsb.lol (ODbL) and, for ships, Pelyr (pelyr.com, Pelyr Data Licence 2.0). Map © OpenFreeMap,
            OpenMapTiles, OpenStreetMap contributors.
          </p>
          <p>
            An independent project, not affiliated with or endorsed by any of these agencies. Information may not be real time and may be
            incomplete or inaccurate: check with the operator before you travel. Train positions between stations are estimated. Ship
            positions are not for navigation.
          </p>
        </footer>
        </div>
      </aside>
    </div>
  );
}
