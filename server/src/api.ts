import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { VerifyToken } from "./auth";
import { MAX_LEAGUE_MEMBERS, MAX_LEAGUES_PER_USER } from "./rules";
import { counts, currentWeek, findGame, isLocked, weeksOf, type Season } from "./schedule";
import { pickStatus, standings, type Picks } from "./scoring";

export interface Deps {
  db: D1Database;
  verifyToken: VerifyToken;
  loadSeason: () => Promise<Season | null>;
  now: () => number;
}

interface League {
  /** Also the invite code, so only share it with members. */
  id: string;
  name: string;
}

type AppContext = Context<{ Variables: { uid: string } }>;

// No 0/O, 1/I/L: codes get read aloud and typed on phones.
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH = 6;

const fail = (status: 400 | 401 | 403 | 404 | 409, message: string) =>
  new HTTPException(status, { message });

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

const parsePicks = (json: string | null): Picks => (json === null ? {} : JSON.parse(json));

export function createApi({ db, verifyToken, loadSeason, now }: Deps) {
  const app = new Hono<{ Variables: { uid: string } }>();

  const leaguesOf = async (uid: string) =>
    (
      await db
        .prepare("SELECT id, name FROM leagues JOIN members ON league_id = id WHERE uid = ? ORDER BY name")
        .bind(uid)
        .all<League>()
    ).results;

  async function requireDisplayName(uid: string) {
    const user = await db.prepare("SELECT 1 FROM users WHERE uid = ?").bind(uid).first();
    if (!user) throw fail(409, "Choose a display name first.");
  }

  /** The league in the URL, if the caller is a member. Others cannot tell that it exists. */
  async function memberLeague(c: AppContext): Promise<League> {
    const league = await db
      .prepare("SELECT id, name FROM leagues JOIN members ON league_id = id WHERE id = ? AND uid = ?")
      .bind(c.req.param("id") ?? "", c.get("uid"))
      .first<League>();
    if (!league) throw fail(404, "League not found.");
    return league;
  }

  /** The standings of each league, with every member's picks. */
  async function standingsFor(leagues: League[], season: Season | null) {
    if (leagues.length === 0) return [];
    const weeks = season ? weeksOf(season) : [];
    const query = db.prepare(
      `SELECT members.uid, users.name, entries.picks
       FROM members JOIN users USING (uid)
       LEFT JOIN entries ON entries.league_id = ?1 AND entries.season = ?2 AND entries.uid = members.uid
       WHERE members.league_id = ?1`,
    );
    const results = await db.batch<{ uid: string; name: string; picks: string | null }>(
      leagues.map(({ id }) => query.bind(id, season?.id ?? "")),
    );
    return leagues.map((league, index) => {
      const members = results[index]!.results.map(({ uid, name, picks }) => ({
        uid,
        name,
        picks: parsePicks(picks),
      }));
      return { league, members, table: standings(weeks, members) };
    });
  }

  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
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
    const uid = c.get("uid");
    const name = await db.prepare("SELECT name FROM users WHERE uid = ?").bind(uid).first("name");
    return c.json({ uid, name });
  });

  app.put("/me", async (c) => {
    const uid = c.get("uid");
    const name = readName((await readBody(c)).name, "Your name");
    await db
      .prepare("INSERT INTO users (uid, name) VALUES (?, ?) ON CONFLICT DO UPDATE SET name = excluded.name")
      .bind(uid, name)
      .run();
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
    const [joined, season] = await Promise.all([leaguesOf(uid), loadSeason()]);
    const week = season ? currentWeek(weeksOf(season), now()) : undefined;
    const rows = await standingsFor(joined, season);
    const leagues = rows.map(({ league, members, table }) => {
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
    });
    return c.json({ leagues });
  });

  function checkLeagueLimit(joined: League[]) {
    if (joined.length >= MAX_LEAGUES_PER_USER) {
      throw fail(409, `You can be in up to ${MAX_LEAGUES_PER_USER} leagues.`);
    }
  }

  app.post("/leagues", async (c) => {
    const uid = c.get("uid");
    const name = readName((await readBody(c)).name, "The league name");
    await requireDisplayName(uid);
    checkLeagueLimit(await leaguesOf(uid));
    const id = randomCode();
    await db.batch([
      db.prepare("INSERT INTO leagues (id, name) VALUES (?, ?)").bind(id, name),
      db.prepare("INSERT INTO members (league_id, uid) VALUES (?, ?)").bind(id, uid),
    ]);
    return c.json({ id, name }, 201);
  });

  app.post("/leagues/join", async (c) => {
    const uid = c.get("uid");
    const input = (await readBody(c)).code;
    const code = typeof input === "string" ? input.replace(/[\s-]/g, "").toUpperCase() : "";
    await requireDisplayName(uid);
    const league = await db
      .prepare("SELECT id, name FROM leagues WHERE id = ?")
      .bind(code)
      .first<League>();
    if (!league) throw fail(404, "No league has that code.");
    const joined = await leaguesOf(uid);
    if (!joined.some(({ id }) => id === league.id)) {
      checkLeagueLimit(joined);
      // Counting inside the insert keeps a rush of joins from overfilling the league.
      const { meta } = await db
        .prepare(
          `INSERT INTO members (league_id, uid)
           SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM members WHERE league_id = ?1) < ?3
           ON CONFLICT DO UPDATE SET uid = excluded.uid`,
        )
        .bind(league.id, uid, MAX_LEAGUE_MEMBERS)
        .run();
      if (meta.changes === 0) throw fail(409, "That league is full.");
    }
    return c.json(league);
  });

  app.get("/leagues/:id", async (c) => {
    const [league, season] = await Promise.all([memberLeague(c), loadSeason()]);
    const picks = await db
      .prepare("SELECT picks FROM entries WHERE league_id = ? AND season = ? AND uid = ?")
      .bind(league.id, season?.id ?? "", c.get("uid"))
      .first<string>("picks");
    return c.json({ ...league, picks: parsePicks(picks) });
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
    // Changes only this game's pick, so quick taps on several games can't overwrite each other.
    const statement =
      team === null
        ? db
            .prepare(
              `UPDATE entries SET picks = json_remove(picks, '$."' || ?4 || '"')
               WHERE league_id = ?1 AND season = ?2 AND uid = ?3`,
            )
            .bind(league.id, season.id, c.get("uid"), game.id)
        : db
            .prepare(
              `INSERT INTO entries (league_id, season, uid, picks)
               VALUES (?1, ?2, ?3, json_object(?4, ?5))
               ON CONFLICT DO UPDATE SET picks = json_set(picks, '$."' || ?4 || '"', ?5)`,
            )
            .bind(league.id, season.id, c.get("uid"), game.id, team);
    await statement.run();
    return c.json({ gameId: game.id, team });
  });

  app.delete("/leagues/:id/membership", async (c) => {
    const { id } = await memberLeague(c);
    await db.batch([
      db.prepare("DELETE FROM members WHERE league_id = ? AND uid = ?").bind(id, c.get("uid")),
      // The last one out closes the league, which also deletes its entries.
      db
        .prepare("DELETE FROM leagues WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM members WHERE league_id = ?1)")
        .bind(id),
    ]);
    return c.body(null, 204);
  });

  return app;
}
