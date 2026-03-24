# UniRide Supabase Migration (Backend Storage)

This repo supports two backend storage modes:

- `sqlite` (rollback / local dev)
- `supabase` (Postgres on Supabase)

The REST API routes and JSON payloads stay the same across both modes.

## 1) Create Supabase project

Create a new Supabase project and keep these values:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (server-only, never in Flutter)

## 2) Apply the schema

Run the SQL in:

- `server/supabase_schema.sql`

This creates the required tables:

- `rides`
- `pickup_points` (custom long-press saved points)
- `user_fcm_tokens` (FCM tokens per user)
- `driver_locations` (driver GPS + online/offline availability)

## 3) Configure the backend to use Supabase

Set Render environment variables:

- `UNIRIDE_STORAGE=supabase`
- `SUPABASE_URL=...`
- `SUPABASE_SERVICE_ROLE_KEY=...`

Firebase Admin is still used for:

- verifying Firebase Auth ID tokens
- sending FCM notifications

So keep your Firebase Admin credentials configuration as-is.

## 4) Rollback switch (temporary)

To revert to SQLite without code changes:

- `UNIRIDE_STORAGE=sqlite`

Optional SQLite path:

- `UNIRIDE_DB_PATH=/path/to/uniride.db`

## 5) End-to-end smoke test checklist

Use your existing mobile flows to validate:

- Student creates ride (`POST /ride-requests`) -> returns `201`
- Driver posts GPS (`POST /driver-location`) -> returns `200`
- New ride request notification is sent to nearby *online* drivers (FCM)
- Driver fetches offers (`GET /available-rides?lat=...&lng=...`) -> sees ride
- Driver accepts (`POST /accept-ride`) -> student receives acceptance (FCM)
- Student status refresh (`GET /ride-status/:rideId`) -> shows driver info + fare (after acceptance)
- Pickup points create + list (`POST/GET /pickup-points`)
- Driver toggles OFFLINE -> `available=false` is sent once and driver stops receiving new request notifications
