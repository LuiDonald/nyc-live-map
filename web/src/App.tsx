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

// Phones get a bottom sheet with tabs instead of the side panel.
const PHONE = "(max-width: 600px)";
function usePhone() {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE).matches);
  useEffect(() => {
    const q = window.matchMedia(PHONE);
    const on = (e: MediaQueryListEvent) => setPhone(e.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return phone;
}
type Sheet = "peek" | "half" | "full";
type Tab = "delays" | "layers" | "commute";
const TABS: [Tab, string][] = [["delays", "Delays"], ["layers", "Layers"], ["commute", "Edison ⇄ Penn"]];
const UP: Record<Sheet, Sheet> = { peek: "half", half: "full", full: "full" };
const DOWN: Record<Sheet, Sheet> = { peek: "peek", half: "peek", full: "half" };

type Health = { ok: boolean; time: string; keys?: Keys } | null;

export default function App() {
  const mapDiv = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const active = useRef(new Set<string>()); // layers currently on the map
  const [loaded, setLoaded] = useState(false);
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [status, setStatusMap] = useState<Record<string, string | null>>({});
  const [health, setHealth] = useState<Health>(null);
  const isPhone = usePhone();
  const [sheet, setSheet] = useState<Sheet>("peek"); // phones: how far the bottom sheet is pulled up
  const [tab, setTab] = useState<Tab>("layers");
  const [showCommute, setShowCommute] = useState(() => localStorage.getItem("showCommute") === "on"); // off unless asked for
  useEffect(() => localStorage.setItem("showCommute", showCommute ? "on" : "off"), [showCommute]);

  useEffect(() => {
    const phone = window.matchMedia(PHONE).matches;
    const [z, lat, lon] = location.hash.slice(1).split("/").map(Number);
    const urlView = [z, lat, lon].every(Number.isFinite) ? { zoom: z, center: [lon, lat] as [number, number] } : null;
    const map = new maplibregl.Map({
      container: mapDiv.current!,
      style: STYLE,
      // A view in the URL (#zoom/lat/lon) wins over the default framing
      ...(urlView ?? {
        bounds: REGION.initialView,
        // leave room for the panel: on the left on desktop, the bottom sheet on phones
        fitBoundsOptions: { padding: phone ? { top: 50, bottom: 130, left: 10, right: 10 } : { top: 20, bottom: 20, left: 280, right: 20 } },
      }),
      maxBounds: [
        [REGION.bounds[0] - 0.5, REGION.bounds[1] - 0.5],
        [REGION.bounds[2] + 0.5, REGION.bounds[3] + 0.5],
      ],
      attributionControl: false,
    });
    // On phones the bottom sheet covers the lower corners, so the controls go to the top
    map.addControl(new maplibregl.AttributionControl({ compact: true }), phone ? "top-left" : "bottom-right");
    // MapLibre opens the compact credits at first; on a phone fold them to the ⓘ button
    if (phone) {
      const fold = () => mapDiv.current?.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
      map.once("load", fold);
      map.once("idle", fold);
    }
    map.addControl(new maplibregl.NavigationControl({ showCompass: !phone }), phone ? "top-right" : "bottom-right");
    // "Where am I": the position stays in the browser and is never sent to the server
    map.addControl(
      new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true, fitBoundsOptions: { maxZoom: 14 } }),
      phone ? "top-right" : "bottom-right",
    );
    if (window.matchMedia("(pointer: coarse)").matches) snapTaps(map);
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
  const pick = (at: [number, number]) => {
    if (isPhone) setSheet("peek"); // show the map, not the list
    mapRef.current?.flyTo({ center: at, zoom: 12.5 });
  };
  const statusLine = (
    <p className={`status ${health?.ok ? "ok" : "down"}`}>
      {health === null ? "Connecting…" : health.ok ? "Data proxy online" : "Data proxy offline"}
    </p>
  );
  const layerList = (
    <>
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
    </>
  );
  const credits = (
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
  );

  if (isPhone) {
    // Bottom sheet: drag or tap the handle to pull it up or down; tap a tab to open it
    const openTab = (t: Tab) => {
      if (t === tab && sheet !== "peek") setSheet("peek");
      else {
        setTab(t);
        if (sheet === "peek") setSheet("half");
      }
    };
    return (
      <div className="app">
        <div ref={mapDiv} className="map" />
        <aside className={`sheet ${sheet}`} aria-label="Map panel">
          <div
            className="sheet-grab"
            onPointerDown={(e) => dragStart(e, (dir) => setSheet((s) => (dir > 0 ? DOWN[s] : UP[s])))}
          >
            <button className="sheet-handle" onClick={() => setSheet((s) => (s === "peek" ? "half" : "peek"))} aria-label={sheet === "peek" ? "Pull up the panel" : "Lower the panel"}>
              <span />
            </button>
            <header className="sheet-head">
              <h1>NYC Live Map</h1>
              {statusLine}
            </header>
            <nav className="sheet-tabs" role="tablist">
              {TABS.map(([t, label]) => (
                <button key={t} role="tab" aria-selected={tab === t && sheet !== "peek"} className={tab === t && sheet !== "peek" ? "on" : ""} onClick={() => openTab(t)}>
                  {label}
                </button>
              ))}
            </nav>
          </div>
          <div className="sheet-body">
            {/* Delays and layers stay mounted so they keep updating while hidden */}
            <div hidden={tab !== "delays"}><Delays onPick={pick} /></div>
            <div hidden={tab !== "layers"}>{layerList}{credits}</div>
            {tab === "commute" && <Commute />}
          </div>
        </aside>
      </div>
    );
  }

  return (
    <div className="app">
      <div ref={mapDiv} className="map" />
      <aside className="panel">
        <header>
          <h1>NYC Live Map</h1>
          <p className="sub">{REGION.name}</p>
          {statusLine}
        </header>
        <div className="panel-body">
        <Delays onPick={pick} />
        <button className="commute-toggle" onClick={() => setShowCommute((v) => !v)}>
          {showCommute ? "Hide" : "Show"} Edison ⇄ Penn times
        </button>
        {showCommute && <Commute />}
        {layerList}
        {credits}
        </div>
      </aside>
    </div>
  );
}

// A vertical swipe on the sheet's top bar: dir is +1 (down) or -1 (up); short taps are ignored
function dragStart(e: React.PointerEvent, done: (dir: number) => void) {
  const y0 = e.clientY;
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointerup", up);
    const dy = ev.clientY - y0;
    if (Math.abs(dy) > 30) done(Math.sign(dy));
  };
  window.addEventListener("pointerup", up);
}

// Fingers are less precise than a mouse: a tap that just misses a dot, plane or train is
// replayed as a tap on the nearest one within TAP_PX, so the layers' own click handlers fire.
const TAP_PX = 18;
const BASEMAP = "openmaptiles";
function snapTaps(map: maplibregl.Map) {
  const replayed = new WeakSet<Event>();
  map.on("click", (e) => {
    if (replayed.has(e.originalEvent)) return;
    const ours = (map.getStyle().layers ?? [])
      .filter((l) => (l.type === "circle" || l.type === "symbol") && "source" in l && l.source !== BASEMAP)
      .map((l) => l.id);
    if (!ours.length || map.queryRenderedFeatures(e.point, { layers: ours }).length) return; // a direct hit
    const { x, y } = e.point;
    let best: maplibregl.Point | null = null;
    let bestD = Infinity;
    for (const f of map.queryRenderedFeatures([[x - TAP_PX, y - TAP_PX], [x + TAP_PX, y + TAP_PX]], { layers: ours })) {
      if (f.geometry.type !== "Point") continue;
      const p = map.project(f.geometry.coordinates as [number, number]);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestD) [best, bestD] = [p, d];
    }
    if (!best || bestD > TAP_PX) return;
    const r = map.getCanvas().getBoundingClientRect();
    const ev = new MouseEvent("click", { clientX: r.left + best.x, clientY: r.top + best.y });
    replayed.add(ev);
    map.fire(new maplibregl.MapMouseEvent("click", map, ev));
  });
}
