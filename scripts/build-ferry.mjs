// Builds ferry map data from GTFS timetables.
// Usage: node scripts/build-ferry.mjs <prefix>=<gtfs-dir> [...]
//   e.g. nf=/tmp/nycferry si=/tmp/siferry
// Outputs web/public/data/ferry-lines.geojson and ferry-net.json.
import fs from "node:fs";
import readline from "node:readline";
import path from "node:path";

const out = path.join(import.meta.dirname, "..", "web", "public", "data");
const feeds = process.argv.slice(2).map((a) => a.split("="));
if (!feeds.length) throw new Error("usage: node scripts/build-ferry.mjs nf=<dir> si=<dir>");

function parseCsvLine(line) {
  const r = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ",") { r.push(cur); cur = ""; } else cur += ch;
  }
  r.push(cur); return r;
}
async function eachRow(dir, file, fn) {
  const p = path.join(dir, file);
  if (!fs.existsSync(p)) return;
  const rl = readline.createInterface({ input: fs.createReadStream(p) });
  let head = null;
  for await (const raw of rl) {
    const line = raw.replace(/^﻿/, "").replace(/\r$/, "");
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (!head) { head = cols; continue; }
    const o = {}; head.forEach((h, i) => (o[h] = cols[i])); fn(o);
  }
}
const r5 = (n) => Math.round(n * 1e5) / 1e5;
const secs = (t) => { const [h, m, s] = t.split(":").map(Number); return h * 3600 + m * 60 + (s || 0); };

const routes = {}, stops = {}, services = {}, trips = [], segments = {}, lineFeatures = [];

for (const [px, dirArg] of feeds) {
  // GTFS files may sit one folder down inside the zip
  let dir = dirArg;
  if (!fs.existsSync(path.join(dir, "stops.txt"))) {
    const sub = fs.readdirSync(dir).find((d) => fs.existsSync(path.join(dir, d, "stops.txt")));
    if (sub) dir = path.join(dir, sub);
  }
  const id = (x) => `${px}:${x}`;
  await eachRow(dir, "routes.txt", (r) => {
    routes[id(r.route_id)] = { name: r.route_long_name || r.route_short_name, short: r.route_short_name || "", color: "#" + (r.route_color || "1d9bf0"), text: "#" + (r.route_text_color || "FFFFFF") };
  });
  await eachRow(dir, "stops.txt", (s) => { stops[id(s.stop_id)] = [r5(+s.stop_lon), r5(+s.stop_lat), s.stop_name]; });
  await eachRow(dir, "calendar.txt", (c) => {
    services[id(c.service_id)] = { days: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((d) => c[d] === "1" ? 1 : 0), start: c.start_date, end: c.end_date, add: [], remove: [] };
  });
  await eachRow(dir, "calendar_dates.txt", (c) => {
    const s = (services[id(c.service_id)] ||= { days: [0, 0, 0, 0, 0, 0, 0], start: "", end: "", add: [], remove: [] });
    (c.exception_type === "1" ? s.add : s.remove).push(c.date);
  });
  const shapes = {};
  await eachRow(dir, "shapes.txt", (p) => { (shapes[p.shape_id] ||= []).push([+p.shape_pt_lon, +p.shape_pt_lat, +p.shape_pt_sequence]); });
  for (const k in shapes) shapes[k] = shapes[k].sort((a, b) => a[2] - b[2]).map(([x, y]) => [r5(x), r5(y)]);

  const tripMeta = {};
  await eachRow(dir, "trips.txt", (t) => { tripMeta[t.trip_id] = t; });
  const times = {};
  await eachRow(dir, "stop_times.txt", (st) => { (times[st.trip_id] ||= []).push([+st.stop_sequence, st.stop_id, secs(st.departure_time || st.arrival_time)]); });
  const freqs = {};
  await eachRow(dir, "frequencies.txt", (f) => { (freqs[f.trip_id] ||= []).push(f); });

  const usedShapes = new Map();
  for (const [tid, rows] of Object.entries(times)) {
    const t = tripMeta[tid]; if (!t) continue;
    const seq = rows.sort((a, b) => a[0] - b[0]).map(([, s, d]) => [id(s), d]);
    const starts = freqs[tid]
      ? freqs[tid].flatMap((f) => { const o = []; for (let x = secs(f.start_time); x < secs(f.end_time); x += +f.headway_secs) o.push(x - seq[0][1]); return o; })
      : [0];
    for (const off of starts) trips.push([id(t.route_id), id(t.service_id), t.trip_headsign || stops[seq[seq.length - 1][0]]?.[2] || "", seq.map(([s, d]) => [s, d + off]), id(tid)]);
    if (t.shape_id && shapes[t.shape_id]) usedShapes.set(t.shape_id, t.route_id);
    // track segments between consecutive stops, cut from the trip's shape
    const coords = shapes[t.shape_id];
    for (let i = 1; i < seq.length; i++) {
      const a = seq[i - 1][0], b = seq[i][0], k = `${a}>${b}`;
      if (segments[k] || !stops[a] || !stops[b]) continue;
      let seg = [[stops[a][0], stops[a][1]], [stops[b][0], stops[b][1]]];
      if (coords) {
        const near = (x, y, from) => { let bi = -1, bd = Infinity; for (let j = from; j < coords.length; j++) { const d = (coords[j][0] - x) ** 2 + (coords[j][1] - y) ** 2; if (d < bd) { bd = d; bi = j; } } return bi; };
        const ia = near(stops[a][0], stops[a][1], 0), ib = near(stops[b][0], stops[b][1], Math.max(0, ia));
        if (ia >= 0 && ib > ia) seg = [[stops[a][0], stops[a][1]], ...coords.slice(ia + 1, ib), [stops[b][0], stops[b][1]]];
      }
      segments[k] = seg;
    }
  }
  for (const [sid, rid] of usedShapes) {
    lineFeatures.push({ type: "Feature", properties: { route: id(rid), color: routes[id(rid)]?.color ?? "#1d9bf0" }, geometry: { type: "LineString", coordinates: shapes[sid] } });
  }
}

// Piers with the routes that serve them
const pierRoutes = {};
for (const [r, , , seq] of trips) for (const [s] of seq) (pierRoutes[s] ||= new Set()).add(r);
const piers = Object.entries(stops).filter(([sid]) => pierRoutes[sid]).map(([sid, [x, y, name]]) => ({
  type: "Feature", properties: { id: sid, name, routes: [...pierRoutes[sid]].join(" ") }, geometry: { type: "Point", coordinates: [x, y] },
}));

fs.writeFileSync(path.join(out, "ferry-lines.geojson"), JSON.stringify({ type: "FeatureCollection", features: lineFeatures }));
fs.writeFileSync(path.join(out, "ferry-net.json"), JSON.stringify({ routes, stops, services, trips, segments, piers: { type: "FeatureCollection", features: piers } }));
console.log(`routes ${Object.keys(routes).length}, piers ${piers.length}, trips ${trips.length}, segments ${Object.keys(segments).length}, lines ${lineFeatures.length}`);
