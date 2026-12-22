// Builds NJ Transit rail and light rail track lines from the NJT rail GTFS timetable.
// Usage: node scripts/build-njrail.mjs <gtfs-dir>
// Outputs web/public/data/njrail-lines.geojson: one path per line (branches included),
// in NJ Transit's own line colours, clipped to the map area; and njrail-net.json: train
// stations and the track between each pair of consecutive stops, used to place the trains.
import fs from "node:fs";
import path from "node:path";
import { eachRow, r5 } from "./lib/gtfs.mjs";

const dir = process.argv[2];
if (!dir) throw new Error("usage: node scripts/build-njrail.mjs <gtfs-dir>");
const out = path.join(import.meta.dirname, "..", "web", "public", "data");
const BOX = [-75.3, 39.85, -73.0, 41.55]; // the map's pan limits
const inBox = ([x, y]) => x >= BOX[0] && x <= BOX[2] && y >= BOX[1] && y <= BOX[3];

// Lines: several route_ids share one name and colour (e.g. Montclair-Boonton weekday and weekend).
const routeLine = {};
const lineInfo = {};
await eachRow(dir, "routes.txt", (r) => {
  const name = r.route_long_name.trim();
  routeLine[r.route_id] = name;
  lineInfo[name] ||= { color: `#${(r.route_color || "f0883e").trim()}`, light: r.route_type === "0" };
});

// The Meadowlands Rail Line (stadium events only) has two-point, station-to-station shapes
// that draw as straight lines across the marsh; its track is drawn by the other lines.
const SKIP = new Set(["Meadowlands Rail Line"]);

const shapeLine = {}; // shape_id -> line name
const tripShape = {}; // heavy rail trips only: trip_id -> shape_id
await eachRow(dir, "trips.txt", (t) => {
  const line = routeLine[t.route_id];
  if (!SKIP.has(line)) shapeLine[t.shape_id] ||= line;
  if (!lineInfo[line].light) tripShape[t.trip_id] = t.shape_id;
});

const shapes = {};
await eachRow(dir, "shapes.txt", (p) => {
  if (shapeLine[p.shape_id]) (shapes[p.shape_id] ||= []).push([+p.shape_pt_lon, +p.shape_pt_lat, +p.shape_pt_sequence]);
});

// Douglas-Peucker simplification (degrees)
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      let t = L ? ((pts[i][0] - ax) * dx + (pts[i][1] - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
      const d = (pts[i][0] - ax - t * dx) ** 2 + (pts[i][1] - ay - t * dy) ** 2;
      if (d > best) { best = d; bi = i; }
    }
    if (best > tol * tol) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// Points every ~40 m along a path, so coverage checks don't miss long straight segments.
const STEP = 0.0004;
function densify(pts) {
  const outPts = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const n = Math.ceil(Math.hypot(bx - ax, by - ay) / STEP);
    for (let k = 1; k <= n; k++) outPts.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  return outPts;
}
const cell = ([x, y]) => `${Math.floor(x / STEP)},${Math.floor(y / STEP)}`;
const near = (covered, [x, y]) => {
  const cx = Math.floor(x / STEP), cy = Math.floor(y / STEP);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (covered.has(`${cx + dx},${cy + dy}`)) return true;
  return false;
};

// Per line: longest variant first, then only the stretches no earlier variant covers
// (branches, spurs, terminal loops), each joined to the track it leaves from.
const byLine = {};
for (const [sid, pts] of Object.entries(shapes)) {
  (byLine[shapeLine[sid]] ||= []).push(densify(pts.sort((a, b) => a[2] - b[2]).map(([x, y]) => [x, y]).filter(inBox)));
}
const features = [];
for (const [line, variants] of Object.entries(byLine)) {
  const covered = new Set();
  const { color, light } = lineInfo[line];
  for (const pts of variants.sort((a, b) => b.length - a.length)) {
    let run = [];
    const flush = (end) => {
      if (end) run.push(end);
      if (run.length > 2) features.push({ type: "Feature", properties: { line, color, light },
        geometry: { type: "LineString", coordinates: simplify(run, 0.00006).map(([x, y]) => [r5(x), r5(y)]) } });
      run = [];
    };
    for (let i = 0; i < pts.length; i++) {
      if (!near(covered, pts[i])) {
        if (!run.length && i > 0) run.push(pts[i - 1]);
        run.push(pts[i]);
      } else if (run.length) flush(pts[i]);
    }
    flush();
    for (const p of pts) covered.add(cell(p));
  }
}

// Heavy rail first so light rail draws on top where they meet
features.sort((a, b) => Number(a.properties.light) - Number(b.properties.light));
fs.writeFileSync(path.join(out, "njrail-lines.geojson"), JSON.stringify({ type: "FeatureCollection", features }));
const lines = [...new Set(features.map((f) => f.properties.line))];
console.log(`lines ${lines.length} (${lines.join(", ")}), pieces ${features.length}, points ${features.reduce((a, f) => a + f.geometry.coordinates.length, 0)}`);

// Stations and stop-to-stop track for placing trains (stop ids match NJ Transit's real-time feed)
// The timetable shouts its names: "EDISON STATION" -> "Edison", "NEW YORK PENN STATION" -> "New York Penn Station"
const NAMES = { "NEWARK AIRPORT RAILROAD STATION": "Newark Airport", "WAYNE/ROUTE 23 TRANSIT CENTER [RR]": "Wayne/Route 23", "RAMSEY ROUTE 17 STATION": "Ramsey Route 17", "MEADOWLANDS RAIL STATION": "Meadowlands", "EDISON STATION": "Edison", "HOHOKUS": "Ho-Ho-Kus", "MSU": "Montclair State University" };
const niceName = (n) => NAMES[n] ?? n.toLowerCase().replace(/(^|[\s/.-])([a-z])/g, (_, a, b) => a + b.toUpperCase()).replace(/\bN([jy])\b/g, (m) => m.toUpperCase());
const stops = {};
await eachRow(dir, "stops.txt", (s) => { stops[s.stop_id] = [r5(+s.stop_lon), r5(+s.stop_lat), niceName(s.stop_name.trim())]; });
const calls = {};
await eachRow(dir, "stop_times.txt", (st) => { if (tripShape[st.trip_id] !== undefined) (calls[st.trip_id] ||= []).push([+st.stop_sequence, st.stop_id]); });
const nearest = (c, [x, y], from) => {
  let bi = from, bd = Infinity;
  for (let j = from; j < c.length; j++) { const d = (c[j][0] - x) ** 2 + (c[j][1] - y) ** 2; if (d < bd) { bd = d; bi = j; } }
  return bi;
};
const stations = {}, segments = {}, patterns = new Set();
for (const [trip, rows] of Object.entries(calls)) {
  const ids = rows.sort((a, b) => a[0] - b[0]).map((r) => r[1]);
  const key = ids.join(">");
  if (patterns.has(key)) continue;
  patterns.add(key);
  for (const id of ids) stations[id] = stops[id];
  const c = shapes[tripShape[trip]]; // already in order: sorted while drawing the lines above
  for (let i = 1, from = 0; i < ids.length; i++) {
    const a = stops[ids[i - 1]].slice(0, 2), b = stops[ids[i]].slice(0, 2), k = `${ids[i - 1]}>${ids[i]}`;
    const ia = c ? nearest(c, a, from) : 0, ib = c ? nearest(c, b, ia) : 0;
    from = ia;
    if (segments[k]) continue;
    const mid = ib > ia ? c.slice(ia + 1, ib).map(([x, y]) => [x, y]) : [];
    segments[k] = simplify([a, ...mid, b], 0.0001).map(([x, y]) => [r5(x), r5(y)]);
  }
}
fs.writeFileSync(path.join(out, "njrail-net.json"), JSON.stringify({ stations, segments }));
console.log(`stations ${Object.keys(stations).length}, segments ${Object.keys(segments).length}`);
