# Hevy to Intervals.icu

A browser tool for converting Hevy workouts into Intervals.icu manual activities. CSV Feed imports a Hevy workout export, while API Feed fetches workouts from Hevy and connects directly to Intervals.icu with OAuth 2.0 PKCE.

The app does not upload FIT, TCX, GPX, or other activity files.

## Features

- Runs in the browser; API Feed bundles a small OAuth client library at build time.
- Supports CSV import and direct Hevy API access.
- Generates stable SHA-256 IDs and `external_id` values.
- Creates a grouped exercise description for each workout.
- Calculates kilograms lifted from `weight_kg × reps`.
- Downloads generated manual activities as JSON.
- Lets you select workouts before uploading them to Intervals.icu.

## Run locally

Build the API Feed's OAuth bundle, then serve the web root with a static HTTP server:

```sh
npm ci
npm run build
./serve.sh
```

In Flatpak VS Code, use `flatpak-spawn --host npm` for npm commands because the host's Node/npm are not on the sandbox PATH. The test scripts automatically use `flatpak-spawn --host node` when Node is unavailable inside the sandbox.

The launcher binds only to localhost. Localhost HTTP is treated as a secure context by browsers, so HTTPS certificates are not needed. Open `http://127.0.0.1:4173` and choose the CSV or API version. The API Feed OAuth client ID and redirect URI must also be configured in Intervals.icu for local testing.

## CSV Feed

CSV Feed is under `wwwroot/csvfeed/`. Select a Hevy workout export, convert it, then choose which activities to upload. See [CSV format](#csv-format) for required columns.

## API Feed

API Feed is under `wwwroot/apifeed/`. Enter a Hevy API key to fetch workouts and connect an Intervals.icu account to upload or delete selected workouts. Workouts are fetched 10 at a time; selections apply to the current page only. The browser calls both services directly; no Functions API or token database is deployed.

### Configure Intervals.icu OAuth

Before connecting users:

1. Register an Intervals.icu OAuth app at [intervals.icu/oauth/apply](https://intervals.icu/oauth/apply) and get it approved.
2. Set the app up as a **public client**, enable PKCE (S256), and register the exact production redirect URIs `https://<your-site-origin>/apifeed/` and `https://<your-site-origin>/csvfeed/`. For local testing, also register `http://127.0.0.1:4173/apifeed/` and `http://127.0.0.1:4173/csvfeed/`.
3. Copy the OAuth **client ID** into the `intervals-oauth-client-id` meta tag in both `wwwroot/apifeed/index.html` and `wwwroot/csvfeed/index.html`. The client ID is public; do not add a client secret to frontend code.

The OAuth access token is kept in `sessionStorage` for the current tab: it survives refreshes, but a new tab must connect again. Both feeds use the same token storage, so navigating between them in the same tab keeps the connection. The token is accessible to scripts running on the app origin, so XSS or compromised page dependencies could expose it. The app asks only for `ACTIVITY:WRITE` and clears the token if Intervals.icu reports it as invalid.

The host/browser must allow direct requests to Intervals.icu. The API Feed uses the OAuth token endpoint and API CORS; if a browser reports a CORS error, check the deployed origin and provider support.

Run the API-version checks with:

```sh
npm ci
npm run build
./tests/apifeed/test.sh
```

The API Feed test script checks JavaScript syntax with Node and runs app contract tests with Python 3. These checks do not contact either API.

## CSV format

The source CSV must contain:

- `title`
- `start_time`
- `end_time`
- `exercise_title`
- `weight_kg`
- `reps`

A synthetic example is included at `examples/hevy-export.csv`.

Run the CSV-version checks with:

```sh
./tests/csvfeed/test.sh
```

The script uses Node for an optional JavaScript syntax check when available, then runs the CSV app contract tests with Python 3. These checks do not contact Intervals.icu.

## Conversion behavior

- ID and `external_id`: SHA-256 of `title + start_time + end_time`.
- Name: source `title`.
- Description: exercises in source order, with repeated set combinations compacted.
- Kilograms lifted: sum of `weight_kg × reps` for each workout.
- Start date: parsed using the selected timezone.
- Activity type: `WeightTraining`.
- Source: `MANUAL`.

CSV timestamps do not include timezone information. Confirm the timezone before conversion.

## API

The bulk endpoint is:

```text
POST https://intervals.icu/api/v1/athlete/0/activities/manual/bulk
```

Athlete ID `0` uses the athlete associated with the OAuth bearer token.

The API Feed uses Intervals.icu OAuth authorization-code flow with PKCE and requests only `ACTIVITY:WRITE`. It uses [`oauth4webapi`](https://github.com/panva/oauth4webapi) for OAuth protocol processing and sends the tab's bearer token directly to Intervals.icu. Users can disconnect from the API Feed, which revokes the grant at Intervals.icu.

Intervals.icu API requests are queued to stay at or below 10 calls per second per IP address. A 429 response is retried up to three times using its `Retry-After` header (or a one-second fallback), so daily and rolling 15-minute limits are not bypassed by the browser client.

The workflow builds the browser bundle using exact dependency versions in `package.json` and `package-lock.json`. The lockfile records SHA-512 integrity hashes, which `npm ci` verifies against downloaded package tarballs. A separate workflow step checks npm for a newer `oauth4webapi` version and emits a warning without blocking the build if an update is available or the registry cannot be reached.

## API specification

`schema.json` is the Intervals.icu OpenAPI 3.0.1 specification from `https://intervals.icu/api/v1/docs`.

Future payload and endpoint changes should be based on:

- `paths` for endpoints and HTTP methods.
- `components.schemas.Activity` for manual activity fields.
- `components.securitySchemes.AccessToken` for OAuth bearer authentication.
- `components.schemas.Activity.source` and other enum definitions.

Refresh it with:

```sh
curl -fsSL https://intervals.icu/api/v1/docs -o schema.json
```

## Privacy

Do not commit personal CSV exports, API keys, generated JSON, or other athlete data. The repository ignores `data/` and generated export files.

See [CONTRIBUTING.md](CONTRIBUTING.md) for development guidance.
