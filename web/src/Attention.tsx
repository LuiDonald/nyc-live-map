import { useEffect, useState } from "react";
import type { Conditions } from "./layers/city";
import { ago } from "./layers/polled";

// "Right now": the few things worth reading first, most urgent on top.
export type Item = { sev: number; title: string; detail: string; at?: [number, number] };

const REFRESH_MS = 120000;
const getJson = async (url: string) => {
  try {
    const r = await fetch(url);
    return r.ok ? r.json() : null;
  } catch {
    return null;
  }
};

async function collect(): Promise<{ items: Item[]; conditions: Conditions }> {
  const [weather, airports, speeds, incidents] = await Promise.all([
    getJson("/api/city/weather"),
    getJson("/api/sky/airports"),
    getJson("/api/roads/speeds"),
    getJson("/api/roads/incidents"),
  ]);
  const items: Item[] = [];
  for (const f of weather?.features ?? []) {
    const p = f.properties;
    items.push({ sev: p.severity + 1, title: p.event, detail: p.area.split(";").slice(0, 3).join(", ") });
  }
  for (const f of airports?.features ?? []) {
    const p = f.properties;
    if (p.severity < 2) continue;
    const issue = JSON.parse(p.issues || "[]")[0];
    items.push({ sev: p.severity + 1, title: `${p.code} ${p.severity >= 3 ? "ground stop / closure" : "delays"}`, detail: issue?.text ?? "", at: f.geometry.coordinates });
  }
  const slow = (speeds?.features ?? []).filter((f: any) => f.properties.mph > 0 && f.properties.mph < 15);
  if (slow.length) {
    const worst = [...slow].sort((a: any, b: any) => a.properties.mph - b.properties.mph);
    const stale = Date.now() - new Date(speeds.asOf).getTime() > 3600000;
    items.push({
      sev: stale ? 1 : 2, // an hours-old reading is background, not an alert
      title: `${slow.length} slow road${slow.length > 1 ? "s" : ""} (under 15 mph)`,
      detail:
        worst.slice(0, 2).map((f: any) => `${f.properties.name} ${f.properties.mph} mph`).join("; ") +
        // NYC DOT's feed can lag; say so rather than imply it is live
        (stale ? ` (reading ${ago(speeds.asOf)})` : ""),
      at: worst[0].geometry.coordinates[0],
    });
  }
  const full = (incidents?.features ?? []).filter((f: any) => f.properties.full === true || f.properties.kind === "incident");
  for (const f of full.slice(0, 3)) {
    items.push({ sev: f.properties.full ? 3 : 2, title: `${f.properties.road || "Incident"}${f.properties.full ? " closed" : ""}`, detail: f.properties.desc.slice(0, 120), at: f.geometry.coordinates });
  }
  items.sort((a, b) => b.sev - a.sev);
  return { items, conditions: weather?.conditions ?? [] };
}

const SEV_CLASS = ["", "info", "warn", "bad", "bad", "bad"];

export function Attention({ onPick }: { onPick: (at: [number, number]) => void }) {
  const [state, setState] = useState<{ items: Item[]; conditions: Conditions } | null>(null);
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

  const cond = (state?.conditions ?? []).filter((c) => c.ok && c.tempF != null);
  return (
    <section className="attention">
      <h2>Right now</h2>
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
      {state === null ? (
        <p className="muted small">Checking feeds…</p>
      ) : state.items.length === 0 ? (
        <p className="all-clear">All clear: no weather alerts, airport delays or slow roads.</p>
      ) : (
        <ul>
          {state.items.slice(0, 5).map((it, i) => (
            <li key={i} className={SEV_CLASS[it.sev] ?? "info"} onClick={() => it.at && onPick(it.at)} style={{ cursor: it.at ? "pointer" : "default" }}>
              <b>{it.title}</b>
              {it.detail && <span>{it.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
