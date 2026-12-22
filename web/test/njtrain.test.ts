import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { locate, nextIndex, settle, timing, type Net, type Stop, type Train } from "../src/njtrain.ts";

const net: Net = JSON.parse(fs.readFileSync(new URL("../public/data/njrail-net.json", import.meta.url), "utf8"));
const MP = "83", MU = "84", ED = "38", NB = "103"; // Metropark, Metuchen, Edison, New Brunswick
const at = (id: string) => net.stations[id].slice(0, 2) as [number, number];
const mi = (a: number[], b: number[]) => Math.hypot((a[0] - b[0]) * 0.76, a[1] - b[1]) * 69.17;
const T = 1797970000; // 3:06:40 pm
const min = 60;
// Westbound, 4 min late, left Metuchen a minute ago, Edison three minutes away
const stops: Stop[] = [[MP, T - 10 * min, T - 6 * min, T - 6 * min], [MU, T - 5 * min, T - min, T - min], [ED, T - min, T + 3 * min, T + 3 * min], [NB, T + 4 * min, T + 8 * min, T + 8 * min]];
const train = (o: Partial<Train> = {}): Train => ({ id: "3849", line: "Northeast Corridor Line", dir: "Westbound", next: at(ED), gps: null, stops, ...o });

test("new ETA is the timetable time plus the delay, and matches the minutes late", () => {
  assert.deepEqual(timing([ED, T, T + 4 * min, T + 3 * min]), { sched: T, eta: T + 4 * min, late: 4 });
  for (let s = 0; s < 60; s += 7) for (let d = 0; d < 700; d += 13) {
    const x = timing([ED, T + s, T + s + d, 0]);
    assert.equal(x.late, Math.floor(x.eta / 60) - Math.floor(x.sched / 60));
  }
});
test("an early estimate counts as on time", () => assert.deepEqual(timing([ED, T, T - 60, T - 120]), { sched: T, eta: T, late: 0 }));

test("the reported station decides the next stop, and time decides without one", () => {
  assert.equal(nextIndex(train(), net, T), 2);
  assert.equal(nextIndex(train(), net, T + 20 * min), 2); // still short of Edison, whatever the clock says
  assert.equal(nextIndex(train({ next: null }), net, T), 2);
});

test("a train heading for Edison is not drawn at Edison", () => {
  const s = locate(train(), net, T)!;
  assert.equal(s.how, "estimated");
  assert.ok(mi(s.at, at(ED)) > 1, "over a mile short");
  assert.ok(mi(s.at, at(MU)) > 0.3, "has left Metuchen");
});
test("an overdue train waits just short of the stop", () => {
  const s = locate(train(), net, T + 15 * min)!;
  assert.ok(Math.abs(s.left! - 0.15) < 0.01);
});
test("a fresh report is drawn where it was reported, then moves on toward the stop", () => {
  const seg = net.segments[`${MU}>${ED}`], p = seg[Math.floor(seg.length / 2)];
  const t = train({ gps: [p[0], p[1], T] }), a = locate(t, net, T)!, b = locate(t, net, T + 60)!;
  assert.equal(a.how, "live");
  assert.ok(mi(a.at, p) < 0.01);
  assert.ok(b.left! < a.left!);
});
test("the dot stops running on when no new report comes", () => {
  const seg = net.segments[`${MU}>${ED}`], p = seg[1], late: Stop[] = stops.map((x) => (x[0] === ED ? [ED, x[1], T + 9 * min, T + 9 * min] : x));
  const t = train({ gps: [p[0], p[1], T], stops: late });
  assert.ok(locate(t, net, T + 75)!.left! < locate(t, net, T + 40)!.left!);
  assert.equal(locate(t, net, T + 200)!.left, locate(t, net, T + 75)!.left);
});
test("a report that lags behind the last stop still counts", () => {
  const seg = net.segments[`${MP}>${MU}`], p = seg[seg.length - 2];
  const s = locate(train({ gps: [p[0], p[1], T - 5] }), net, T)!;
  assert.equal(s.how, "live");
  assert.ok(mi(s.at, p) < 0.4);
});
test("a train standing at a station stays there until it is due to leave", () => {
  const wait: Stop[] = stops.map((s, i) => (i === 1 ? [MU, s[1], T + 2 * min, T - min] : s));
  const [x, y] = at(MU);
  assert.ok(mi(locate(train({ gps: [x, y, T - 90], stops: wait }), net, T + 60)!.at, [x, y]) < 0.05);
});
test("old reports are ignored", () => assert.equal(locate(train({ gps: [-74, 40.75, T - 3000] }), net, T)!.how, "estimated"));
test("a train that has not started waits at its first stop", () => {
  const s = locate(train({ next: at(MP) }), net, T)!;
  assert.equal(s.how, "station");
  assert.deepEqual(s.at, at(MP));
});
test("a train with no stop times and no report is not drawn", () => assert.equal(locate(train({ stops: [], next: null }), net, T), null));

test("the dot never slides back when a report is a little behind it", () => {
  const ran = locate(train(), net, T + 60)!, report = locate(train(), net, T + 45)!;
  assert.equal(settle(ran, report).left, ran.left);
  const far = { ...report, left: ran.left! + 0.8 }; // a real gap is corrected
  assert.equal(settle(ran, far).left, far.left);
});
