import assert from "node:assert/strict";
import test from "node:test";
import { isBettingOpen, zurichToday } from "./dates";
import { disciplineRankings, rankPastRaces, rankUsers, scorePick, type PickScoreRow } from "./scoring";

test("exact rank scores 3 and a top-5 skier in the wrong rank scores 1", () => {
  assert.equal(scorePick(1, 1), 3);
  assert.equal(scorePick(2, 5), 1);
  assert.equal(scorePick(3, 6), 0);
  assert.equal(scorePick(4, null), 0);
});

test("betting stays open until 09:30 on race day in Zurich", () => {
  assert.equal(isBettingOpen("2026-11-14", new Date("2026-11-13T12:00:00Z")), true);
  assert.equal(isBettingOpen("2026-11-14", new Date("2026-11-14T08:29:00Z")), true);
  assert.equal(isBettingOpen("2026-11-14", new Date("2026-11-14T08:30:00Z")), false);
  assert.equal(isBettingOpen("2026-11-14", new Date("2026-11-14T10:00:00Z")), false);
  assert.equal(zurichToday(new Date("2026-11-13T23:30:00Z")), "2026-11-14");
  assert.equal(zurichToday(new Date("2026-11-13T22:30:00Z")), "2026-11-13");
});

test("ranking uses points, then exact hits, and shares a tie", () => {
  const rows: PickScoreRow[] = [
    row(1, "ada", 1, 1, true),
    row(2, "bea", 1, 2, true),
    row(2, "bea", 2, 1, true),
    row(3, "cio", 1, null, false),
  ];
  const ranked = rankUsers(rows);
  assert.deepEqual(
    ranked.map((user) => [user.nickname, user.rank, user.points, user.exact]),
    [
      ["ada", 1, 3, 1],
      ["bea", 2, 2, 0],
      ["cio", 3, 0, 0],
    ],
  );
});

test("a past race ranks only the bets on that race", () => {
  const levi = row(1, "ada", 1, 1, true);
  const other = { ...row(1, "ada", 1, 1, true), raceId: 2, place: "Gurgl", raceDate: "2026-11-21" };
  const bea = { ...row(2, "bea", 1, 5, true), raceId: 1 };
  const boards = rankPastRaces([levi, other, bea], [
    { raceId: 1, place: "Levi", discipline: "SL", gender: "W", raceDate: "2026-11-14", hasResults: true },
    { raceId: 4, place: "Levi", discipline: "SL", gender: "M", raceDate: "2026-11-15", hasResults: false },
  ]);
  assert.deepEqual(
    boards.map((race) => [race.place, race.pending, race.rows.map((user) => [user.nickname, user.points])]),
    [
      ["Levi", false, [["ada", 3], ["bea", 1]]],
      ["Levi", true, []],
    ],
  );
});

test("a cancelled race has no ranking and no points", () => {
  const boards = rankPastRaces(
    [row(1, "ada", 1, 1, true)],
    [{ raceId: 1, place: "Levi", discipline: "SL", gender: "W", raceDate: "2026-11-14", hasResults: true, cancelled: true }],
  );
  assert.equal(boards[0].cancelled, true);
  assert.equal(boards[0].pending, false);
  assert.deepEqual(boards[0].rows, []);
});

test("discipline rankings keep slalom apart from speed, and women apart from men", () => {
  const slalom = row(1, "ada", 1, 1, true);
  const giant = { ...row(1, "ada", 1, 2, true), raceId: 2, discipline: "GS" };
  const downhill = { ...row(2, "bea", 1, 1, true), raceId: 3, discipline: "DH", gender: "M" as const };
  const mensSlalom = { ...row(2, "bea", 2, 2, true), raceId: 4, discipline: "SL", gender: "M" as const };
  const cancelled = { ...row(3, "cio", 1, 1, true), raceId: 5, discipline: "SL", cancelled: true, hasResults: false };
  const tables = disciplineRankings([slalom, giant, downhill, mensSlalom, cancelled]);
  assert.deepEqual(
    tables.SL.all.map((user) => [user.nickname, user.points]),
    [
      ["ada", 3],
      ["bea", 3],
    ],
  );
  assert.deepEqual(
    tables.SL.W.map((user) => [user.nickname, user.points]),
    [["ada", 3]],
  );
  assert.deepEqual(
    tables.technical.all.map((user) => [user.nickname, user.points]),
    [
      ["ada", 4],
      ["bea", 3],
    ],
  );
  assert.deepEqual(
    tables.speed.M.map((user) => [user.nickname, user.points]),
    [["bea", 3]],
  );
  assert.deepEqual(tables.speed.W, []);
  assert.deepEqual(tables.GS.M, []);
});

test("a group member with no bet is still ranked", () => {
  const ranked = rankUsers(
    [row(1, "ada", 1, 1, true)],
    [
      { userId: 1, nickname: "ada" },
      { userId: 4, nickname: "dora" },
    ],
  );
  assert.deepEqual(
    ranked.map((user) => [user.nickname, user.rank, user.points]),
    [
      ["ada", 1, 3],
      ["dora", 2, 0],
    ],
  );
});

function row(
  userId: number,
  nickname: string,
  predicted: number,
  actual: number | null,
  hasResults: boolean,
): PickScoreRow {
  return {
    userId,
    nickname,
    raceId: 1,
    place: "Levi",
    discipline: "SL",
    gender: "W",
    raceDate: "2026-11-14",
    predicted,
    actual,
    hasResults,
  };
}
