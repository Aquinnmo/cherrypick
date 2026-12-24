import { beforeEach, expect, test } from "vitest";
import type { Firestore } from "../src/firestore";
import { addDays, findGame } from "../src/schedule";
import { readSeason, sync, type NhlGame, type NhlSchedule } from "../src/sync";
import { testDb } from "./emulator";
import { at } from "./fixtures";

const NOW = at("2026-12-24T05:00:00Z");
const MINUTE = 60_000;

let db: Firestore;
let games: Map<string, NhlGame[]>;
let requests: string[];

const nhlGame = (id: number, start: string, overrides: Partial<NhlGame> = {}): NhlGame => ({
  id,
  gameType: 2,
  venue: { default: "Bell Centre" },
  startTimeUTC: start,
  gameState: "FUT",
  gameScheduleState: "OK",
  awayTeam: { abbrev: "TOR" },
  homeTeam: { abbrev: "MTL" },
  ...overrides,
});

async function fetchSchedule(date: string): Promise<NhlSchedule> {
  requests.push(date);
  const days = [0, 1, 2, 3, 4, 5, 6].map((offset) => addDays(date, offset));
  return {
    regularSeasonStartDate: "2026-09-29",
    regularSeasonEndDate: "2027-04-10",
    gameWeek: days.map((day) => ({ date: day, games: games.get(day) ?? [] })),
  };
}

let project = 0;
beforeEach(() => {
  db = testDb(`demo-sync-${Date.now()}-${project++}`);
  requests = [];
  games = new Map([
    // 00:00 UTC on the 26th is Friday evening in North America.
    ["2026-12-25", [nhlGame(1, "2026-12-26T00:00:00Z")]],
    ["2026-12-27", [nhlGame(2, "2026-12-27T23:00:00Z"), nhlGame(3, "2026-12-27T23:00:00Z", { gameType: 1 })]],
    ["2026-12-28", [nhlGame(4, "2026-12-28T23:00:00Z")]],
  ]);
});

async function fillSeason() {
  for (let run = 0; run < 14; run++) await sync(db, NOW + run * MINUTE, fetchSchedule);
  requests = [];
}

test("the first run finds the season and starts with the coming weekend", async () => {
  await sync(db, NOW, fetchSchedule);
  expect(requests).toEqual(["2026-12-24", "2026-12-25", "2027-01-01"]);
  const season = await readSeason(db);
  expect(season?.id).toBe("20262027");
  const weekend = season?.weekends.find(({ friday }) => friday === "2026-12-25");
  // Regular season games on Friday to Sunday only.
  expect(weekend?.games.map(({ id }) => id)).toEqual(["1", "2"]);
});

test("the whole season loads within 14 runs, then most runs fetch nothing", async () => {
  await fillSeason();
  expect((await readSeason(db))?.weekends.every(({ syncedAt }) => syncedAt > 0)).toBe(true);
  await sync(db, NOW + 15 * MINUTE, fetchSchedule);
  expect(requests).toEqual([]);
});

test("a game in progress refreshes every minute until it is final", async () => {
  await fillSeason();
  const start = at("2026-12-26T00:00:00Z");
  const live = { awayTeam: { abbrev: "TOR", score: 1 }, homeTeam: { abbrev: "MTL", score: 0 } };
  games.set("2026-12-25", [nhlGame(1, "2026-12-26T00:00:00Z", { ...live, gameState: "LIVE" })]);
  await sync(db, start + MINUTE, fetchSchedule);
  expect(requests[0]).toBe("2026-12-25");
  expect(findGame((await readSeason(db))!, "1")).toMatchObject({ state: "live", awayScore: 1 });

  games.set("2026-12-25", [
    nhlGame(1, "2026-12-26T00:00:00Z", { ...live, gameState: "FINAL", gameOutcome: { lastPeriodType: "SO" } }),
  ]);
  requests = [];
  await sync(db, start + 2 * MINUTE, fetchSchedule);
  expect(requests[0]).toBe("2026-12-25");
  expect(findGame((await readSeason(db))!, "1")).toMatchObject({ state: "final", endedIn: "SO" });
});

test("a game moved to another weekend leaves the old one", async () => {
  games.set("2026-12-25", [nhlGame(1, "2026-12-26T00:00:00Z", { gameScheduleState: "PPD" })]);
  await fillSeason();
  games.set("2026-12-25", []);
  games.set("2027-01-02", [nhlGame(1, "2027-01-03T00:00:00Z")]);
  await sync(db, at("2027-01-01T12:00:00Z"), fetchSchedule);
  const season = (await readSeason(db))!;
  expect(season.weekends.flatMap((weekend) => weekend.games.filter(({ id }) => id === "1"))).toHaveLength(1);
  expect(findGame(season, "1")?.date).toBe("2027-01-02");
});

test("one failing request does not stop the other weekend", async () => {
  await sync(db, NOW, async (date) => {
    if (date === "2026-12-25") throw new Error("NHL is down (expected in this test)");
    return fetchSchedule(date);
  });
  const synced = (await readSeason(db))!.weekends.filter(({ syncedAt }) => syncedAt > 0);
  expect(synced.map(({ friday }) => friday)).toEqual(["2027-01-01"]);
});

test("old standings stay until a month before the next season", async () => {
  await fillSeason();
  const next = async (date: string) => ({
    ...(await fetchSchedule(date)),
    regularSeasonStartDate: "2027-10-05",
    regularSeasonEndDate: "2028-04-15",
  });
  await sync(db, at("2027-08-01T00:00:00Z"), next);
  expect(requests).toContain("2027-10-15");
  expect((await readSeason(db))?.id).toBe("20262027");
  await sync(db, at("2027-09-06T00:00:00Z"), next);
  expect((await readSeason(db))?.id).toBe("20272028");
});
