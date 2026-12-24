# Cherrypick API

A Cloudflare Worker between the app and Firestore. It checks the Firebase sign-in token
on every request, enforces the game's rules, and copies the NHL schedule and results into
Firestore every minute. It runs on Cloudflare's and Firebase's free plans.

## Deploy

You need Node 22 or later, a Cloudflare account, and access to the `cherrypick-6` Firebase project.

1. In the [Firebase console](https://console.firebase.google.com/project/cherrypick-6), check
   that Firestore has a database and that email/password sign-in is on.
2. In Project settings > Service accounts, choose **Generate new private key**. The file gives
   full access to the project: keep it out of git, and delete it after step 4.
3. Deploy. This prints the API's address.

   ```bash
   cd server
   npm ci
   npx wrangler login
   npm run deploy
   ```
4. Give the Worker the key:

   ```bash
   npx wrangler secret put FIREBASE_SERVICE_ACCOUNT < path/to/key.json
   ```
5. Put the address in `API_BASE_URL` in `composeApp/src/commonMain/kotlin/com/example/cherrypick/Api.kt`.

The first schedule takes about 15 minutes to load, starting with the coming weekend.

`firestore.rules` refuses every client except the API. The app needs nothing else, but
publishing it (`npx firebase deploy --only firestore:rules --project cherrypick-6`) also cuts
off anything that reads Firestore without a service account.

## Run it locally

Needs Java 25 or later for the Firebase emulators.

```bash
npm ci
cp .dev.vars.example .dev.vars
npm run emulators   # in one terminal
npm run dev         # in another: http://localhost:8787
curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"   # loads two weekends, repeat for more
```

Set `API_BASE_URL` to `http://10.0.2.2:8787` to use it from the Android emulator.

`npm test` runs the tests against the Firestore emulator. `npm run typecheck` checks types.

## Game rules

- Regular season games on Fridays, Saturdays and Sundays count, by the date the NHL lists them under.
- Picks are made separately in each league, and lock when the game starts.
- 1 point per correct pick, plus 3 for getting every game in a week right. Overtime and
  shootout wins count like any other.
- A missed pick scores nothing. It isn't a loss, but it rules out a perfect week.
- Postponed games don't count. One that moves to another weekend keeps its pick there.
- Ties go to more correct picks, then fewer wrong ones, then share the place.
- Anyone can create a league and invite others with its 6-character code. Up to 30 members
  a league and 10 leagues a player. If the owner leaves, the longest-standing member takes over.
- A new week becomes current on Tuesday at 08:00 UTC. Standings reset a month before the next season.

Points and limits are in `src/rules.ts`, the rest of scoring in `src/scoring.ts`.

## Routes

Every route needs `Authorization: Bearer <Firebase ID token>`. Errors look like `{"error": "message"}`.

| Route | Does |
| --- | --- |
| `GET /me`, `PUT /me {name}` | The player's display name |
| `GET /schedule` | The season's weeks and games, with scores |
| `GET /leagues` | The player's leagues, with place and pick status |
| `POST /leagues {name}` | Creates a league. Its `id` is the invite code |
| `POST /leagues/join {code}` | Joins a league |
| `GET /leagues/:id` | The league and the player's picks in it |
| `GET /leagues/:id/standings` | The standings |
| `PUT /leagues/:id/picks/:gameId {team}` | Picks a team. `null` clears the pick |
| `DELETE /leagues/:id/membership` | Leaves the league. The last member out deletes it |

## Firestore

| Document | Holds |
| --- | --- |
| `schedule/current` | The season, its weekends and games, as one JSON string to keep reads low |
| `users/{uid}` | `name` |
| `leagues/{code}` | `name`, `ownerId`, `memberIds`, `members.{uid}.name` and `.joinedAt` |
| `entries/{code}_{uid}_{season}` | `picks.{gameId}`: the team picked |
