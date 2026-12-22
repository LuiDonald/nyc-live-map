// Where each NJ Transit train is, and when it reaches each stop. Pure functions, so they can
// be tested without a map (web/test/njtrain.test.ts). Times are unix seconds, distances miles.
export type Pt = [number, number];
export type Stop = [id: string, sched: number, dep: number, arr: number];
export type Train = { id: string; line: string; dir: string; next: Pt | null; gps: [number, number, number] | null; stops: Stop[] };
export type Net = { stations: Record<string, [number, number, string]>; segments: Record<string, Pt[]> };
export type Spot = {
  at: Pt;
  how: "live" | "estimated" | "station"; // recent report · from stop times · waiting at its first stop
  to: string; // stop the train is heading for
  left: number | null; // miles of track to that stop; null when drawn off the known track
  path?: Path;
};
type Path = { c: Pt[]; at: number[]; len: number }; // at[i] = miles from the start to point i

export const HOME = "38"; // Edison

const GPS_MAX_AGE = 600; // ignore position reports older than this
const LIVE_AGE = 300; // up to this age a report still counts as live
const NEAR_TRACK = 0.25; // a report this close to the expected track is placed on it
const AT_STOP = 0.15; // "at the station"; also how far short of the next stop a dot waits
const TOP_SPEED = 80 / 3600; // miles a second
const MAX_RUN = 75; // seconds a dot runs on past a report; a longer silence usually means the train slowed or stopped

const miles = (a: Pt, b: Pt) => Math.hypot((a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180), a[1] - b[1]) * 69.17;

function measure(c: Pt[]): Path {
  const at = [0];
  for (let i = 1; i < c.length; i++) at.push(at[i - 1] + miles(c[i - 1], c[i]));
  return { c, at, len: at[at.length - 1] };
}

export function pointAt(p: Path, d: number): Pt {
  if (d <= 0) return p.c[0];
  if (d >= p.len) return p.c[p.c.length - 1];
  let i = 1;
  while (p.at[i] < d) i++;
  const k = (d - p.at[i - 1]) / (p.at[i] - p.at[i - 1]), a = p.c[i - 1], b = p.c[i];
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}

// Nearest point on the path: how far along it is, and how far away from it `q` is
function project(p: Path, q: Pt): { d: number; off: number } {
  const k = Math.cos((q[1] * Math.PI) / 180);
  let best = { d: 0, off: Infinity };
  for (let i = 1; i < p.c.length; i++) {
    const ax = (p.c[i - 1][0] - q[0]) * k, ay = p.c[i - 1][1] - q[1];
    const dx = (p.c[i][0] - p.c[i - 1][0]) * k, dy = p.c[i][1] - p.c[i - 1][1], L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    const off = Math.hypot(ax + t * dx, ay + t * dy) * 69.17;
    if (off < best.off) best = { d: p.at[i - 1] + t * (p.at[i] - p.at[i - 1]), off };
  }
  return best;
}

const station = (net: Net, id: string): Pt | null => (net.stations[id] ? [net.stations[id][0], net.stations[id][1]] : null);

// Track between two stops: the timetable's own segment, else a straight line
function segment(net: Net, a: string, b: string): Pt[] {
  const s = net.segments[`${a}>${b}`];
  if (s) return s;
  const A = station(net, a), B = station(net, b);
  return A && B ? [A, B] : [];
}

// Index of the next stop. NJ Transit reports it as a station position; without one, go by time.
export function nextIndex(t: Train, net: Net, now: number): number {
  if (t.next) {
    let bi = -1, bd = 0.5;
    t.stops.forEach(([id], i) => {
      const s = station(net, id), d = s ? miles(s, t.next!) : Infinity;
      if (d < bd) { bd = d; bi = i; }
    });
    if (bi >= 0) return bi;
  }
  const i = t.stops.findIndex((s) => s[2] > now);
  return i >= 0 ? i : t.stops.length - 1;
}

// Best position now: the last report moved along the track so the train reaches its next stop
// on time, or the same from the previous stop's departure when there is no recent report.
export function locate(t: Train, net: Net, now: number): Spot | null {
  const g = t.gps && now - t.gps[2] < GPS_MAX_AGE ? t.gps : null;
  const live = !!g && now - g[2] < LIVE_AGE;
  const i = nextIndex(t, net, now);
  if (i < 0) return live ? { at: [g![0], g![1]], how: "live", to: "", left: null } : null;
  const to = t.stops[i][0];
  if (i === 0) {
    if (live) return { at: [g![0], g![1]], how: "live", to, left: null };
    const s = station(net, to);
    return s && { at: s, how: "station", to, left: null };
  }
  const prev = t.stops[i - 1], lead = i > 1 ? segment(net, t.stops[i - 2][0], prev[0]) : [];
  const leg = segment(net, prev[0], to);
  if (leg.length < 2) return live ? { at: [g![0], g![1]], how: "live", to, left: null } : null;
  // include the stretch before the previous stop: a report can lag just behind it
  const path = measure([...lead.slice(0, -1), ...leg]), prevAt = path.len - measure(leg).len;

  let d = prevAt, from = prev[2], how: Spot["how"] = "estimated";
  if (g) {
    const p = project(path, [g[0], g[1]]);
    if (p.off < NEAR_TRACK) {
      d = p.d;
      from = Math.abs(d - prevAt) < AT_STOP ? Math.max(g[2], prev[2]) : g[2]; // standing at the stop until it leaves
      if (live) how = "live";
    } else if (live) return { at: [g[0], g[1]], how: "live", to, left: null };
  }
  const due = Math.max(t.stops[i][3], from + (path.len - d) / TOP_SPEED);
  const until = how === "live" ? Math.min(now, from + MAX_RUN) : now;
  const f = Math.max(0, Math.min(1, (until - from) / (due - from || 1)));
  const at = Math.min(d + (path.len - d) * f, Math.max(d, path.len - AT_STOP)); // wait short of the stop until NJ Transit says it left
  return { at: pointAt(path, at), how, to, left: path.len - at, path };
}

// A new report slightly behind the drawn dot means it ran ahead: hold it there, never slide back.
export function settle(before: Spot | undefined, s: Spot): Spot {
  if (!before || before.to !== s.to || before.left == null || s.left == null || !s.path) return s;
  const ahead = s.left - before.left;
  return ahead > 0 && ahead < 0.5 ? { ...s, left: before.left, at: pointAt(s.path, s.path.len - before.left) } : s;
}

// Expected time at a stop: timetable time plus the delay. Trains don't leave early, so a
// negative delay counts as on time. `late` always equals the gap between the two clock times.
export function timing([, sched, dep]: Stop): { sched: number; eta: number; late: number } {
  const eta = Math.max(sched, dep);
  return { sched, eta, late: Math.floor(eta / 60) - Math.floor(sched / 60) };
}

export const clock = (unix: number) =>
  new Date(unix * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
