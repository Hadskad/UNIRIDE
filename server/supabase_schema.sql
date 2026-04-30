-- UniRide Supabase schema (Postgres)
-- This file mirrors the public baseline storage model so API payloads remain unchanged.
-- The authoritative Stage 3 schema, including hybrid internal/api foundations, now
-- lives under supabase/migrations/.
-- Apply the migrations there for the complete database contract.

create table if not exists public.rides (
  id text primary key,
  pickup_id text,
  pickup_name text not null,
  pickup_lat double precision not null,
  pickup_lng double precision not null,
  destination_id text,
  dest_lat double precision not null,
  dest_lng double precision not null,
  destination_name text not null,
  status text not null check (status in (
    'waiting',
    'accepted',
    'picked_up',
    'in_progress',
    'completed',
    'cancelled'
  )),
  student_id text,
  student_name text,
  student_phone text,
  scheduled_time_label text,
  driver_id text,
  driver_name text,
  driver_phone text,
  vehicle_info text,
  driver_to_pickup_meters double precision,
  pickup_to_destination_meters double precision,
  total_meters double precision,
  route_base_fare_naira bigint,
  driver_pickup_surcharge_naira bigint,
  fare_naira bigint,
  fare_message text,
  fare_calculated_at bigint,
  completed_at bigint,
  cancelled_at bigint,
  created_at bigint not null,
  updated_at bigint not null
);

create index if not exists rides_status_idx on public.rides(status);
create index if not exists rides_created_at_idx on public.rides(created_at);
create unique index if not exists rides_active_student_unique_idx
  on public.rides(student_id)
  where student_id is not null
    and status in ('waiting', 'accepted', 'picked_up', 'in_progress');

create table if not exists public.pickup_points (
  id text primary key,
  name text not null,
  lat double precision not null,
  lng double precision not null,
  created_at bigint not null,
  created_by text
);

create index if not exists pickup_points_created_at_idx on public.pickup_points(created_at desc);

create table if not exists public.managed_locations (
  id text primary key,
  name text not null,
  lat double precision not null,
  lng double precision not null,
  enabled boolean not null default true,
  pickup_enabled boolean not null default true,
  destination_enabled boolean not null default true,
  sort_order integer not null default 0,
  updated_at bigint not null
);

create index if not exists managed_locations_enabled_idx on public.managed_locations(enabled);
create index if not exists managed_locations_sort_order_idx on public.managed_locations(sort_order);
create index if not exists managed_locations_updated_at_idx on public.managed_locations(updated_at);

create table if not exists public.route_fares (
  pickup_id text not null,
  destination_id text not null,
  base_fare_naira bigint not null,
  active boolean not null default true,
  updated_at bigint not null,
  primary key (pickup_id, destination_id)
);

create index if not exists route_fares_active_idx on public.route_fares(active);

create table if not exists public.user_fcm_tokens (
  uid text not null,
  token text not null unique,
  platform text,
  updated_at bigint not null
);

create index if not exists user_fcm_tokens_uid_idx on public.user_fcm_tokens(uid);

-- Replaces the in-memory driversById map.
create table if not exists public.driver_locations (
  driver_id text primary key,
  lat double precision not null,
  lng double precision not null,
  sampled_at bigint,
  updated_at bigint not null,
  available boolean not null default true
);

create index if not exists driver_locations_updated_at_idx on public.driver_locations(updated_at);
create index if not exists driver_locations_available_idx on public.driver_locations(available);
create index if not exists driver_locations_sampled_at_idx on public.driver_locations(sampled_at);

create table if not exists public.app_config (
  key text primary key,
  value_text text,
  value_int bigint,
  updated_at bigint not null
);

insert into public.app_config (key, value_int, updated_at)
values ('free_completed_rides_limit', 10, extract(epoch from now())::bigint * 1000)
on conflict (key) do nothing;

insert into public.app_config (key, value_int, updated_at)
values ('billing_monthly_amount_naira', 1000, extract(epoch from now())::bigint * 1000)
on conflict (key) do nothing;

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
