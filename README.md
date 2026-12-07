# Hevy to Intervals.icu

A browser tool for converting Hevy workouts into Intervals.icu manual activities. CSV Feed imports a Hevy workout export, while API Feed fetches workouts directly from Hevy and uses an Azure Functions backend for Intervals.icu OAuth and API requests.

The app does not upload FIT, TCX, GPX, or other activity files.

## Features

- CSV Feed runs entirely in the browser.
- Supports CSV import and direct Hevy API access.
- Generates stable SHA-256 IDs and `external_id` values.
- Creates a grouped exercise description for each workout.
- Calculates kilograms lifted from `weight_kg × reps`.
- Downloads generated manual activities as JSON.
- Lets you select workouts before uploading them to Intervals.icu.

## Run locally

Open `wwwroot/index.html` in a modern browser, or serve the web root with a static HTTP server:

```sh
python3 -m http.server 4173 --directory wwwroot
```

Then open `http://127.0.0.1:4173` and choose the CSV or API version.

Both versions can also be opened directly from `wwwroot/csvfeed/` and `wwwroot/apifeed/`. The API Feed's Hevy fetch works locally, but its Intervals.icu connection requires the Azure Functions API.

## CSV Feed

CSV Feed is under `wwwroot/csvfeed/`. Select a Hevy workout export, convert it, then choose which activities to upload. See [CSV format](#csv-format) for required columns.

## API Feed

API Feed is under `wwwroot/apifeed/`. Enter a Hevy API key to fetch workouts and connect an Intervals.icu account to upload or delete selected workouts. Workouts are fetched 10 at a time; selections apply to the current page only. Intervals.icu calls are made by Azure Functions, so the browser only needs to reach Hevy.

### Configure the Azure Functions API

The Static Web Apps deployment builds the Functions project in `api/`. Before connecting users:

1. Register an Intervals.icu OAuth app at [intervals.icu/oauth/apply](https://intervals.icu/oauth/apply), get it approved, and register the exact redirect URI `https://<your-site-origin>/api/intervals/callback`. Enable PKCE (S256) for the app.
2. Create an Azure Storage account with Table Storage enabled.
3. Add these application settings to the Static Web App. Keep them out of source control:

   | Setting | Value |
   | --- | --- |
   | `APP_ORIGIN` | The site origin only, e.g. `https://example.azurestaticapps.net` |
   | `INTERVALS_CLIENT_ID` | OAuth client ID from Intervals.icu |
   | `INTERVALS_CLIENT_SECRET` | OAuth client secret from Intervals.icu |
   | `INTERVALS_REDIRECT_URI` | `<APP_ORIGIN>/api/intervals/callback` |
   | `INTERVALS_STORAGE_CONNECTION_STRING` | Azure Storage connection string with Table Storage access |
   | `INTERVALS_TOKEN_ENCRYPTION_KEY` | Base64-encoded random 32-byte key, e.g. output from `openssl rand -base64 32` |

The Function creates the `IntervalsOAuthSessions` table on first use. Access tokens and temporary PKCE verifiers are encrypted before storage. Keep the encryption key stable; rotating it requires users to reconnect. Each browser gets its own HttpOnly session cookie; this is a per-browser connection, not an account that syncs across devices.

For local Functions development, install the dependencies in `api/` and use an untracked `api/local.settings.json` with the same settings. The frontend’s static-only local server does not provide the Functions API.

Run the API-version checks with:

```sh
./tests/apifeed/test.sh
```

The script uses Node for an optional JavaScript syntax check when available, then runs the API app contract tests with Python 3. These checks do not contact either API.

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

The API Feed uses Intervals.icu OAuth authorization-code flow with PKCE and requests only `ACTIVITY:WRITE`. The OAuth client secret stays in Function settings; user access tokens are encrypted in Azure Table Storage and sent to Intervals.icu as bearer tokens. Users can disconnect from the API Feed, which revokes the grant at Intervals.icu.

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
