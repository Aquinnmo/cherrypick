import type { Game, Season } from "../src/schedule";

export const at = (iso: string) => Date.parse(iso);

export const game = (id: string, startTimeUtc: string, overrides: Partial<Game> = {}): Game => ({
  id,
  date: startTimeUtc.slice(0, 10),
  startTimeUtc,
  away: "TOR",
  home: "MTL",
  awayScore: null,
  homeScore: null,
  venue: "Bell Centre",
  state: "scheduled",
  endedIn: null,
  ...overrides,
});

export const final = (away: number, home: number): Partial<Game> => ({
  state: "final",
  awayScore: away,
  homeScore: home,
  endedIn: "REG",
});

export const season = (weekends: Season["weekends"]): Season => ({
  id: "20262027",
  start: "2026-09-29",
  end: "2027-04-10",
  checkedAt: 0,
  weekends,
});
