import { useEffect, useState } from "react";
import type { Conditions } from "./layers/city";
import { clock as clockAt, timing, type Stop } from "./njtrain";

// Edison <-> New York Penn at a glance: NJ Transit both ways, the subway
// waiting at Penn, and the weather at each end.
type Dep = { train: string; line: string; dest: string; time: string; track: string; status: string; lateMin: number; leaves: Stop | null; arrives: Stop | null; cancelled: boolean };
type Net = { stops: Record<string, [number, number, string, string]>; routes: Record<string, { color: string; text: string }> };
type Train = { r: string; up: [string, number][] };

const PENN_STATIONS = new Set(["128", "A28"]); // 34 St-Penn Station: 1/2/3 and A/C/E
const TRAINS_MS = 20000; // same pace as the NJ Transit trains on the map
const REFRESH_MS = 30000; // subway and weather: the subway feed is large
const KEEP_MS = 15 * 60000; // how long the last good train list stays up while refreshes fail

async function getJson(url: string) {
  try {
    const r = await fetch(url);
    return { ok: r.ok, json: await r.json() };
  } catch {
    return { ok: false, json: null };
  }
}

function clock(s: string) {
  // NJT gives local times like "12-Dec-2026 07:42:00 AM"; shown as "7:42 AM"
  const m = s.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i);
  return m ? `${Number(m[1])}:${m[2]}${m[3] ? ` ${m[3].toUpperCase()}` : ""}` : s;
}

// Run now, then on a timer. Phones pause timers in the background, so also catch up as soon as
// the page is back on screen. Returns the clean-up for useEffect.
function every(ms: number, run: () => void) {
  run();
  const t = window.setInterval(run, ms);
  const wake = () => { if (!document.hidden) run(); };
  document.addEventListener("visibilitychange", wake);
  return () => {
    clearInterval(t);
    document.removeEventListener("visibilitychange", wake);
  };
}

export function Commute() {
  const [njt, setNjt] = useState<{ state: "loading" | "nokey" | "pending" | "error" | "ok"; toNY: Dep[]; toEdison: Dep[]; at: number; failed: boolean }>({ state: "loading", toNY: [], toEdison: [], at: 0, failed: false });
  const [subway, setSubway] = useState<{ r: string; dir: string; min: number }[]>([]);
  const [weather, setWeather] = useState<Conditions>([]);
  const [net, setNet] = useState<Net | null>(null);

  useEffect(() => {
    fetch("/data/subway-net.json").then((r) => r.json()).then(setNet).catch(() => {});
  }, []);

  useEffect(() => {
    let alive = true;
    const stop = every(TRAINS_MS, async () => {
      const n = await getJson("/api/njt/commute");
      if (!alive) return;
      if (n.ok) setNjt({ state: "ok", toNY: n.json.toNY, toEdison: n.json.toEdison, at: Date.now(), failed: false });
      else {
        const state = n.json?.error === "no_key" ? "nokey" : n.json?.error === "not_approved" ? "pending" : "error";
        // One failed refresh must not wipe the list: keep the last good one, marked with its age
        setNjt((last) =>
          state === "error" && last.state === "ok" && Date.now() - last.at < KEEP_MS ? { ...last, failed: true } : { state, toNY: [], toEdison: [], at: 0, failed: false });
      }
    });
    return () => { alive = false; stop(); };
  }, []);

  useEffect(() => {
    if (!net) return;
    let alive = true;
    const stop = every(REFRESH_MS, async () => {
      const [s, w] = await Promise.all([getJson("/api/subway"), getJson("/api/city/weather")]);
      if (!alive) return;
      if (s.ok) {
        const now = Date.now() / 1000;
        const rows: { r: string; dir: string; min: number }[] = [];
        for (const t of s.json.trains as Train[]) {
          const hit = t.up.find(([stop, at]) => at > now && PENN_STATIONS.has(net.stops[stop]?.[3]));
          if (hit) rows.push({ r: t.r, dir: hit[0].endsWith("N") ? "Uptown" : "Downtown", min: Math.round((hit[1] - now) / 60) });
        }
        setSubway(rows.sort((a, b) => a.min - b.min));
      }
      if (w.ok) setWeather(w.json.conditions);
    });
    return () => { alive = false; stop(); };
  }, [net]);

  const temp = (id: string) => weather.find((c) => c.id === id && c.ok);
  const badge = (r: string) => {
    const c = net?.routes[r] ?? { color: "#808183", text: "#fff" };
    return <span className="route-badge" style={{ background: c.color, color: c.text }}>{r.replace(/X$/, "")}</span>;
  };
  // One train, the same both ways: when it leaves and whether it is late there, then its track and
  // when it arrives at the other end. Track and arrival get their own line: the desktop panel is
  // too narrow for them beside the train number, and an always-present line can't blink in and out.
  const depRow = (d: Dep, to: string) => {
    const at = d.arrives && timing(d.arrives);
    const late = d.leaves ? timing(d.leaves).late : Math.max(0, d.lateMin);
    return (
      <div key={d.train + d.time}>
        <div className="arr">
          <span className="njt-badge">{d.line || "NJT"}</span>
          <span className="dest">
            {clock(d.time)} · #{d.train}
          </span>
          <span className="min" style={late > 0 || d.cancelled ? { color: "#f85149" } : undefined}>
            {d.cancelled ? "Cancelled" : late > 0 ? `${late} min late` : d.status || "On time"}
          </span>
        </div>
        {!d.cancelled && (
          <div className="njt-eta">
            {d.track && <><b>Track {d.track}</b> · </>}
            Arrives {to} <b>{at ? clockAt(at.eta) : "time not posted"}</b>
            {at && at.late > 0 && <> <span className="was">(was {clockAt(at.sched).replace(/ [AP]M$/, "")})</span></>}
          </div>
        )}
      </div>
    );
  };
  const depList = (list: Dep[], empty: string, to: string) =>
    list.length ? list.map((d) => depRow(d, to)) : <p className="muted small">{empty}</p>;

  const ed = temp("KSMQ"), nyc = temp("KNYC");
  const up = subway.filter((x) => x.dir === "Uptown").slice(0, 4);
  const down = subway.filter((x) => x.dir === "Downtown").slice(0, 4);

  return (
    <section className="commute">
      <h2>Edison ⇄ Penn Station</h2>
      <div className="conditions">
        {ed && <span><b>{ed.tempF}°</b> Edison{ed.text ? ` · ${ed.text}` : ""}</span>}
        {nyc && <span><b>{nyc.tempF}°</b> Manhattan{nyc.text ? ` · ${nyc.text}` : ""}</span>}
      </div>
      {njt.state === "nokey" ? (
        <p className="key-note">NJ Transit times appear once your NJ Transit developer login is in <code>worker/.dev.vars</code>.</p>
      ) : njt.state === "pending" ? (
        <p className="key-note">NJ Transit login saved. Times appear once NJ Transit approves your RailData request (check its status at developer.njtransit.com).</p>
      ) : njt.state === "error" ? (
        <p className="muted small">NJ Transit feed unavailable right now.</p>
      ) : (
        <>
          {njt.failed && <p className="key-note">Couldn't refresh · times from {Math.max(1, Math.round((Date.now() - njt.at) / 60000))} min ago</p>}
          <h4>Edison → New York</h4>
          {depList(njt.toNY, njt.state === "loading" ? "Loading…" : "No trains listed.", "New York")}
          <h4>New York → Edison</h4>
          {depList(njt.toEdison, njt.state === "loading" ? "Loading…" : "No trains listed.", "Edison")}
        </>
      )}
      <h4>Subway at 34 St–Penn</h4>
      {up.length + down.length === 0 ? (
        <p className="muted small">No subway arrivals reported.</p>
      ) : (
        <div className="penn-grid">
          {[["Uptown", up], ["Downtown", down]].map(([label, rows]) => (
            <div key={label as string}>
              <div className="muted tiny">{label as string}</div>
              {(rows as typeof up).map((x, i) => (
                <div className="arr" key={i}>{badge(x.r)}<span className="min">{x.min <= 0 ? "now" : `${x.min} min`}</span></div>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
