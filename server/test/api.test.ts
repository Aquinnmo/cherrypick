import { beforeEach, expect, test } from "vitest";
import { createApi } from "../src/api";
import type { Season } from "../src/schedule";
import { testDatabase } from "./database";
import { at, final, game, season } from "./fixtures";

const FRIDAY = "2026-10-02T23:00:00Z";
const SUNDAY = "2026-10-04T23:00:00Z";

let api: ReturnType<typeof createApi>;
let now: number;
let current: Season | null;
const { db, reset } = await testDatabase();

beforeEach(async () => {
  await reset();
  now = at("2026-10-01T12:00:00Z");
  current = season([
    { friday: "2026-10-02", syncedAt: 1, games: [game("2026020001", FRIDAY), game("2026020002", SUNDAY)] },
  ]);
  api = createApi({
    db,
    // In these tests a token is just the uid.
    verifyToken: async (token) => {
      if (token === "bad") throw new Error("bad token");
      return token;
    },
    loadSeason: async () => current,
    now: () => now,
  });
});

async function call(uid: string | null, method: string, path: string, body?: unknown) {
  const response = await api.request(path, {
    method,
    headers: uid ? { authorization: `Bearer ${uid}` } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

/** A league with these members. The first one owns it. */
async function league(...uids: string[]): Promise<string> {
  for (const uid of uids) await call(uid, "PUT", "/me", { name: uid });
  const { body } = await call(uids[0]!, "POST", "/leagues", { name: "Office Pool" });
  for (const uid of uids.slice(1)) {
    expect((await call(uid, "POST", "/leagues/join", { code: body.id })).status).toBe(200);
  }
  return body.id;
}

test("every route needs a valid token", async () => {
  expect((await call(null, "GET", "/leagues")).status).toBe(401);
  expect((await call("bad", "GET", "/schedule")).status).toBe(401);
});

test("a full game: create, join, pick, score, rank", async () => {
  const id = await league("adam", "ben");
  await call("adam", "PUT", `/leagues/${id}/picks/2026020001`, { team: "TOR" });
  await call("adam", "PUT", `/leagues/${id}/picks/2026020002`, { team: "MTL" });
  await call("ben", "PUT", `/leagues/${id}/picks/2026020001`, { team: "MTL" });
  await call("ben", "PUT", `/leagues/${id}/picks/2026020001`, { team: "TOR" });

  expect((await call("ben", "GET", `/leagues/${id}`)).body).toEqual({
    id, name: "Office Pool", picks: { 2026020001: "TOR" },
  });
  expect((await call("ben", "GET", "/leagues")).body.leagues).toEqual([
    { id, name: "Office Pool", memberCount: 2, rank: 1, tied: true, status: "makePicksNow" },
  ]);

  Object.assign(current!.weekends[0]!.games[0]!, final(3, 2));
  Object.assign(current!.weekends[0]!.games[1]!, final(0, 1));
  now = at("2026-10-05T12:00:00Z");
  expect((await call("ben", "GET", `/leagues/${id}/standings`)).body.standings).toEqual([
    { name: "adam", rank: 1, tied: false, points: 5, correct: 2, incorrect: 0, perfectWeeks: 1, isMe: false },
    { name: "ben", rank: 2, tied: false, points: 1, correct: 1, incorrect: 0, perfectWeeks: 0, isMe: true },
  ]);
  expect((await call("ben", "GET", "/leagues")).body.leagues[0]).toMatchObject({
    rank: 2, tied: false, status: "missedPicks",
  });
});

test("picks lock at game time and must name a team in the game", async () => {
  const id = await league("adam");
  const pick = (team: unknown, gameId = "2026020001") =>
    call("adam", "PUT", `/leagues/${id}/picks/${gameId}`, { team });
  expect((await pick("BOS")).status).toBe(400);
  expect((await pick("TOR", "999")).status).toBe(404);
  expect((await pick("TOR")).status).toBe(200);
  now = at(FRIDAY);
  expect((await pick("MTL")).status).toBe(409);
  expect((await pick(null)).status).toBe(409);
  expect((await call("adam", "GET", `/leagues/${id}`)).body.picks).toEqual({ 2026020001: "TOR" });
});

test("picks can be cleared, and quick taps on several games all stick", async () => {
  const id = await league("adam");
  const pick = (gameId: string, team: string | null) =>
    call("adam", "PUT", `/leagues/${id}/picks/${gameId}`, { team });
  await Promise.all([pick("2026020001", "TOR"), pick("2026020002", "MTL")]);
  expect((await call("adam", "GET", `/leagues/${id}`)).body.picks).toEqual({
    2026020001: "TOR", 2026020002: "MTL",
  });
  await pick("2026020001", null);
  expect((await call("adam", "GET", `/leagues/${id}`)).body.picks).toEqual({ 2026020002: "MTL" });
});

test("a league stops at 30 members, even when they all join at once", async () => {
  const id = await league("adam");
  const uids = Array.from({ length: 32 }, (_, index) => `player${index}`);
  for (const uid of uids) await call(uid, "PUT", "/me", { name: uid });
  const joins = await Promise.all(uids.map((uid) => call(uid, "POST", "/leagues/join", { code: id })));
  expect(joins.filter(({ status }) => status === 200)).toHaveLength(29);
  expect(joins.filter(({ status }) => status === 409)).toHaveLength(3);
});

test("a new season starts from zero and leaves the old picks alone", async () => {
  const id = await league("adam");
  await call("adam", "PUT", `/leagues/${id}/picks/2026020001`, { team: "TOR" });
  const old = current!;
  Object.assign(old.weekends[0]!.games[0]!, final(3, 2));
  current = { ...old, id: "20272028" };
  expect((await call("adam", "GET", `/leagues/${id}`)).body.picks).toEqual({});
  expect((await call("adam", "GET", `/leagues/${id}/standings`)).body.standings[0].points).toBe(0);
  current = old;
  expect((await call("adam", "GET", `/leagues/${id}/standings`)).body.standings[0].points).toBe(1);
});

test("picks belong to one league", async () => {
  const first = await league("adam");
  const second = await league("adam");
  await call("adam", "PUT", `/leagues/${first}/picks/2026020001`, { team: "TOR" });
  expect((await call("adam", "GET", `/leagues/${second}`)).body.picks).toEqual({});
});

test("outsiders can't see, pick in or leave a league", async () => {
  const id = await league("adam");
  await call("eve", "PUT", "/me", { name: "eve" });
  expect((await call("eve", "GET", `/leagues/${id}`)).status).toBe(404);
  expect((await call("eve", "GET", `/leagues/${id}/standings`)).status).toBe(404);
  expect((await call("eve", "PUT", `/leagues/${id}/picks/2026020001`, { team: "TOR" })).status).toBe(404);
  expect((await call("eve", "DELETE", `/leagues/${id}/membership`)).status).toBe(404);
});

test("joining forgives case and spacing, is safe to repeat, and handles a rush", async () => {
  const id = await league("adam");
  const uids = ["b", "c", "d", "e"];
  for (const uid of uids) await call(uid, "PUT", "/me", { name: uid });
  const code = ` ${id.slice(0, 3).toLowerCase()}-${id.slice(3)} `;
  const joins = await Promise.all([...uids, "b"].map((uid) => call(uid, "POST", "/leagues/join", { code })));
  expect(joins.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
  expect((await call("b", "GET", "/leagues")).body.leagues[0].memberCount).toBe(5);
  expect((await call("b", "POST", "/leagues/join", { code: "ZZZZZZ" })).status).toBe(404);
  expect((await call("b", "POST", "/leagues/join", { code: "../users" })).status).toBe(404);
});

test("a display name is needed to play, and renaming updates standings", async () => {
  expect((await call("adam", "POST", "/leagues", { name: "Pool" })).status).toBe(409);
  const id = await league("adam");
  expect((await call("adam", "PUT", "/me", { name: "   " })).status).toBe(400);
  await call("adam", "PUT", "/me", { name: "Adam M." });
  expect((await call("adam", "GET", "/me")).body).toEqual({ uid: "adam", name: "Adam M." });
  expect((await call("adam", "GET", `/leagues/${id}/standings`)).body.standings[0].name).toBe("Adam M.");
});

test("leaving removes a member, and the last one out closes the league", async () => {
  const id = await league("adam", "ben");
  expect((await call("adam", "DELETE", `/leagues/${id}/membership`)).status).toBe(204);
  expect((await call("adam", "GET", "/leagues")).body.leagues).toEqual([]);
  expect((await call("ben", "GET", `/leagues/${id}/standings`)).body.standings).toHaveLength(1);
  expect((await call("ben", "DELETE", `/leagues/${id}/membership`)).status).toBe(204);
  expect((await call("ben", "POST", "/leagues/join", { code: id })).status).toBe(404);
});

test("everything still answers before any schedule has loaded", async () => {
  current = null;
  const id = await league("adam");
  expect((await call("adam", "GET", "/schedule")).body).toEqual({ season: null, currentWeek: null, weeks: [] });
  expect((await call("adam", "GET", "/leagues")).body.leagues[0].status).toBe("noGames");
  expect((await call("adam", "GET", `/leagues/${id}/standings`)).body.standings[0].points).toBe(0);
});
