import { test } from "node:test";
import assert from "node:assert/strict";
import { boardStop, joinFeeds } from "../src/njttrains.ts";

const vehicle = (ID: string) => ({ ID, TRAIN_LINE: "Northeast Corridor Line", DIRECTION: "Westbound", LATITUDE: "40.519148", LONGITUDE: "-74.410972" });
const stop = (stopId: string, sched: number, delay: number, scheduleRelationship = 0) => ({ stopId, scheduleRelationship, arrival: { time: sched + delay - 60, delay }, departure: { time: sched + delay, delay, scheduledTime: sched } });
// Cut down from the live feeds: train numbers are zero-padded there
const updates = { entity: [
  { id: "3849", tripUpdate: { trip: { scheduleRelationship: 0 }, stopTimeUpdate: [stop("84", 1000, 240), stop("99", 1100, 240, 1), stop("38", 1300, 240)] } },
  { id: "0064", tripUpdate: { trip: {}, stopTimeUpdate: [stop("127", 500, 0)] } },
  { id: "3851", tripUpdate: { trip: { scheduleRelationship: 3 }, stopTimeUpdate: [stop("38", 2000, 0)] } },
] } as any;
const positions = { entity: [{ id: "3849", vehicle: { position: { latitude: 40.5366, longitude: -74.3724 }, timestamp: 990 } }, { id: "0064", vehicle: { position: { latitude: 0, longitude: 0 }, timestamp: 990 } }] } as any;

test("joins position, next station and stop times by train number", () => {
  const f = joinFeeds([vehicle("3849"), vehicle("64"), vehicle("3851")], updates, positions, 1000);
  assert.deepEqual(f.trains.map((t) => t.id), ["3849", "64"]); // the cancelled train is dropped
  assert.deepEqual(f.cancelled, ["3851"]);
  const [t, u] = f.trains;
  assert.deepEqual(t.gps, [-74.3724, 40.5366, 990]);
  assert.deepEqual(t.next, [-74.410972, 40.519148]);
  assert.deepEqual(t.stops, [["84", 1000, 1240, 1180], ["38", 1300, 1540, 1480]]); // the skipped stop is left out
  assert.equal(u.gps, null); // 0,0 is not a position
  assert.equal(u.stops.length, 1);
});
test("still works when the position feed is missing", () => {
  const [t] = joinFeeds([vehicle("3849")], updates, null, 1000).trains;
  assert.equal(t.gps, null);
  assert.equal(t.stops.length, 2);
});

test("reads the Edison time from a station board, in the right time zone", () => {
  const s = { TIME: "22-Dec-2026 04:42:15 PM", DEP_TIME: "22-Dec-2026 04:43:30 PM", TIME_UTC_FORMAT: "22-Dec-2026 09:42:15 PM" };
  const sched = Date.parse("2026-12-22T16:43:30-05:00") / 1000;
  assert.deepEqual(boardStop("38", s, 240), ["38", sched, sched + 240, sched - 75]);
  assert.equal(boardStop("38", s, -60)![2], sched);
  assert.equal(boardStop("38", undefined, 0), null);
  assert.equal(boardStop("38", { TIME: "12:00" }, 0), null);
  const noon = { TIME: "22-Dec-2026 12:05:00 AM", DEP_TIME: "22-Dec-2026 12:06:00 AM", TIME_UTC_FORMAT: "22-Dec-2026 05:05:00 AM" };
  assert.equal(boardStop("38", noon, 0)![1], Date.parse("2026-12-22T00:06:00-05:00") / 1000);
});
