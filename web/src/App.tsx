import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { REGION } from "./region";
import { LAYERS, type LayerDef } from "./layers";

maplibregl.setWorkerUrl(workerUrl);

const STYLE = "https://tiles.openfreemap.org/styles/dark";

type Health = { ok: boolean; time: string } | null;

export default function App() {
  const mapDiv = useRef<HTMLDivElement>(null);
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [health, setHealth] = useState<Health>(null);

  useEffect(() => {
    const map = new maplibregl.Map({
      container: mapDiv.current!,
      style: STYLE,
      bounds: REGION.initialView,
      fitBoundsOptions: { padding: { top: 20, bottom: 20, left: 280, right: 20 } },
      maxBounds: [
        [REGION.bounds[0] - 0.5, REGION.bounds[1] - 0.5],
        [REGION.bounds[2] + 0.5, REGION.bounds[3] + 0.5],
      ],
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl(), "bottom-right");
    return () => map.remove();
  }, []);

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
              <label key={l.id} className={l.ready ? "" : "soon"}>
                <input
                  type="checkbox"
                  disabled={!l.ready}
                  checked={!!enabled[l.id]}
                  onChange={(e) => setEnabled({ ...enabled, [l.id]: e.target.checked })}
                />
                {l.label}
                {!l.ready && <span className="tag">Phase {l.phase}</span>}
              </label>
            ))}
          </section>
        ))}
      </aside>
    </div>
  );
}
