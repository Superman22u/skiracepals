import assert from "node:assert/strict";
import test from "node:test";
import { defaultRaceWhen, nextRaceWhen, recentRaceDates } from "./race-filter";

const dates = ["2026-10-24", "2026-10-25", "2026-11-14", "2026-11-15", "2026-11-21", "2026-11-22"];

test("between race days, recent is the last weekend", () => {
  assert.deepEqual([...recentRaceDates(dates, "2026-11-17")].sort(), ["2026-11-14", "2026-11-15"]);
});

test("on the second race day, recent includes the day before", () => {
  assert.deepEqual([...recentRaceDates(dates, "2026-11-15")].sort(), ["2026-11-14", "2026-11-15"]);
});

test("the list starts on recent when nothing is raced today", () => {
  assert.equal(defaultRaceWhen(false), "recent");
  assert.equal(nextRaceWhen("recent", false), "past");
  assert.equal(nextRaceWhen("past", false), "full");
  assert.equal(nextRaceWhen("full", false), "recent");
});

test("a race day starts on current and can still reach past", () => {
  assert.equal(defaultRaceWhen(true), "current");
  assert.equal(nextRaceWhen("current", true), "recent");
  assert.equal(nextRaceWhen("recent", true), "past");
  assert.equal(nextRaceWhen("past", true), "full");
  assert.equal(nextRaceWhen("full", true), "current");
});
