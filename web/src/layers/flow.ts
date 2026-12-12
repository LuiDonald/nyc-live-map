import type { MapLayer } from "./types";

// TomTom traffic flow tiles for every road (NJ Turnpike, Parkway, Route 1, local streets).
// Tiles come through the Worker, which holds the key. Needs TOMTOM_KEY.
export const flowLayer: MapLayer = {
  async enable(map, setStatus) {
    const health = await fetch("/api/health").then((r) => r.json()).catch(() => null);
    if (!health?.keys?.tomtom) {
      setStatus("Needs TomTom key (optional)");
      return;
    }
    map.addSource("flow", { type: "raster", tiles: [`${location.origin}/api/flow/{z}/{x}/{y}`], tileSize: 256, minzoom: 6, maxzoom: 18,
      attribution: "Traffic © TomTom" });
    map.addLayer({ id: "flow", type: "raster", source: "flow", paint: { "raster-opacity": 0.85 } }, map.getLayer("subway-lines") ? "subway-lines" : undefined);
    setStatus("Live speeds on every road");
  },
  disable(map) {
    if (map.getLayer("flow")) map.removeLayer("flow");
    if (map.getSource("flow")) map.removeSource("flow");
  },
};
