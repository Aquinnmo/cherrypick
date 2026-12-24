import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { VerifyToken } from "./auth";
import { ConflictError, fieldPath, type Doc, type Firestore } from "./firestore";
import { MAX_LEAGUE_MEMBERS, MAX_LEAGUES_PER_USER } from "./rules";
import { counts, currentWeek, findGame, isLocked, weeksOf, type Season } from "./schedule";
import { pickStatus, standings, type Picks } from "./scoring";

export interface Deps {
  db: Firestore;
  verifyToken: VerifyToken;
  loadSeason: () => Promise<Season | null>;
  now: () => number;
}

interface League {
  /** Also the invite code, so only share it with members. */
  id: string;
  name: string;
  ownerId: string;
  memberIds: string[];
  members: Record<string, { name: string; joinedAt: string }>;
  updateTime: string;
}

type AppContext = Context<{ Variables: { uid: string } }>;

// No 0/O, 1/I/L: codes get read aloud and typed on phones.
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH = 6;

const fail = (status: 400 | 401 | 403 | 404 | 409, message: string) =>
  new HTTPException(status, { message });

const toLeague = (doc: Doc) =>
  ({ ...doc.fields, id: doc.id, updateTime: doc.updateTime }) as unknown as League;

function randomCode(): string {
  let code = "";
  while (code.length < CODE_LENGTH) {
    const byte = crypto.getRandomValues(new Uint8Array(1))[0]!;
    // Reject the uneven tail so that every character is equally likely.
    if (byte < 256 - (256 % CODE_ALPHABET.length)) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return code;
}

async function readBody(c: AppContext): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => null);
  if (typeof body !== "object" || body === null) throw fail(400, "Send a JSON object.");
  return body as Record<string, unknown>;
}

function readName(value: unknown, what: string): string {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (name.length < 1 || name.length > 30) throw fail(400, `${what} must be 1 to 30 characters.`);
  return name;
}

export function createApi({ db, verifyToken, loadSeason, now }: Deps) {
  const app = new Hono<{ Variables: { uid: string } }>();

  const entryPath = (leagueId: string, uid: string, season: Season | null) =>
    `entries/${leagueId}_${uid}_${season?.id ?? "none"}`;
  const picksOf = (doc: Doc | null) => (doc?.fields.picks ?? {}) as Picks;

  async function displayName(uid: string): Promise<string> {
    const name = (await db.get(`users/${uid}`))?.fields.name;
    if (typeof name !== "string") throw fail(409, "Choose a display name first.");
    return name;
  }

  /** The league in the URL, if the caller is a member. Others cannot tell that it exists. */
  async function memberLeague(c: AppContext): Promise<League> {
    const id = c.req.param("id") ?? "";
    const doc = /^[0-9A-Z]+$/.test(id) ? await db.get(`leagues/${id}`) : null;
    const league = doc && toLeague(doc);
    if (!league?.memberIds.includes(c.get("uid"))) throw fail(404, "League not found.");
    return league;
  }

  /** Reads each league's entries in one request and returns its standings. */
  async function standingsFor(leagues: League[], season: Season | null) {
    const weeks = season ? weeksOf(season) : [];
    const keys = leagues.flatMap(({ id, memberIds }) => memberIds.map((uid) => entryPath(id, uid, season)));
    const docs = await db.getAll(keys);
    const picks = new Map(keys.map((key, index) => [key, picksOf(docs[index] ?? null)]));
    return leagues.map((league) => {
      const members = league.memberIds.map((uid) => ({
        uid,
        name: league.members[uid]?.name ?? "",
        picks: picks.get(entryPath(league.id, uid, season)) ?? {},
      }));
      return { league, members, table: standings(weeks, members) };
    });
  }

  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    if (error instanceof ConflictError) {
      return c.json({ error: "Someone else changed this at the same time. Try again." }, 409);
    }
    console.error(error);
    return c.json({ error: "Something went wrong on our side." }, 500);
  });
  app.notFound((c) => c.json({ error: "Not found." }, 404));

  app.use(async (c, next) => {
    const token = c.req.header("authorization")?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) throw fail(401, "Sign in first.");
    try {
      c.set("uid", await verifyToken(token));
    } catch {
      throw fail(401, "Your session has expired. Sign in again.");
    }
    await next();
  });

  app.get("/me", async (c) => {
    const user = await db.get(`users/${c.get("uid")}`);
    return c.json({ uid: c.get("uid"), name: user?.fields.name ?? null });
  });

  app.put("/me", async (c) => {
    const uid = c.get("uid");
    const name = readName((await readBody(c)).name, "Your name");
    const leagues = await db.whereArrayContains("leagues", "memberIds", uid);
    // Leagues keep a copy of each member's name, so that standings need no extra reads.
    await db.commit(
      { path: `users/${uid}`, fields: { name } },
      ...leagues.map(({ id }) => ({
        path: `leagues/${id}`,
        fields: { members: { [uid]: { name } } },
        mask: [fieldPath("members", uid, "name")],
        precondition: { exists: true },
      })),
    );
    return c.json({ uid, name });
  });

  app.get("/schedule", async (c) => {
    const season = await loadSeason();
    const weeks = season ? weeksOf(season) : [];
    return c.json({
      season: season?.id ?? null,
      currentWeek: currentWeek(weeks, now())?.number ?? null,
      weeks,
    });
  });

  app.get("/leagues", async (c) => {
    const uid = c.get("uid");
    const [docs, season] = await Promise.all([
      db.whereArrayContains("leagues", "memberIds", uid),
      loadSeason(),
    ]);
    const week = season ? currentWeek(weeksOf(season), now()) : undefined;
    const rows = await standingsFor(docs.map(toLeague), season);
    const leagues = rows
      .map(({ league, members, table }) => {
        const mine = table.find((standing) => standing.uid === uid)!;
        const picks = members.find((member) => member.uid === uid)!.picks;
        return {
          id: league.id,
          name: league.name,
          memberCount: members.length,
          rank: mine.rank,
          tied: mine.tied,
          status: pickStatus(week, picks, now()),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return c.json({ leagues });
  });

  async function checkLeagueLimit(uid: string) {
    const joined = await db.whereArrayContains("leagues", "memberIds", uid);
    if (joined.length >= MAX_LEAGUES_PER_USER) {
      throw fail(409, `You can be in up to ${MAX_LEAGUES_PER_USER} leagues.`);
    }
  }

  app.post("/leagues", async (c) => {
    const uid = c.get("uid");
    const name = readName((await readBody(c)).name, "The league name");
    const memberName = await displayName(uid);
    await checkLeagueLimit(uid);
    const id = randomCode();
    await db.commit({
      path: `leagues/${id}`,
      fields: {
        name,
        ownerId: uid,
        memberIds: [uid],
        members: { [uid]: { name: memberName, joinedAt: new Date(now()).toISOString() } },
      },
      precondition: { exists: false },
    });
    return c.json({ id, name }, 201);
  });

  app.post("/leagues/join", async (c) => {
    const uid = c.get("uid");
    const input = (await readBody(c)).code;
    const code = typeof input === "string" ? input.replace(/[\s-]/g, "").toUpperCase() : "";
    const memberName = await displayName(uid);
    const doc = /^[0-9A-Z]+$/.test(code) ? await db.get(`leagues/${code}`) : null;
    if (!doc) throw fail(404, "No league has that code.");
    const league = toLeague(doc);
    if (!league.memberIds.includes(uid)) {
      if (league.memberIds.length >= MAX_LEAGUE_MEMBERS) throw fail(409, "That league is full.");
      await checkLeagueLimit(uid);
      await db.commit({
        path: `leagues/${code}`,
        fields: { members: { [uid]: { name: memberName, joinedAt: new Date(now()).toISOString() } } },
        mask: [fieldPath("members", uid)],
        union: { field: "memberIds", value: uid },
        // Not updateTime: a whole group joins at once when an invite goes out.
        precondition: { exists: true },
      });
    }
    return c.json({ id: league.id, name: league.name });
  });

  app.get("/leagues/:id", async (c) => {
    const [league, season] = await Promise.all([memberLeague(c), loadSeason()]);
    const entry = await db.get(entryPath(league.id, c.get("uid"), season));
    return c.json({ id: league.id, name: league.name, picks: picksOf(entry) });
  });

  app.get("/leagues/:id/standings", async (c) => {
    const [league, season] = await Promise.all([memberLeague(c), loadSeason()]);
    const [row] = await standingsFor([league], season);
    return c.json({
      standings: row!.table.map(({ uid, ...rest }) => ({ ...rest, isMe: uid === c.get("uid") })),
    });
  });

  app.put("/leagues/:id/picks/:gameId", async (c) => {
    const { team } = await readBody(c);
    const [league, season] = await Promise.all([memberLeague(c), loadSeason()]);
    const game = season && findGame(season, c.req.param("gameId"));
    if (!season || !game || !counts(game)) throw fail(404, "That game can't be picked.");
    if (team !== null && team !== game.away && team !== game.home) {
      throw fail(400, "Pick one of the two teams.");
    }
    if (isLocked(game, now())) throw fail(409, "That game has started, so its pick is locked.");
    await db.commit({
      path: entryPath(league.id, c.get("uid"), season),
      fields: { picks: team === null ? {} : { [game.id]: team } },
      // Only this game's pick, so quick taps on several games can't overwrite each other.
      mask: [fieldPath("picks", game.id)],
    });
    return c.json({ gameId: game.id, team });
  });

  app.delete("/leagues/:id/membership", async (c) => {
    const uid = c.get("uid");
    const league = await memberLeague(c);
    const memberIds = league.memberIds.filter((id) => id !== uid);
    const precondition = { updateTime: league.updateTime };
    if (memberIds.length === 0) {
      await db.commit({ path: `leagues/${league.id}`, precondition });
    } else {
      await db.commit({
        path: `leagues/${league.id}`,
        // memberIds is in joining order, so the longest-standing member takes over.
        fields: { memberIds, ownerId: league.ownerId === uid ? memberIds[0]! : league.ownerId },
        mask: ["memberIds", "ownerId", fieldPath("members", uid)],
        precondition,
      });
    }
    return c.body(null, 204);
  });

  return app;
}
