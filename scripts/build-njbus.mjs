// Builds NJ Transit bus map data from the NJT bus GTFS timetable.
// Usage: node scripts/build-njbus.mjs <gtfs-dir>
// Outputs web/public/data/njbus-lines.geojson and njbus-stops.geojson (map area only).
import fs from "node:fs";
import path from "node:path";
import { eachRow, r5 } from "./lib/gtfs.mjs";

const dir = process.argv[2];
if (!dir) throw new Error("usage: node scripts/build-njbus.mjs <gtfs-dir>");
const out = path.join(import.meta.dirname, "..", "web", "public", "data");
const BOX = [-74.8, 40.33, -73.5, 41.05]; // map area plus a margin
const inBox = (x, y) => x >= BOX[0] && x <= BOX[2] && y >= BOX[1] && y <= BOX[3];

const routes = {};
await eachRow(dir, "routes.txt", (r) => { routes[r.route_id] = r.route_short_name; });

// trips: route, direction, shape, headsign
const tripRoute = {}, shapeCount = {}, heads = {};
const cleanHead = (h, route) => h.replace(/-?\s*Exact Fare.*$/i, "").replace(new RegExp(`^${route}\\s+`), "").replace(/\s+/g, " ").trim();
await eachRow(dir, "trips.txt", (t) => {
  const route = routes[t.route_id];
  tripRoute[t.trip_id] = route;
  const k = `${route}|${t.direction_id}`;
  ((shapeCount[k] ||= {})[t.shape_id] ||= 0);
  shapeCount[k][t.shape_id]++;
  const h = cleanHead(t.trip_headsign, route);
  ((heads[k] ||= {})[h] ||= 0);
  heads[k][h]++;
});

// For each route and direction keep the shapes that carry most trips (up to 3, >=15% of trips)
const keep = {}; // shape_id -> { route, dir }
for (const [k, counts] of Object.entries(shapeCount)) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const [route, dirn] = k.split("|");
  Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .forEach(([sid, n], i) => { if (i === 0 || n / total >= 0.15) keep[sid] = { route, dir: dirn }; });
}
const topHead = (k) => Object.entries(heads[k] ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";

const shapes = {};
await eachRow(dir, "shapes.txt", (p) => { if (keep[p.shape_id]) (shapes[p.shape_id] ||= []).push([+p.shape_pt_lon, +p.shape_pt_lat, +p.shape_pt_sequence]); });

// Douglas-Peucker simplification (degrees)
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keepIdx = new Uint8Array(pts.length); keepIdx[0] = keepIdx[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
      const d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      if (d > best) { best = d; bi = i; }
    }
    if (best > tol * tol) { keepIdx[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keepIdx[i]);
}

const lines = [];
for (const [sid, pts] of Object.entries(shapes)) {
  const { route, dir: dirn } = keep[sid];
  const coords = pts.sort((a, b) => a[2] - b[2]).map(([x, y]) => [x, y]);
  // clip: split into runs of points inside the box
  let run = [];
  const flush = () => { if (run.length > 1) lines.push({ type: "Feature", properties: { route, head: topHead(`${route}|${dirn}`) }, geometry: { type: "LineString", coordinates: simplify(run, 0.00015).map(([x, y]) => [r5(x), r5(y)]) } }); run = []; };
  for (const c of coords) { if (inBox(c[0], c[1])) run.push(c); else flush(); }
  flush();
}

// stops in the area, with the routes that serve them
const stopRoutes = {};
await eachRow(dir, "stop_times.txt", (st) => { const r = tripRoute[st.trip_id]; if (r) (stopRoutes[st.stop_id] ||= new Set()).add(r); });
const num = (r) => parseInt(r, 10) || 9999;
const stops = [];
await eachRow(dir, "stops.txt", (s) => {
  const x = +s.stop_lon, y = +s.stop_lat;
  if (!inBox(x, y) || !stopRoutes[s.stop_id]) return;
  const rs = [...stopRoutes[s.stop_id]].sort((a, b) => num(a) - num(b) || a.localeCompare(b));
  stops.push({ type: "Feature", properties: { code: s.stop_code, name: s.stop_name.replace(/\s+/g, " ").trim(), routes: rs.join(" ") }, geometry: { type: "Point", coordinates: [r5(x), r5(y)] } });
});

fs.writeFileSync(path.join(out, "njbus-lines.geojson"), JSON.stringify({ type: "FeatureCollection", features: lines }));
fs.writeFileSync(path.join(out, "njbus-stops.geojson"), JSON.stringify({ type: "FeatureCollection", features: stops }));
const routesInArea = new Set(lines.map((l) => l.properties.route));
console.log(`routes in area ${routesInArea.size}, line pieces ${lines.length}, points ${lines.reduce((a, l) => a + l.geometry.coordinates.length, 0)}, stops ${stops.length}`);
