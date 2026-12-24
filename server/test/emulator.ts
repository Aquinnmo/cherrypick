import { Firestore } from "../src/firestore";

// Set by `firebase emulators:exec`, which `npm test` runs under.
const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!host) throw new Error("Run these tests with `npm test`, which starts the Firestore emulator.");

/** A Firestore client with a database to itself, so test files can run side by side. */
export const testDb = (projectId: string) =>
  new Firestore(projectId, `http://${host}`, async () => "owner");
