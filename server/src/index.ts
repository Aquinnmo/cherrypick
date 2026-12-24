import { createApi } from "./api";
import { emulatorVerifier, firebaseVerifier } from "./auth";
import { Firestore, serviceAccountToken } from "./firestore";
import type { Season } from "./schedule";
import { fetchNhlSchedule, readSeason, sync } from "./sync";

interface Env {
  FIREBASE_PROJECT_ID: string;
  FIREBASE_SERVICE_ACCOUNT?: string;
  /**
   * Local development only, e.g. "http://127.0.0.1:8085". Switches the database and the
   * token check to the Firebase emulators together, so that unsigned emulator tokens can
   * never reach the real database.
   */
  FIRESTORE_EMULATOR?: string;
}

const SEASON_CACHE_MS = 20_000;

function build(env: Env) {
  const emulator = env.FIRESTORE_EMULATOR;
  if (!emulator && !env.FIREBASE_SERVICE_ACCOUNT) {
    throw new Error("The FIREBASE_SERVICE_ACCOUNT secret is not set. See server/README.md.");
  }
  const db = emulator
    ? new Firestore(env.FIREBASE_PROJECT_ID, emulator, async () => "owner")
    : new Firestore(
        env.FIREBASE_PROJECT_ID,
        "https://firestore.googleapis.com",
        serviceAccountToken(env.FIREBASE_SERVICE_ACCOUNT!),
      );

  let cached: { season: Season | null; readAt: number } | undefined;
  const loadSeason = async () => {
    if (!cached || Date.now() - cached.readAt > SEASON_CACHE_MS) {
      cached = { season: await readSeason(db), readAt: Date.now() };
    }
    return cached.season;
  };
  const verifyToken = emulator ? emulatorVerifier : firebaseVerifier(env.FIREBASE_PROJECT_ID);
  return { db, api: createApi({ db, verifyToken, loadSeason, now: Date.now }) };
}

// Kept between requests to reuse the access token, Google's public keys and the season.
let built: ReturnType<typeof build> | undefined;

export default {
  fetch: (request, env) => (built ??= build(env)).api.fetch(request),
  scheduled: (_controller, env) => sync((built ??= build(env)).db, Date.now(), fetchNhlSchedule),
} satisfies ExportedHandler<Env>;
