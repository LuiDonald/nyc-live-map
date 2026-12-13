// Builds static subway map data from the MTA's GTFS timetable.
// Usage: node scripts/build-subway.mjs <unzipped-gtfs-dir>
// Outputs to web/public/data/: subway-lines.geojson, subway-stations.geojson, subway-net.json
import fs from "node:fs";
import readline from "node:readline";
import path from "node:path";

const dir = process.argv[2];
if (!dir) throw new Error("usage: node scripts/build-subway.mjs <gtfs-dir>");
const out = path.join(import.meta.dirname, "..", "web", "public", "data");
fs.mkdirSync(out, { recursive: true });

function parseCsvLine(line) {
  const r = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ",") { r.push(cur); cur = ""; } else cur += ch;
  }
  r.push(cur); return r;
}
async function eachRow(file, fn) {
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, file)) });
  let head = null;
  for await (const raw of rl) {
    const line = raw.replace(/^﻿/, "");
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (!head) { head = cols; continue; }
    const o = {}; head.forEach((h, i) => (o[h] = cols[i])); fn(o);
  }
}
const r5 = (n) => Math.round(n * 1e5) / 1e5;
const secs = (t) => { const [h, m, s] = t.split(":").map(Number); return h * 3600 + m * 60 + s; };

// Douglas-Peucker simplification
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let md = 0, mi = -1;
    const [x1, y1] = pts[a], [x2, y2] = pts[b], dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy || 1e-12;
    for (let i = a + 1; i < b; i++) {
      const t = Math.max(0, Math.min(1, ((pts[i][0] - x1) * dx + (pts[i][1] - y1) * dy) / L));
      const d = Math.hypot(pts[i][0] - (x1 + t * dx), pts[i][1] - (y1 + t * dy));
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// Routes
const routes = {};
await eachRow("routes.txt", (r) => {
  routes[r.route_id] = { color: "#" + (r.route_color || "808183"), text: "#" + (r.route_text_color || "FFFFFF"), name: r.route_long_name };
});

// Stops
const stops = {}; const stations = [];
await eachRow("stops.txt", (s) => {
  stops[s.stop_id] = { lon: +s.stop_lon, lat: +s.stop_lat, name: s.stop_name, parent: s.parent_station || s.stop_id };
  if (s.location_type === "1") stations.push(s);
});

// Shapes
const shapes = {};
await eachRow("shapes.txt", (p) => { (shapes[p.shape_id] ||= []).push([+p.shape_pt_lon, +p.shape_pt_lat, +p.shape_pt_sequence]); });
for (const k in shapes) shapes[k] = shapes[k].sort((a, b) => a[2] - b[2]).map(([x, y]) => [x, y]);

// Trips
const trips = {}; const lineShapes = new Map(); // shape_id -> route
await eachRow("trips.txt", (t) => {
  trips[t.trip_id] = { route: t.route_id, shape: t.shape_id };
  if (t.shape_id && shapes[t.shape_id] && t.direction_id === "0") lineShapes.set(t.shape_id, t.route_id);
});

// Station -> routes served
const stationRoutes = {};

// Walk stop_times: predecessor stats and track segments
const prevCount = {}; // `${route}|${stop}` -> { prev: {stop: [count, secsArray]} }
const segments = {}; // `${a}>${b}` -> coords
function nearestIdx(coords, lon, lat, from) {
  let best = -1, bd = Infinity;
  for (let i = from; i < coords.length; i++) {
    const d = (coords[i][0] - lon) ** 2 + (coords[i][1] - lat) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
let curTrip = null, prevRow = null;
await eachRow("stop_times.txt", (st) => {
  const trip = trips[st.trip_id]; if (!trip) return;
  const parent = stops[st.stop_id]?.parent;
  if (parent) (stationRoutes[parent] ||= new Set()).add(trip.route);
  if (st.trip_id !== curTrip) { curTrip = st.trip_id; prevRow = st; return; }
  const a = prevRow.stop_id, b = st.stop_id, dt = secs(st.arrival_time) - secs(prevRow.departure_time || prevRow.arrival_time);
  const k = `${trip.route}|${b}`;
  const e = ((prevCount[k] ||= {})[a] ||= [0, []]);
  e[0]++; if (e[1].length < 50) e[1].push(dt);
  const sk = `${a}>${b}`;
  if (!segments[sk] && stops[a] && stops[b]) {
    const coords = shapes[trip.shape];
    let seg = null;
    if (coords) {
      const i = nearestIdx(coords, stops[a].lon, stops[a].lat, 0);
      const j = nearestIdx(coords, stops[b].lon, stops[b].lat, i);
      if (i >= 0 && j > i && j - i < 400) seg = coords.slice(i, j + 1);
    }
    seg ||= [[stops[a].lon, stops[a].lat], [stops[b].lon, stops[b].lat]];
    seg[0] = [stops[a].lon, stops[a].lat]; seg[seg.length - 1] = [stops[b].lon, stops[b].lat];
    segments[sk] = simplify(seg, 0.00003).map(([x, y]) => [r5(x), r5(y)]);
  }
  prevRow = st;
});

const prev = {};
for (const k in prevCount) {
  let best = null, bc = -1;
  for (const [a, [c, ts]] of Object.entries(prevCount[k])) if (c > bc) { bc = c; best = [a, ts]; }
  const ts = best[1].sort((x, y) => x - y);
  prev[k] = [best[0], Math.max(30, ts[ts.length >> 1] || 90)];
}

// Lines GeoJSON (one feature per unique northbound shape)
const lineFeatures = [];
for (const [sid, route] of lineShapes) {
  const r = routes[route] || { color: "#808183" };
  lineFeatures.push({ type: "Feature", properties: { route, color: r.color },
    geometry: { type: "LineString", coordinates: simplify(shapes[sid], 0.00005).map(([x, y]) => [r5(x), r5(y)]) } });
}
// Stations GeoJSON
const stationFeatures = stations.map((s) => ({ type: "Feature",
  properties: { id: s.stop_id, name: s.stop_name, routes: [...(stationRoutes[s.stop_id] || [])].sort().join(" ") },
  geometry: { type: "Point", coordinates: [r5(+s.stop_lon), r5(+s.stop_lat)] } }));

// Direction labels shown on platform signs (MTA Subway Stations, data.ny.gov 39hk-dx4f),
// keyed by parent stop: [north label, south label]. "Inbound" (toward Manhattan) becomes
// "Manhattan"; "Outbound" becomes the terminal most trips that way end at; "Last Stop" becomes "".
const tripStops = {};
await eachRow("stop_times.txt", (st) => { (tripStops[st.trip_id] ||= []).push([+st.stop_sequence, st.stop_id]); });
const terminals = {}; // `${parent}${dir}` -> { terminalName: count }
for (const list of Object.values(tripStops)) {
  list.sort((a, b) => a[0] - b[0]);
  const last = stops[list[list.length - 1][1]];
  if (!last) continue;
  const tname = stops[last.parent]?.name ?? last.name;
  for (const [, id] of list.slice(0, -1)) {
    const d = id.slice(-1); if (d !== "N" && d !== "S") continue;
    const k = stops[id].parent + d;
    (terminals[k] ||= {})[tname] = (terminals[k][tname] || 0) + 1;
  }
}
const topTerminal = (k) => Object.entries(terminals[k] ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
const labels = {};
const rows = await (await fetch("https://data.ny.gov/resource/39hk-dx4f.json?$limit=1000")).json();
for (const r of rows) {
  const fix = (label, d) => /^last stop$/i.test(label) ? "" : /^inbound$/i.test(label) ? "Manhattan" : /^outbound$/i.test(label) ? (topTerminal(r.gtfs_stop_id + d) || label) : label;
  labels[r.gtfs_stop_id] = [fix(r.north_direction_label ?? "", "N"), fix(r.south_direction_label ?? "", "S")];
}

const net = {
  routes, labels,
  stops: Object.fromEntries(Object.entries(stops).filter(([id]) => /[NS]$/.test(id)).map(([id, s]) => [id, [r5(s.lon), r5(s.lat), s.name, s.parent]])),
  prev, segments,
};
fs.writeFileSync(path.join(out, "subway-lines.geojson"), JSON.stringify({ type: "FeatureCollection", features: lineFeatures }));
fs.writeFileSync(path.join(out, "subway-stations.geojson"), JSON.stringify({ type: "FeatureCollection", features: stationFeatures }));
fs.writeFileSync(path.join(out, "subway-net.json"), JSON.stringify(net));
console.log(`lines ${lineFeatures.length}, stations ${stationFeatures.length}, prev ${Object.keys(prev).length}, segments ${Object.keys(segments).length}`);
