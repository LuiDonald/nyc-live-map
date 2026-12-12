// Builds PATH map data from the PATH GTFS timetable.
// Usage: node scripts/build-path.mjs <gtfs-dir>
// Outputs web/public/data/path-lines.geojson and path-net.json.
import fs from "node:fs";
import path from "node:path";
import { eachRow, r5, secs, median } from "./lib/gtfs.mjs";

const dir = process.argv[2];
if (!dir) throw new Error("usage: node scripts/build-path.mjs <gtfs-dir>");
const out = path.join(import.meta.dirname, "..", "web", "public", "data");

// Station codes used by the Port Authority's RidePATH real-time feed
const CODES = {
  "Newark": "NWK", "Harrison": "HAR", "Journal Square": "JSQ", "Grove Street": "GRV", "Exchange Place": "EXP",
  "Newport": "NEW", "Hoboken": "HOB", "World Trade Center": "WTC", "Christopher Street": "CHR",
  "9th Street": "09S", "14th Street": "14S", "23rd Street": "23S", "33rd Street": "33S",
};

const stops = {}, stations = {};
await eachRow(dir, "stops.txt", (s) => { stops[s.stop_id] = s; });
for (const s of Object.values(stops)) if (s.location_type === "1" && CODES[s.stop_name]) stations[CODES[s.stop_name]] = [r5(+s.stop_lon), r5(+s.stop_lat), s.stop_name];
const codeOf = (stopId) => {
  let s = stops[stopId];
  while (s && s.location_type !== "1" && s.parent_station) s = stops[s.parent_station];
  return s ? CODES[s.stop_name] : undefined;
};

const routes = {};
await eachRow(dir, "routes.txt", (r) => { routes[r.route_id] = { name: r.route_long_name, color: "#" + r.route_color.toLowerCase() }; });
const trips = {};
await eachRow(dir, "trips.txt", (t) => { trips[t.trip_id] = t; });
const shapes = {};
await eachRow(dir, "shapes.txt", (p) => { (shapes[p.shape_id] ||= []).push([+p.shape_pt_lon, +p.shape_pt_lat, +p.shape_pt_sequence]); });
for (const k in shapes) shapes[k] = shapes[k].sort((a, b) => a[2] - b[2]).map(([x, y]) => [r5(x), r5(y)]);

const times = {};
await eachRow(dir, "stop_times.txt", (st) => { (times[st.trip_id] ||= []).push([+st.stop_sequence, codeOf(st.stop_id), secs(st.departure_time || st.arrival_time)]); });

// Most common station sequence per route + direction, with segment times
const patterns = {}; // key -> { count, seq, dts: [[...]], shape }
for (const [tid, rows] of Object.entries(times)) {
  const t = trips[tid]; if (!t) continue;
  const seq = rows.sort((a, b) => a[0] - b[0]).filter((r) => r[1]);
  const codes = seq.map((r) => r[1]);
  const key = `${t.route_id}|${t.direction_id}|${codes.join("-")}`;
  const p = (patterns[key] ||= { route: t.route_id, codes, count: 0, dts: codes.slice(1).map(() => []), shape: t.shape_id });
  p.count++;
  seq.slice(1).forEach((r, i) => p.dts[i].length < 60 && p.dts[i].push(r[2] - seq[i][2]));
}
const best = {};
for (const p of Object.values(patterns)) {
  const k = `${p.route}|${p.codes[0]}|${p.codes[p.codes.length - 1]}`;
  if (!best[k] || p.count > best[k].count) best[k] = p;
}

const segments = {};
const near = (c, x, y, from) => { let bi = -1, bd = Infinity; for (let j = from; j < c.length; j++) { const d = (c[j][0] - x) ** 2 + (c[j][1] - y) ** 2; if (d < bd) { bd = d; bi = j; } } return bi; };
const outPatterns = Object.values(best).map((p) => {
  const coords = shapes[p.shape];
  for (let i = 1; i < p.codes.length; i++) {
    const a = p.codes[i - 1], b = p.codes[i], k = `${a}>${b}`;
    if (segments[k]) continue;
    let seg = [[stations[a][0], stations[a][1]], [stations[b][0], stations[b][1]]];
    if (coords) {
      const ia = near(coords, stations[a][0], stations[a][1], 0), ib = near(coords, stations[b][0], stations[b][1], Math.max(0, ia));
      if (ia >= 0 && ib > ia) seg = [[stations[a][0], stations[a][1]], ...coords.slice(ia + 1, ib), [stations[b][0], stations[b][1]]];
    }
    segments[k] = seg;
  }
  return { route: p.route, color: routes[p.route].color, codes: p.codes, secs: p.dts.map((d) => Math.max(60, median(d) || 120)) };
});

// Line drawing: one feature per pattern, built from its segments
const lines = outPatterns.map((p) => ({
  type: "Feature", properties: { route: p.route, color: p.color, name: routes[p.route].name },
  geometry: { type: "LineString", coordinates: p.codes.slice(1).flatMap((b, i) => segments[`${p.codes[i]}>${b}`].slice(i ? 1 : 0)) },
}));

fs.writeFileSync(path.join(out, "path-lines.geojson"), JSON.stringify({ type: "FeatureCollection", features: lines }));
fs.writeFileSync(path.join(out, "path-net.json"), JSON.stringify({ stations, routes, patterns: outPatterns, segments }));
console.log(`stations ${Object.keys(stations).length}, patterns ${outPatterns.length}, segments ${Object.keys(segments).length}`);
outPatterns.forEach((p) => console.log(" ", routes[p.route].name, p.codes.join("-"), p.secs.join(",")));
