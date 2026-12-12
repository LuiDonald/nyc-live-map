// Small GTFS helpers shared by the build scripts.
import fs from "node:fs";
import readline from "node:readline";
import path from "node:path";

export function parseCsvLine(line) {
  const r = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ",") { r.push(cur); cur = ""; } else cur += ch;
  }
  r.push(cur); return r;
}

export async function eachRow(dir, file, fn) {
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

export const r5 = (n) => Math.round(n * 1e5) / 1e5;
export const secs = (t) => { const [h, m, s] = t.split(":").map(Number); return h * 3600 + m * 60 + (s || 0); };
export const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
