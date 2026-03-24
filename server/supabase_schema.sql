-- UniRide Supabase schema (Postgres)
-- This schema mirrors the current SQLite storage model so API payloads remain unchanged.
-- Apply in Supabase SQL editor (Project > SQL > New query).

create table if not exists public.rides (
  id text primary key,
  pickup_name text not null,
  pickup_lat double precision not null,
  pickup_lng double precision not null,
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
  driver_id text,
  driver_name text,
  driver_phone text,
  vehicle_info text,
  driver_to_pickup_meters double precision,
  pickup_to_destination_meters double precision,
  total_meters double precision,
  fare_naira bigint,
  fare_calculated_at bigint,
  created_at bigint not null,
  updated_at bigint not null
);

create index if not exists rides_status_idx on public.rides(status);
create index if not exists rides_created_at_idx on public.rides(created_at);

create table if not exists public.pickup_points (
  id text primary key,
  name text not null,
  lat double precision not null,
  lng double precision not null,
  created_at bigint not null,
  created_by text
);

create index if not exists pickup_points_created_at_idx on public.pickup_points(created_at desc);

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
  updated_at bigint not null,
  available boolean not null default true
);

create index if not exists driver_locations_updated_at_idx on public.driver_locations(updated_at);
create index if not exists driver_locations_available_idx on public.driver_locations(available);
