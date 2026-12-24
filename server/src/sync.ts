import type { Firestore } from "./firestore";
import {
  addDays,
  toDate,
  weekendFridays,
  type Game,
  type GameState,
  type Season,
  type Weekend,
} from "./schedule";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const REGULAR_SEASON = 2;
const SEASON_PATH = "schedule/current";

/** The parts of https://api-web.nhle.com/v1/schedule/{date} the game uses. */
export interface NhlSchedule {
  regularSeasonStartDate?: string;
  regularSeasonEndDate?: string;
  gameWeek: { date: string; games: NhlGame[] }[];
}

export interface NhlGame {
  id: number;
  gameType: number;
  venue?: { default?: string };
  startTimeUTC: string;
  gameState: string;
  gameScheduleState: string;
  awayTeam: { abbrev: string; score?: number };
  homeTeam: { abbrev: string; score?: number };
  gameOutcome?: { lastPeriodType?: string };
}

/** Fetches the seven days that start on `date`. */
export type FetchSchedule = (date: string) => Promise<NhlSchedule>;

export const fetchNhlSchedule: FetchSchedule = async (date) => {
  const response = await fetch(`https://api-web.nhle.com/v1/schedule/${date}`);
  if (!response.ok) throw new Error(`NHL schedule for ${date} failed with ${response.status}`);
  return response.json();
};

function stateOf(game: NhlGame): GameState {
  if (game.gameScheduleState === "PPD" || game.gameScheduleState === "CNCL") return "postponed";
  if (game.gameState === "FINAL" || game.gameState === "OFF") return "final";
  if (game.gameState === "FUT" || game.gameState === "PRE") return "scheduled";
  return "live";
}

/** Regular season games on the Friday, Saturday and Sunday of a fetched week. */
export function weekendGames(schedule: NhlSchedule, friday: string): Game[] {
  const sunday = addDays(friday, 2);
  return schedule.gameWeek
    .filter(({ date }) => date >= friday && date <= sunday)
    .flatMap(({ date, games }) =>
      games
        .filter((game) => game.gameType === REGULAR_SEASON)
        .map((game) => {
          const state = stateOf(game);
          return {
            id: String(game.id),
            date,
            startTimeUtc: game.startTimeUTC,
            away: game.awayTeam.abbrev,
            home: game.homeTeam.abbrev,
            awayScore: game.awayTeam.score ?? null,
            homeScore: game.homeTeam.score ?? null,
            venue: game.venue?.default ?? "",
            state,
            endedIn: state === "final" ? (game.gameOutcome?.lastPeriodType ?? null) : null,
          };
        }),
    );
}

/** How overdue a weekend's refresh is in ms. Zero or less means it can wait. */
function overdue({ friday, syncedAt, games }: Weekend, now: number): number {
  if (syncedAt === 0) return Infinity;
  const age = now - syncedAt;
  const underway = games.some((game) => {
    const sinceStart = now - Date.parse(game.startTimeUtc);
    return game.state !== "final" && game.state !== "postponed" && sinceStart > -5 * MINUTE && sinceStart < 12 * HOUR;
  });
  if (underway) return Number.MAX_SAFE_INTEGER;
  const start = Date.parse(friday);
  const settled = games.every((game) => game.state === "final" || game.state === "postponed");
  // Refreshed once more a day after it ends, to pick up score corrections, then left alone.
  if (settled && syncedAt > start + 4 * DAY) return 0;
  const near = now > start - 3 * DAY && now < start + 4 * DAY;
  return age - (near ? 30 * MINUTE : 6 * HOUR);
}

/** The date to ask about to learn which season is on, or next. */
function probeDate(now: number): string {
  const today = toDate(now);
  const october = `${today.slice(0, 4)}-10-15`;
  // Between seasons "today" may still answer with the old season. Mid-October never does.
  return today.slice(5) >= "07-01" && today < october ? october : today;
}

async function findSeason(
  current: Season | null,
  now: number,
  fetchSchedule: FetchSchedule,
): Promise<Season | null> {
  if (current && now < Date.parse(current.end) + DAY) return current;
  if (current && now - current.checkedAt < 6 * HOUR) return current;
  const { regularSeasonStartDate: start, regularSeasonEndDate: end } = await fetchSchedule(
    probeDate(now),
  );
  const checked = current && { ...current, checkedAt: now };
  if (!start || !end || (current && start <= current.start)) return checked;
  // Last season's final standings stay up until a month before the new season.
  if (current && now < Date.parse(start) - 30 * DAY) return checked;
  const year = Number(start.slice(0, 4));
  return {
    id: `${year}${year + 1}`,
    start,
    end,
    checkedAt: now,
    weekends: weekendFridays(start, end).map((friday) => ({ friday, syncedAt: 0, games: [] })),
  };
}

export async function readSeason(db: Firestore): Promise<Season | null> {
  const doc = await db.get(SEASON_PATH);
  return doc ? (JSON.parse(doc.fields.json as string) as Season) : null;
}

/**
 * One cron run: refreshes the one or two weekends that need it most. A whole season is
 * about 28 requests, which is too much JSON for one run on the Free plan, so a new season
 * fills in over about 15 minutes, starting with the weekends still to be played.
 */
export async function sync(db: Firestore, now: number, fetchSchedule: FetchSchedule): Promise<void> {
  const stored = await readSeason(db);
  const season = await findSeason(stored, now, fetchSchedule);
  if (!season) return;

  const upcoming = toDate(now - 4 * DAY);
  const due = season.weekends
    .map((weekend) => ({ weekend, overdue: overdue(weekend, now) }))
    .filter((entry) => entry.overdue > 0)
    .sort(
      (a, b) =>
        (a.overdue === b.overdue ? 0 : b.overdue - a.overdue) ||
        Number(b.weekend.friday >= upcoming) - Number(a.weekend.friday >= upcoming) ||
        a.weekend.friday.localeCompare(b.weekend.friday),
    )
    .slice(0, 2)
    .map((entry) => entry.weekend);

  for (const weekend of due) {
    let schedule: NhlSchedule;
    try {
      schedule = await fetchSchedule(weekend.friday);
    } catch (error) {
      // Keep what is stored and try again next run.
      console.error(error);
      continue;
    }
    const games = weekendGames(schedule, weekend.friday);
    const ids = new Set(games.map((game) => game.id));
    for (const other of season.weekends) {
      // A postponed game keeps its id when it is rescheduled, so it must leave its old weekend.
      if (other !== weekend) other.games = other.games.filter((game) => !ids.has(game.id));
    }
    weekend.games = games;
    weekend.syncedAt = now;
  }

  if (due.length === 0 && season === stored) return;
  // Stored as one JSON string: a request then costs one read and little CPU, where a
  // document per game would cost hundreds of reads.
  await db.commit({ path: SEASON_PATH, fields: { season: season.id, json: JSON.stringify(season) } });
}
