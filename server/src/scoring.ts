import { PERFECT_WEEK_BONUS, POINTS_PER_CORRECT_PICK } from "./rules";
import { counts, isLocked, winner, type Week } from "./schedule";

/** Game id to the abbreviation of the team picked to win. */
export type Picks = Record<string, string>;

export type PickStatus =
  | "allPicksMade"
  | "makePicksNow"
  | "pickedLate"
  | "missedPicks"
  | "gamesStarted"
  | "noGames";

export interface Score {
  points: number;
  correct: number;
  incorrect: number;
  perfectWeeks: number;
}

export interface Standing extends Score {
  uid: string;
  name: string;
  rank: number;
  tied: boolean;
}

/**
 * A missed pick earns nothing and is not counted as incorrect. A week is perfect when
 * every game in it that was not postponed is final and was picked correctly.
 */
export function score(weeks: Week[], picks: Picks): Score {
  const total: Score = { points: 0, correct: 0, incorrect: 0, perfectWeeks: 0 };
  for (const week of weeks) {
    let correct = 0;
    let played = 0;
    for (const game of week.games) {
      if (!counts(game)) continue;
      played++;
      const won = winner(game);
      const pick = picks[game.id];
      if (won === null || pick === undefined) continue;
      if (pick === won) correct++;
      else total.incorrect++;
    }
    total.correct += correct;
    if (played > 0 && correct === played) total.perfectWeeks++;
  }
  total.points =
    total.correct * POINTS_PER_CORRECT_PICK + total.perfectWeeks * PERFECT_WEEK_BONUS;
  return total;
}

/** Ties on points go to more correct picks, then fewer incorrect ones, then share a rank. */
const compare = (a: Score, b: Score) =>
  b.points - a.points || b.correct - a.correct || a.incorrect - b.incorrect;

export function standings(
  weeks: Week[],
  members: { uid: string; name: string; picks: Picks }[],
): Standing[] {
  const scored = members
    .map(({ uid, name, picks }) => ({ uid, name, ...score(weeks, picks) }))
    .sort((a, b) => compare(a, b) || a.name.localeCompare(b.name));
  return scored.map((entry) => ({
    ...entry,
    rank: scored.findIndex((other) => compare(other, entry) === 0) + 1,
    tied: scored.filter((other) => compare(other, entry) === 0).length > 1,
  }));
}

/** The five states in the README, plus "noGames" for a week with nothing to pick. */
export function pickStatus(week: Week | undefined, picks: Picks, now: number): PickStatus {
  const games = week?.games.filter(counts) ?? [];
  if (games.length === 0) return "noGames";
  const missing = games.filter((game) => picks[game.id] === undefined);
  if (missing.length === 0) return "allPicksMade";
  const open = games.filter((game) => !isLocked(game, now));
  if (open.length === games.length) return "makePicksNow";
  if (open.length === 0) return "missedPicks";
  return missing.some((game) => !isLocked(game, now)) ? "gamesStarted" : "pickedLate";
}
