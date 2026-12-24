import { createApi } from "./api";
import { firebaseVerifier } from "./auth";
import type { Season } from "./schedule";
import { fetchNhlSchedule, readSeason, sync } from "./sync";

interface Env {
  DB: D1Database;
  FIREBASE_PROJECT_ID: string;
}

const SEASON_CACHE_MS = 20_000;

function build(env: Env) {
  let cached: { season: Season | null; readAt: number } | undefined;
  const loadSeason = async () => {
    if (!cached || Date.now() - cached.readAt > SEASON_CACHE_MS) {
      cached = { season: await readSeason(env.DB), readAt: Date.now() };
    }
    return cached.season;
  };
  const verifyToken = firebaseVerifier(env.FIREBASE_PROJECT_ID);
  return createApi({ db: env.DB, verifyToken, loadSeason, now: Date.now });
}

// Kept between requests to reuse Google's public keys and the season.
let api: ReturnType<typeof build> | undefined;

export default {
  fetch: (request, env) => (api ??= build(env)).fetch(request),
  scheduled: (_controller, env) => sync(env.DB, Date.now(), fetchNhlSchedule),
} satisfies ExportedHandler<Env>;
