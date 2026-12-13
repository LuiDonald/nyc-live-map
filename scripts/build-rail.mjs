// Builds LIRR and Metro-North map data from the MTA's GTFS timetables.
// Usage: node scripts/build-rail.mjs lirr=<gtfs-dir> mnr=<gtfs-dir>
// Outputs web/public/data/rail-lines.geojson, rail-net.json and rail-routes.json (names and colours only, for the Delays panel).
import fs from "node:fs";
import path from "node:path";
import { eachRow, r5 } from "./lib/gtfs.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split("=")));
if (!args.lirr || !args.mnr) throw new Error("usage: node scripts/build-rail.mjs lirr=<dir> mnr=<dir>");
const out = path.join(import.meta.dirname, "..", "web", "public", "data");
const BOX = [-75.3, 39.85, -73.0, 41.55]; // the map's pan limits
const inBox = ([x, y]) => x >= BOX[0] && x <= BOX[2] && y >= BOX[1] && y <= BOX[3];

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
const nearest = (c, [x, y], from) => { let bi = -1, bd = Infinity; for (let j = from; j < c.length; j++) { const d = (c[j][0] - x) ** 2 + (c[j][1] - y) ** 2; if (d < bd) { bd = d; bi = j; } } return bi; };

const stations = {}, routes = {}, segments = {}, lines = [];
for (const [sys, dir] of [["L", args.lirr], ["M", args.mnr]]) {
  const stops = {};
  await eachRow(dir, "stops.txt", (s) => {
    if (s.location_type && s.location_type !== "0") return;
    stops[s.stop_id] = [r5(+s.stop_lon), r5(+s.stop_lat)];
    let name = s.stop_name.trim();
    if (sys === "L" && name === "Grand Central") name = "Grand Central Madison"; // LIRR's terminal, not Metro-North's
    stations[`${sys}${s.stop_id}`] = [r5(+s.stop_lon), r5(+s.stop_lat), name];
  });
  await eachRow(dir, "routes.txt", (r) => {
    routes[`${sys}${r.route_id}`] = { name: (r.route_long_name || r.route_short_name).trim(), color: "#" + (r.route_color || (sys === "L" ? "0039A6" : "EE0034")).toLowerCase() };
  });
  const trips = {};
  await eachRow(dir, "trips.txt", (t) => { trips[t.trip_id] = { route: t.route_id, shape: t.shape_id }; });
  const shapes = {};
  await eachRow(dir, "shapes.txt", (p) => { (shapes[p.shape_id] ||= []).push([+p.shape_pt_lon, +p.shape_pt_lat, +p.shape_pt_sequence]); });
  for (const k in shapes) shapes[k] = shapes[k].sort((a, b) => a[2] - b[2]).map(([x, y]) => [x, y]);
  const seq = {};
  await eachRow(dir, "stop_times.txt", (st) => { (seq[st.trip_id] ||= []).push([+st.stop_sequence, st.stop_id]); });

  // one pattern per distinct stop sequence; cut the shape between consecutive stops
  const seen = new Set(), shapeRoute = {};
  for (const [tid, rows] of Object.entries(seq)) {
    const t = trips[tid]; if (!t) continue;
    const ids = rows.sort((a, b) => a[0] - b[0]).map((r) => r[1]);
    const key = ids.join(">");
    if (t.shape && shapes[t.shape]) shapeRoute[t.shape] ||= t.route;
    if (seen.has(key)) continue; seen.add(key);
    const c = shapes[t.shape];
    let from = 0;
    for (let i = 1; i < ids.length; i++) {
      const a = ids[i - 1], b = ids[i], k = `${sys}${a}>${sys}${b}`;
      if (!stops[a] || !stops[b]) continue;
      const ia = c ? nearest(c, stops[a], from) : -1, ib = c ? nearest(c, stops[b], Math.max(0, ia)) : -1;
      if (ia >= 0) from = ia;
      if (segments[k]) continue;
      const mid = ia >= 0 && ib > ia ? c.slice(ia + 1, ib) : [];
      segments[k] = simplify([stops[a], ...mid, stops[b]], 0.0001).map(([x, y]) => [r5(x), r5(y)]);
    }
  }
  // line drawing: every shape, clipped to the pan limits and simplified
  for (const [sid, c] of Object.entries(shapes)) {
    const route = `${sys}${shapeRoute[sid] ?? ""}`;
    if (!routes[route]) continue;
    let run = [];
    const flush = () => { if (run.length > 1) lines.push({ type: "Feature", properties: { route, color: routes[route].color, sys }, geometry: { type: "LineString", coordinates: simplify(run, 0.00012).map(([x, y]) => [r5(x), r5(y)]) } }); run = []; };
    for (const p of c) { if (inBox(p)) run.push(p); else flush(); }
    flush();
  }
}

fs.writeFileSync(path.join(out, "rail-lines.geojson"), JSON.stringify({ type: "FeatureCollection", features: lines }));
fs.writeFileSync(path.join(out, "rail-net.json"), JSON.stringify({ stations, routes, segments }));
fs.writeFileSync(path.join(out, "rail-routes.json"), JSON.stringify(routes));
console.log(`stations ${Object.keys(stations).length}, routes ${Object.keys(routes).length}, segments ${Object.keys(segments).length}, line pieces ${lines.length}`);
console.log(Object.entries(routes).map(([k, r]) => `${k} ${r.name} ${r.color}`).join("\n"));
