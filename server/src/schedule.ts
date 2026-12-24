// Weekend schedule: pure logic, no I/O.

export type GameState = "scheduled" | "live" | "final" | "postponed";

export interface Game {
  id: string;
  /** Calendar date the NHL lists the game under, e.g. "2026-12-18". */
  date: string;
  startTimeUtc: string;
  away: string;
  home: string;
  awayScore: number | null;
  homeScore: number | null;
  venue: string;
  state: GameState;
  /** "REG", "OT" or "SO" once the game is final. */
  endedIn: string | null;
}

export interface Weekend {
  /** The Friday, e.g. "2026-12-18". */
  friday: string;
  /** Epoch ms of the last refresh from the NHL, 0 if never fetched. */
  syncedAt: number;
  games: Game[];
}

/** The document the sync writes and every request reads. */
export interface Season {
  /** NHL season id, e.g. "20262027". */
  id: string;
  start: string;
  end: string;
  checkedAt: number;
  weekends: Weekend[];
}

export interface Week {
  number: number;
  friday: string;
  games: Game[];
}

const DAY_MS = 86_400_000;

export const toDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (date: string, days: number) => toDate(Date.parse(date) + days * DAY_MS);

/** Every Friday whose Friday-Sunday weekend overlaps the season. */
export function weekendFridays(start: string, end: string): string[] {
  const weekday = new Date(start).getUTCDay();
  // Sunday (0) and Saturday (6) belong to the weekend that began just before them.
  let friday = addDays(start, weekday === 0 ? -2 : 5 - weekday);
  const fridays: string[] = [];
  for (; friday <= end; friday = addDays(friday, 7)) fridays.push(friday);
  return fridays;
}

/**
 * Numbered weeks. A weekend without games takes no number. A weekend that has not been
 * fetched yet is assumed to have games, so numbers hold still while a season loads.
 */
export function weeksOf(season: Season): Week[] {
  const weeks: Week[] = [];
  let number = 0;
  for (const { friday, syncedAt, games } of season.weekends) {
    if (syncedAt > 0 && games.length === 0) continue;
    number++;
    if (games.length > 0) weeks.push({ number, friday, games });
  }
  return weeks;
}

/** A week stays current until Tuesday 08:00 UTC, so results are visible on Monday. */
export function currentWeek(weeks: Week[], now: number): Week | undefined {
  return (
    weeks.find((week) => now < Date.parse(week.friday) + 4 * DAY_MS + 8 * 3_600_000) ?? weeks.at(-1)
  );
}

export const counts = (game: Game) => game.state !== "postponed";

export const isLocked = (game: Game, now: number) =>
  game.state !== "scheduled" || now >= Date.parse(game.startTimeUtc);

export function winner(game: Game): string | null {
  if (game.state !== "final" || game.awayScore === null || game.homeScore === null) return null;
  if (game.awayScore === game.homeScore) return null;
  return game.awayScore > game.homeScore ? game.away : game.home;
}

export function findGame(season: Season, id: string): Game | undefined {
  for (const { games } of season.weekends) {
    const game = games.find((candidate) => candidate.id === id);
    if (game) return game;
  }
  return undefined;
}
