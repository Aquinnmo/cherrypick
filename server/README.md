# Cherrypick API

A Cloudflare Worker with a D1 database. It checks the Firebase sign-in token on every request,
enforces the game's rules, and copies the NHL schedule and results into the database every
minute. It is built to fit Cloudflare's free plan.

Firebase is used for sign-in only. The Worker checks tokens against Google's public keys, so it
needs no Firebase secret.

## Deploy

You need Node 22 or later and a Cloudflare account.

1. In the [Firebase console](https://console.firebase.google.com/project/cherrypick-6/authentication/providers),
   check that email/password sign-in is on.
2. Create the database, and put the `database_id` it prints in `wrangler.jsonc`. The id isn't a secret.

   ```bash
   cd server
   npm ci
   npx wrangler login
   npx wrangler d1 create cherrypick
   ```
3. Deploy. This creates or updates the tables, then prints the API's address.

   ```bash
   npm run deploy
   ```
4. Put the address in `API_BASE_URL` in `composeApp/src/commonMain/kotlin/com/example/cherrypick/Api.kt`.

The first schedule takes about 15 minutes to load, starting with the coming weekend.

## Run it locally

```bash
npm ci
npm run dev   # http://localhost:8787, with a local database
curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"   # loads two weekends, repeat for more
```

Set `API_BASE_URL` to `http://10.0.2.2:8787` to use it from the Android emulator. Sign-in still
goes to the real Firebase project.

`npm test` runs the tests against Cloudflare's local D1. `npm run typecheck` checks types.

## Game rules

- Regular season games on Fridays, Saturdays and Sundays count, by the date the NHL lists them under.
- Picks are made separately in each league, and lock when the game starts.
- 1 point per correct pick, plus 3 for getting every game in a week right. Overtime and
  shootout wins count like any other.
- A missed pick scores nothing. It isn't a loss, but it rules out a perfect week.
- Postponed games don't count. One that moves to another weekend keeps its pick there.
- Ties go to more correct picks, then fewer wrong ones, then share the place.
- Anyone can create a league and invite others with its 6-character code. Up to 30 members
  a league and 10 leagues a player. The last member to leave closes the league.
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

## Database

The tables are in [`migrations`](./migrations). Change them by adding a new file there, never by
editing one that has been deployed.

D1's free plan allows 5 million rows read and 100,000 written a day. To stay well inside that, a
player's picks for a season are one row per league, and the whole schedule is a single row.
