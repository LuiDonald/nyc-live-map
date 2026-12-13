import { useEffect, useState, type ReactNode } from "react";
import type { Conditions } from "./layers/city";
import { ago } from "./layers/polled";

// "Delays right now": anything slowing a trip down, across every system, worst first.
// Transit service alerts (MTA, NJ Transit, PATH), trains running late, road incidents,
// airport delays and weather warnings.

type Mode = "subway" | "bus" | "rail" | "roads" | "other";
type Chip = { t: string; bg: string; fg?: string; round?: boolean };
type Item = {
  key: string;
  mode: Mode;
  sev: number; // 3 bad, 2 delays, 1 minor
  planned?: boolean;
  label?: string; // system name shown before the chips
  chips?: Chip[];
  type?: string;
  title: string;
  detail?: string;
  since?: number; // unix seconds
  at?: [number, number];
  link?: string;
};

const REFRESH_MS = 60000;
const LATE_S = 300; // a train counts as late from 5 minutes
const getJson = async (url: string) => {
  try {
    const r = await fetch(url);
    return r.ok ? r.json() : null;
  } catch {
    return null;
  }
};

// MTA subway bullet colours
const SUBWAY: Record<string, [string, string?]> = {};
for (const [routes, bg, fg] of [
  ["A C E", "#0039a6"], ["B D F M", "#ff6319"], ["G", "#6cbe45"], ["J Z", "#996633"], ["L", "#a7a9ac"],
  ["N Q R W", "#fccc0a", "#111"], ["1 2 3", "#ee352e"], ["4 5 6 6X", "#00933c"], ["7 7X", "#b933ad"],
  ["S GS FS H", "#808183"], ["SI SIR", "#1d2f6f"],
] as [string, string, string?][])
  for (const r of routes.split(" ")) SUBWAY[r] = [bg, fg];
const subwayChip = (r: string): Chip => ({ t: r === "GS" || r === "FS" || r === "H" ? "S" : r.replace(/X$/, ""), bg: SUBWAY[r]?.[0] ?? "#808183", fg: SUBWAY[r]?.[1], round: true });

type RailRoutes = Record<string, { name: string; color: string }>;
let railRoutes: Promise<RailRoutes> | null = null;
const loadRailRoutes = () => (railRoutes ??= getJson("/data/rail-net.json").then((d) => d?.routes ?? {}));

const SYS: Record<string, { mode: Mode; label: string }> = {
  subway: { mode: "subway", label: "" },
  bus: { mode: "bus", label: "" },
  lirr: { mode: "rail", label: "LIRR" },
  mnr: { mode: "rail", label: "Metro-North" },
  "njt-rail": { mode: "rail", label: "NJ Transit rail" },
  "njt-lr": { mode: "rail", label: "NJ Transit light rail" },
  path: { mode: "rail", label: "PATH" },
  "njt-bus": { mode: "bus", label: "NJ Transit bus" },
};

async function collect(): Promise<{ items: Item[]; conditions: Conditions; failed: string[]; updated?: string }> {
  const [alerts, rail, routes, weather, airports, speeds, incidents, nj] = await Promise.all([
    getJson("/api/alerts"),
    getJson("/api/rail"),
    loadRailRoutes(),
    getJson("/api/city/weather"),
    getJson("/api/sky/airports"),
    getJson("/api/roads/speeds"),
    getJson("/api/roads/incidents"),
    getJson("/api/roads/nj"),
  ]);
  const items: Item[] = [];
  const failed: string[] = alerts ? [...alerts.failed] : ["transit alerts"];

  // ---- Transit service alerts
  for (const a of alerts?.alerts ?? []) {
    const s = SYS[a.sys];
    if (!s) continue;
    const chips: Chip[] =
      a.sys === "subway" ? a.routes.map(subwayChip)
      : a.sys === "lirr" || a.sys === "mnr" ? a.routes.map((r: string) => ({ t: routes[r]?.name.replace(/ (Branch|Line)$/, "") ?? r, bg: routes[r]?.color ?? "#555" }))
      : a.sys === "bus" ? a.routes.map((r: string) => ({ t: r, bg: "#2f6db5" }))
      : a.sys === "njt-bus" ? a.routes.map((r: string) => ({ t: r, bg: "#f0883e", fg: "#111" }))
      : [];
    items.push({ key: a.id, mode: s.mode, sev: a.sev, planned: a.planned, label: s.label, chips, type: a.type, title: a.title, detail: a.detail, since: a.since, link: a.link });
  }

  // ---- Trains running late right now (LIRR reports lateness per train)
  const late = (rail?.trains ?? []).filter((t: any) => (t.delay ?? 0) >= LATE_S).sort((a: any, b: any) => b.delay - a.delay);
  for (const [sys, label] of [["L", "LIRR"], ["M", "Metro-North"]] as const) {
    const ts = late.filter((t: any) => t.sys === sys);
    if (!ts.length) continue;
    const total = (rail.trains as any[]).filter((t) => t.sys === sys).length;
    const branches = [...new Set(ts.map((t: any) => t.r))] as string[];
    items.push({
      key: `late:${sys}`,
      mode: "rail",
      sev: ts[0].delay >= 900 ? 2 : 1,
      label,
      chips: branches.slice(0, 4).map((r) => ({ t: routes[r]?.name.replace(/ (Branch|Line)$/, "") ?? r, bg: routes[r]?.color ?? "#555" })),
      type: "Running late",
      title: `${ts.length} of ${total} trains running 5+ min late`,
      detail: ts.slice(0, 6).map((t: any) => `Train ${t.id} (${routes[t.r]?.name ?? t.r}): ${Math.round(t.delay / 60)} min late`).join("\n"),
    });
  }

  // ---- Weather warnings
  for (const f of weather?.features ?? []) {
    const p = f.properties;
    items.push({ key: `wx:${p.event}:${p.area}`, mode: "other", sev: Math.min(3, p.severity + 1), type: "Weather", title: p.event, detail: p.area.split(";").slice(0, 4).join(", ") });
  }
  // ---- Airports
  for (const f of airports?.features ?? []) {
    const p = f.properties;
    if (p.severity < 2) continue;
    const issue = JSON.parse(p.issues || "[]")[0];
    items.push({ key: `apt:${p.code}`, mode: "other", sev: Math.min(3, p.severity + 1), type: "Airport", title: `${p.code} ${p.severity >= 3 ? "ground stop / closure" : "delays"}`, detail: issue?.text, at: f.geometry.coordinates });
  }
  // ---- Roads: NYC
  const slow = (speeds?.features ?? []).filter((f: any) => f.properties.mph > 0 && f.properties.mph < 15);
  if (slow.length) {
    const worst = [...slow].sort((a: any, b: any) => a.properties.mph - b.properties.mph);
    const stale = Date.now() - new Date(speeds.asOf).getTime() > 3600000;
    items.push({
      key: "slow",
      mode: "roads",
      sev: stale ? 0 : 2, // an hours-old reading is background, not an alert
      type: "Slow traffic",
      title: `${slow.length} slow NYC road${slow.length > 1 ? "s" : ""} (under 15 mph)`,
      detail: worst.slice(0, 4).map((f: any) => `${f.properties.name}: ${f.properties.mph} mph`).join("\n") + (stale ? `\nNYC DOT reading from ${ago(speeds.asOf)}` : ""),
      at: worst[0].geometry.coordinates[0],
    });
  }
  for (const f of incidents?.features ?? []) {
    const p = f.properties;
    if (!(p.full === true || p.kind === "incident")) continue;
    items.push({ key: `nyc:${p.id ?? p.desc}`, mode: "roads", sev: p.full ? 3 : 2, label: "NYC", type: p.full ? "Closed" : "Incident", title: `${p.road || "Incident"}${p.full ? " closed" : ""}`, detail: p.desc, at: f.geometry.coordinates });
  }
  // ---- Roads: New Jersey crashes, congestion and closures (roadworks and stadium events stay on the map only)
  const seen = new Set<string>();
  for (const f of nj?.features ?? []) {
    const p = f.properties;
    if (p.kind !== "incident" && p.kind !== "congestion") continue;
    const k = `${p.road}|${p.type}`;
    if (seen.has(k)) continue;
    seen.add(k);
    items.push({ key: `nj:${k}`, mode: "roads", sev: p.closed ? 3 : 2, label: "NJ", type: p.type, title: p.road, detail: p.desc, at: f.geometry.coordinates });
  }

  items.sort((a, b) => b.sev - a.sev || (b.since ?? 0) - (a.since ?? 0));
  return { items, conditions: weather?.conditions ?? [], failed, updated: alerts?.updated };
}

// "[N][Q] trains are delayed" -> bullets in place of the bracketed route names
function richText(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  s.replace(/\[[^\]]*icon\]/gi, "").split(/(\[[A-Z0-9]{1,3}\])/).forEach((part, i) => {
    const m = part.match(/^\[([A-Z0-9]{1,3})\]$/);
    if (m && SUBWAY[m[1]]) {
      const c = subwayChip(m[1]);
      out.push(<i key={i} className="bullet round" style={{ background: c.bg, color: c.fg }}>{c.t}</i>);
    } else if (part) out.push(part);
  });
  return out;
}

const TABS: [Mode | "all", string][] = [["all", "All"], ["subway", "Subway"], ["bus", "Bus"], ["rail", "Rail"], ["roads", "Roads"], ["other", "Air & weather"]];
const SEV_CLASS = ["quiet", "info", "warn", "bad"];
const sinceText = (s?: number) => {
  if (!s) return "";
  const m = Math.round((Date.now() / 1000 - s) / 60);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 24 * 60 ? `${Math.round(m / 60)} h ago` : "";
};

function Row({ it, onPick }: { it: Item; onPick: (at: [number, number]) => void }) {
  const [open, setOpen] = useState(false);
  const canOpen = !!(it.detail || it.link || it.title.length > 140);
  return (
    <li
      className={SEV_CLASS[it.sev] ?? "info"}
      onClick={() => {
        if (it.at) onPick(it.at);
        if (canOpen) setOpen((o) => !o);
      }}
      style={{ cursor: it.at || canOpen ? "pointer" : "default" }}
    >
      <div className="d-head">
        {it.label && <span className="d-sys">{it.label}</span>}
        {it.chips?.slice(0, 8).map((c, i) => (
          <i key={i} className={`bullet${c.round ? " round" : ""}`} style={{ background: c.bg, color: c.fg }}>{c.t}</i>
        ))}
        {(it.chips?.length ?? 0) > 8 && <span className="d-more">+{it.chips!.length - 8}</span>}
        {it.type && <span className="d-type">{it.type}</span>}
        {it.since && <span className="d-when">{sinceText(it.since)}</span>}
      </div>
      <b className={open ? "" : "clamp"}>{richText(it.title)}</b>
      {open && it.detail && <span className="d-detail">{richText(it.detail)}</span>}
      {open && it.link && (
        <a href={it.link} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
          Details on njtransit.com
        </a>
      )}
    </li>
  );
}

export function Delays({ onPick }: { onPick: (at: [number, number]) => void }) {
  const [state, setState] = useState<Awaited<ReturnType<typeof collect>> | null>(null);
  const [tab, setTab] = useState<Mode | "all">(() => (localStorage.getItem("delaysTab") as Mode) || "all");
  const [all, setAll] = useState(false);
  useEffect(() => localStorage.setItem("delaysTab", tab), [tab]);
  useEffect(() => {
    let alive = true;
    const run = () => collect().then((s) => alive && setState(s));
    run();
    const t = window.setInterval(run, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const items = (state?.items ?? []).filter((it) => tab === "all" || it.mode === tab);
  const now = items.filter((it) => !it.planned && it.sev > 0);
  const background = items.filter((it) => !it.planned && it.sev === 0);
  const planned = items.filter((it) => it.planned);
  const count = (m: Mode | "all") => (state?.items ?? []).filter((it) => !it.planned && it.sev > 0 && (m === "all" || it.mode === m)).length;
  const shown = all ? now : now.slice(0, 6);
  const cond = (state?.conditions ?? []).filter((c) => c.ok && c.tempF != null);

  return (
    <section className="attention delays">
      <h2>Delays right now</h2>
      {cond.length > 0 && (
        <div className="conditions">
          {cond.map((c) => (
            <span key={c.id} title={c.label}>
              <b>{c.tempF}°</b> {c.label.split(" ")[0]}
              {c.text ? ` · ${c.text}` : ""}
            </span>
          ))}
        </div>
      )}
      <div className="d-tabs">
        {TABS.map(([m, label]) => (
          <button key={m} className={tab === m ? "on" : ""} onClick={() => { setTab(m); setAll(false); }}>
            {label}
            {state && count(m) > 0 && <span>{count(m)}</span>}
          </button>
        ))}
      </div>
      {state === null ? (
        <p className="muted small">Checking every agency…</p>
      ) : (
        <>
          {now.length === 0 ? (
            <p className="all-clear">No delays reported{tab === "all" ? "" : ` for ${TABS.find(([m]) => m === tab)![1].toLowerCase()}`}.</p>
          ) : (
            <ul>
              {shown.map((it) => <Row key={it.key} it={it} onPick={onPick} />)}
            </ul>
          )}
          {now.length > shown.length && (
            <button className="d-all" onClick={() => setAll(true)}>Show all {now.length}</button>
          )}
          {background.length > 0 && (
            <ul className="d-quiet">
              {background.map((it) => <Row key={it.key} it={it} onPick={onPick} />)}
            </ul>
          )}
          {planned.length > 0 && (
            <details className="d-planned">
              <summary>Planned work in effect now ({planned.length})</summary>
              <ul>
                {planned.map((it) => <Row key={it.key} it={it} onPick={onPick} />)}
              </ul>
            </details>
          )}
          {state.failed.length > 0 && <p className="muted small">Not answering: {state.failed.join(", ")}</p>}
        </>
      )}
    </section>
  );
}
