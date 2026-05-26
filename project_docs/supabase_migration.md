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
- `app_config` (global backend configuration)
- `user_entitlements` (legacy entitlement records retained until wallet migration cleanup)
- `subscriptions` (legacy Flutterwave subscription records retained until wallet migration cleanup)
- `billing_events` (legacy billing webhook/event audit trail retained until wallet migration cleanup)
- `ride_notifications` (per-ride per-driver notification dedupe state)


## 2.1 Flutterwave legacy webhook

Webhook URL:

- `https://your-api-host/billing/flutterwave-webhook`

For an existing Supabase deployment, apply these schema changes before redeploying the backend:

```sql
alter table public.rides add column if not exists completed_at bigint;
alter table public.rides add column if not exists cancelled_at bigint;

create table if not exists public.app_config (
  key text primary key,
  value_text text,
  value_int bigint,
  updated_at bigint not null
);

create table if not exists public.user_entitlements (
  user_id text primary key,
  free_completed_rides_limit bigint,
  paywall_disabled boolean not null default false,
  updated_at bigint not null
);

create table if not exists public.subscriptions (
  user_id text primary key,
  billing_email text not null,
  status text not null,
  provider text not null default 'flutterwave',
  payment_plan_id bigint,
  flutterwave_subscription_id bigint,
  flutterwave_customer_id bigint,
  last_tx_ref text,
  started_at bigint,
  current_period_end bigint,
  cancelled_at bigint,
  created_at bigint not null,
  updated_at bigint not null
);

create index if not exists subscriptions_status_idx on public.subscriptions(status);
create index if not exists subscriptions_billing_email_idx on public.subscriptions(billing_email);

create table if not exists public.billing_events (
  id text primary key,
  user_id text,
  subscription_user_id text,
  event_type text not null,
  provider text not null default 'flutterwave',
  tx_ref text,
  flutterwave_transaction_id bigint,
  payload_json jsonb not null,
  created_at bigint not null
);

create index if not exists billing_events_created_at_idx on public.billing_events(created_at);
create index if not exists billing_events_tx_ref_idx on public.billing_events(tx_ref);

create table if not exists public.ride_notifications (
  ride_id text not null,
  driver_id text not null,
  last_notified_step bigint not null,
  last_notified_at bigint not null,
  primary key (ride_id, driver_id)
);

create index if not exists ride_notifications_ride_id_idx on public.ride_notifications(ride_id);
```

## 3) Configure the backend to use Supabase

Set Render environment variables:

- `UNIRIDE_STORAGE=supabase`
- `SUPABASE_URL=...`
- `SUPABASE_SERVICE_ROLE_KEY=...`
- `FLW_SECRET_KEY=...`
- `FLW_SECRET_HASH=...`

Optional but recommended:

- `UNIRIDE_PUBLIC_API_BASE_URL=https://your-api-host`
- `MATCH_STEP_METERS=1000`
- `MATCH_MAX_METERS=13000`
- `MATCH_STEP_INTERVAL_MS=25000`
- `NOTIFICATION_SWEEP_INTERVAL_MS=10000`
- `NOTIFICATION_SWEEP_RIDE_LIMIT=100`
- `NOTIFICATION_SWEEP_DRIVER_LIMIT=100`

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
- Scheduled rides store `scheduled_time_label` on `rides` when selected
- Driver posts GPS (`POST /driver-location`) -> returns `200`
- New ride request notification is sent to nearby *online* drivers (FCM)
- Driver fetches offers (`GET /available-rides?lat=...&lng=...`) -> sees ride
- New request notifications expand using the same backend-configured radius schedule as `/available-rides`
- Drivers who come online later within the current eligible radius receive catch-up notifications
- Driver accepts (`POST /accept-ride`) -> student receives acceptance (FCM)
- Student status refresh (`GET /ride-status/:rideId`) -> shows driver info + accepted-ride pricing details (route fare + pickup surcharge, or manual pricing message)
- Pickup points create + list (`POST/GET /pickup-points`)
- Driver toggles OFFLINE -> `available=false` is sent once and driver stops receiving new request notifications
