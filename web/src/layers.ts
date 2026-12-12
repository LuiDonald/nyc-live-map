// Registry of map layers. Each phase adds entries here.
export type LayerDef = {
  id: string;
  label: string;
  group: "Transit" | "Roads" | "Sky & Water" | "City" | "NJ Corridor";
  phase: number;
  ready: boolean;
};

export const LAYERS: LayerDef[] = [
  { id: "subway", label: "Subway trains", group: "Transit", phase: 1, ready: false },
  { id: "bus", label: "MTA buses (live GPS)", group: "Transit", phase: 1, ready: false },
  { id: "speeds", label: "Road speeds", group: "Roads", phase: 2, ready: false },
  { id: "cameras", label: "Traffic cameras", group: "Roads", phase: 2, ready: false },
  { id: "incidents", label: "Incidents & roadworks", group: "Roads", phase: 2, ready: false },
  { id: "planes", label: "Aircraft", group: "Sky & Water", phase: 3, ready: false },
  { id: "ships", label: "Ships (AIS)", group: "Sky & Water", phase: 3, ready: false },
  { id: "airports", label: "Airport delays", group: "Sky & Water", phase: 3, ready: false },
  { id: "weather", label: "Weather warnings", group: "City", phase: 4, ready: false },
  { id: "citibike", label: "Citi Bike docks", group: "City", phase: 4, ready: false },
  { id: "njt-rail", label: "NJ Transit trains", group: "NJ Corridor", phase: 6, ready: false },
  { id: "njt-bus", label: "NJ Transit buses", group: "NJ Corridor", phase: 6, ready: false },
];
