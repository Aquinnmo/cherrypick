import { expect, test } from "vitest";
import type { Game } from "../src/schedule";
import { pickStatus, score, standings } from "../src/scoring";
import { at, final, game } from "./fixtures";

const FRIDAY = "2026-10-02T23:00:00Z";
const SUNDAY = "2026-10-04T23:00:00Z";
const week = (...games: Game[]) => ({ number: 1, friday: "2026-10-02", games });

test("one point per correct pick, and a bonus for a perfect week", () => {
  const played = week(game("1", FRIDAY, final(3, 2)), game("2", SUNDAY, final(1, 4)));
  expect(score([played], { 1: "TOR", 2: "MTL" })).toEqual({
    points: 5, correct: 2, incorrect: 0, perfectWeeks: 1,
  });
  expect(score([played], { 1: "TOR", 2: "TOR" })).toEqual({
    points: 1, correct: 1, incorrect: 1, perfectWeeks: 0,
  });
});

test("a missed pick scores nothing, is not incorrect, and spoils a perfect week", () => {
  const played = week(game("1", FRIDAY, final(3, 2)), game("2", SUNDAY, final(1, 4)));
  expect(score([played], { 1: "TOR" })).toEqual({
    points: 1, correct: 1, incorrect: 0, perfectWeeks: 0,
  });
});

test("no perfect week until every game is final", () => {
  const underway = week(
    game("1", FRIDAY, final(3, 2)),
    game("2", SUNDAY, { state: "live", awayScore: 0, homeScore: 5 }),
  );
  expect(score([underway], { 1: "TOR", 2: "MTL" }).points).toBe(1);
});

test("postponed games are ignored", () => {
  const picks = { 1: "TOR", 2: "MTL" };
  const postponed = game("2", SUNDAY, { state: "postponed" });
  expect(score([week(game("1", FRIDAY, final(3, 2)), postponed)], picks).points).toBe(4);
  expect(score([week(postponed)], picks).points).toBe(0);
});

test("ties go to more correct picks, then fewer incorrect ones, then share a rank", () => {
  // Week 1 has one game, so one correct pick there is worth 4 with the bonus.
  const weeks = [
    week(game("1", FRIDAY, final(3, 2))),
    week(...["2", "3", "4", "5", "6"].map((id) => game(id, SUNDAY, final(3, 2)))),
  ];
  const four = { 2: "TOR", 3: "TOR", 4: "TOR", 5: "TOR" };
  const table = standings(weeks, [
    { uid: "a", name: "Bonus", picks: { 1: "TOR" } },
    { uid: "b", name: "Zed", picks: four },
    { uid: "c", name: "Amy", picks: four },
    { uid: "d", name: "Wrong", picks: { ...four, 6: "MTL" } },
  ]);
  expect(table.map(({ name, points, rank, tied }) => [name, points, rank, tied])).toEqual([
    ["Amy", 4, 1, true],
    ["Zed", 4, 1, true],
    ["Wrong", 4, 3, false],
    ["Bonus", 4, 4, false],
  ]);
});

test("statuses match the README", () => {
  const games = week(game("1", FRIDAY), game("2", SUNDAY));
  const before = at(FRIDAY) - 1;
  const during = at(FRIDAY);
  const after = at(SUNDAY);
  expect(pickStatus(games, {}, before)).toBe("makePicksNow");
  expect(pickStatus(games, { 1: "TOR" }, before)).toBe("makePicksNow");
  expect(pickStatus(games, { 1: "TOR", 2: "TOR" }, before)).toBe("allPicksMade");
  expect(pickStatus(games, {}, during)).toBe("gamesStarted");
  expect(pickStatus(games, { 2: "TOR" }, during)).toBe("pickedLate");
  expect(pickStatus(games, { 1: "TOR" }, after)).toBe("missedPicks");
  expect(pickStatus(games, { 1: "TOR", 2: "TOR" }, after)).toBe("allPicksMade");
  expect(pickStatus(undefined, {}, before)).toBe("noGames");
});
