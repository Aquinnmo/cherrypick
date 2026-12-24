import { expect, test } from "vitest";
import { currentWeek, isLocked, weekendFridays, weeksOf } from "../src/schedule";
import { at, game, season } from "./fixtures";

test("a season that starts midweek begins with its first Friday", () => {
  const fridays = weekendFridays("2026-09-29", "2027-04-10");
  expect(fridays[0]).toBe("2026-10-02");
  expect(fridays.at(-1)).toBe("2027-04-09");
  expect(fridays).toHaveLength(28);
});

test("a season that starts or ends on a weekend includes that weekend", () => {
  expect(weekendFridays("2026-10-03", "2026-10-09")).toEqual(["2026-10-02", "2026-10-09"]);
  expect(weekendFridays("2026-10-04", "2026-10-08")).toEqual(["2026-10-02"]);
});

test("weekends without games take no number, weekends still loading do", () => {
  const weeks = weeksOf(
    season([
      { friday: "2026-10-02", syncedAt: 1, games: [game("1", "2026-10-02T23:00:00Z")] },
      { friday: "2026-10-09", syncedAt: 1, games: [] },
      { friday: "2026-10-16", syncedAt: 0, games: [] },
      { friday: "2026-10-23", syncedAt: 1, games: [game("2", "2026-10-23T23:00:00Z")] },
    ]),
  );
  expect(weeks.map((week) => week.number)).toEqual([1, 3]);
});

test("the current week holds through Monday, then moves on, then stays on the last", () => {
  const weeks = ["2026-10-02", "2026-10-09"].map((friday, index) => ({
    number: index + 1,
    friday,
    games: [],
  }));
  const current = (iso: string) => currentWeek(weeks, at(iso))?.number;
  expect(current("2026-09-01T00:00:00Z")).toBe(1);
  expect(current("2026-10-06T07:59:00Z")).toBe(1);
  expect(current("2026-10-06T08:00:00Z")).toBe(2);
  expect(current("2027-05-01T00:00:00Z")).toBe(2);
});

test("a game locks at its start time, or earlier if the NHL says it is live", () => {
  const start = "2026-10-02T23:00:00Z";
  expect(isLocked(game("1", start), at(start) - 1)).toBe(false);
  expect(isLocked(game("1", start), at(start))).toBe(true);
  expect(isLocked(game("1", start, { state: "live" }), at(start) - 1)).toBe(true);
});
