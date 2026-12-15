// Registry of map layers. Each phase adds entries here.
export type LayerDef = {
  id: string;
  label: string;
  group: "Transit" | "Roads" | "Sky & Water" | "City" | "NJ Corridor";
  phase: number;
  ready: boolean;
  legend?: [string, string][]; // [color, label]
  needs?: Need; // data access this layer can't work without
  optional?: boolean; // hide it entirely (rather than grey it out) when that access is missing
};

// Keys reported by /api/health; "ships" is either ship source.
export type Need = "mtaBusTime" | "ny511" | "tomtom" | "ships" | "njTransit";
export type Keys = Partial<Record<"mtaBusTime" | "ny511" | "tomtom" | "pelyr" | "aisstream" | "njTransit", boolean>>;
export const hasAccess = (need: Need | undefined, keys: Keys | undefined) =>
  !need || !keys ? true : need === "ships" ? !!(keys.pelyr || keys.aisstream) : !!keys[need];

const SPEED_LEGEND: [string, string][] = [["#3fb950", "30+ mph"], ["#d29922", "15–30"], ["#f85149", "<15"], ["#6e7681", "no data"]];
const ALT_LEGEND: [string, string][] = [["#ffd33d", "low"], ["#f778ba", "10k ft"], ["#79c0ff", "cruise"], ["#8b98a5", "ground"]];
const BIKE_LEGEND: [string, string][] = [["#3fb950", "plenty"], ["#d29922", "few"], ["#f85149", "empty"]];
const AIRPORT_LEGEND: [string, string][] = [["#3fb950", "normal"], ["#58a6ff", "notice"], ["#d29922", "delays"], ["#f85149", "stop"]];

export const LAYERS: LayerDef[] = [
  { id: "subway", label: "Subway trains", group: "Transit", phase: 1, ready: true },
  { id: "rail", label: "LIRR & Metro-North", group: "Transit", phase: 9, ready: true },
  { id: "bus", label: "MTA buses (live GPS)", group: "Transit", phase: 1, ready: true, needs: "mtaBusTime" },
  { id: "flow", label: "Traffic flow, all roads (TomTom)", group: "Roads", phase: 8, ready: true, legend: SPEED_LEGEND.slice(0, 3), needs: "tomtom", optional: true },
  { id: "speeds", label: "Road speeds", group: "Roads", phase: 2, ready: true, legend: SPEED_LEGEND },
  { id: "crossings", label: "Bridges & tunnels", group: "Roads", phase: 7, ready: true, legend: SPEED_LEGEND },
  { id: "cameras", label: "Traffic cameras", group: "Roads", phase: 2, ready: true },
  { id: "incidents", label: "Incidents & roadworks", group: "Roads", phase: 2, ready: true, needs: "ny511" },
  { id: "planes", label: "Aircraft", group: "Sky & Water", phase: 3, ready: true, legend: ALT_LEGEND },
  { id: "ships", label: "Ships (AIS)", group: "Sky & Water", phase: 3, ready: true, needs: "ships" },
  { id: "airports", label: "Airport delays", group: "Sky & Water", phase: 3, ready: true, legend: AIRPORT_LEGEND },
  { id: "ferry", label: "Ferries", group: "Sky & Water", phase: 7, ready: true },
  { id: "weather", label: "Weather warnings", group: "City", phase: 4, ready: true },
  { id: "citibike", label: "Citi Bike docks", group: "City", phase: 4, ready: true, legend: BIKE_LEGEND },
  { id: "path", label: "PATH trains", group: "NJ Corridor", phase: 8, ready: true },
  { id: "nj-roads", label: "NJ road events (511NJ)", group: "NJ Corridor", phase: 8, ready: true },
  { id: "njt-rail", label: "NJ Transit trains", group: "NJ Corridor", phase: 6, ready: true, needs: "njTransit", legend: [["#f0883e", "train"]] },
  { id: "njt-bus", label: "NJ Transit buses", group: "NJ Corridor", phase: 6, ready: true, legend: [["#56d364", "bus"]] },
];
