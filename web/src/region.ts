// The area the map covers. Change this to move or widen coverage.
export const REGION = {
  name: "NYC + Central NJ",
  center: [-74.05, 40.68] as [number, number],
  zoom: 9.6,
  // First view: frames Manhattan down to Edison
  initialView: [-74.48, 40.48, -73.78, 40.88] as [number, number, number, number],
  // [west, south, east, north]: NYC down to Edison / New Brunswick
  bounds: [-74.75, 40.38, -73.55, 41.0] as [number, number, number, number],
};
