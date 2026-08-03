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
  audience text,
  updated_at bigint not null,
  constraint user_fcm_tokens_audience_chk
    check (audience is null or audience in ('student', 'rider'))
);

create index if not exists user_fcm_tokens_uid_idx on public.user_fcm_tokens(uid);
create index if not exists user_fcm_tokens_audience_updated_idx
  on public.user_fcm_tokens(audience, updated_at desc);

create table if not exists internal.campaign_notification_runs (
  id uuid primary key default extensions.gen_random_uuid(),
  campaign_key text not null,
  slot text not null,
  local_date text not null,
  status text not null default 'pending' check (
    status in ('pending', 'processing', 'completed', 'failed')
  ),
  due_at bigint not null,
  expires_at bigint,
  locked_at bigint,
  locked_by text,
  scanned_count integer not null default 0,
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  last_error text,
  completed_at bigint,
  created_at bigint not null,
  updated_at bigint not null,
  unique (campaign_key, slot, local_date)
);

create index if not exists campaign_notification_runs_status_due_idx
  on internal.campaign_notification_runs(status, due_at);

create index if not exists campaign_notification_runs_locked_idx
  on internal.campaign_notification_runs(locked_at)
  where status = 'processing';

create table if not exists internal.campaign_notification_deliveries (
  run_id uuid not null references internal.campaign_notification_runs(id) on delete cascade,
  uid text not null,
  token_hash text not null,
  status text not null check (status in ('sent', 'failed', 'permanent_failed')),
  error_code text,
  error_message text,
  sent_at bigint,
  updated_at bigint not null,
  primary key (run_id, token_hash)
);

create index if not exists campaign_notification_deliveries_run_status_idx
  on internal.campaign_notification_deliveries(run_id, status);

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
create or replace function api.upsert_campaign_notification_run(
  p_campaign_key text,
  p_slot text,
  p_local_date text,
  p_due_at bigint,
  p_expires_at bigint,
  p_now bigint
)
returns setof internal.campaign_notification_runs
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into internal.campaign_notification_runs (
    campaign_key,
    slot,
    local_date,
    due_at,
    expires_at,
    created_at,
    updated_at
  )
  values (
    p_campaign_key,
    p_slot,
    p_local_date,
    p_due_at,
    p_expires_at,
    p_now,
    p_now
  )
  on conflict (campaign_key, slot, local_date) do update
  set due_at = excluded.due_at,
      expires_at = excluded.expires_at,
      updated_at = excluded.updated_at
  where internal.campaign_notification_runs.status <> 'completed';

  return query
  select *
  from internal.campaign_notification_runs
  where campaign_key = p_campaign_key
    and slot = p_slot
    and local_date = p_local_date
  limit 1;
end;
$$;

create or replace function api.claim_campaign_notification_run(
  p_run_id uuid,
  p_worker_id text,
  p_now bigint,
  p_processing_lease_ms bigint
)
returns setof internal.campaign_notification_runs
language plpgsql
security invoker
set search_path = ''
as $$
begin
  return query
  update internal.campaign_notification_runs
  set status = 'processing',
      locked_at = p_now,
      locked_by = p_worker_id,
      updated_at = p_now
  where id = p_run_id
    and (
      status in ('pending', 'failed')
      or (
        status = 'processing'
        and locked_at is not null
        and locked_at <= p_now - greatest(10000, coalesce(p_processing_lease_ms, 600000))
      )
    )
  returning *;
end;
$$;

create or replace function api.complete_campaign_notification_run(
  p_run_id uuid,
  p_worker_id text,
  p_now bigint,
  p_scanned_count integer,
  p_sent_count integer,
  p_failed_count integer
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_updated_id uuid;
begin
  update internal.campaign_notification_runs
  set status = 'completed',
      scanned_count = coalesce(p_scanned_count, 0),
      sent_count = coalesce(p_sent_count, 0),
      failed_count = coalesce(p_failed_count, 0),
      completed_at = p_now,
      updated_at = p_now
  where id = p_run_id
    and locked_by = p_worker_id
    and status = 'processing'
  returning id into v_updated_id;

  return jsonb_build_object('ok', v_updated_id is not null, 'runId', p_run_id);
end;
$$;

create or replace function api.fail_campaign_notification_run(
  p_run_id uuid,
  p_worker_id text,
  p_now bigint,
  p_error text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_updated_id uuid;
begin
  update internal.campaign_notification_runs
  set status = 'failed',
      last_error = left(coalesce(p_error, ''), 2000),
      updated_at = p_now
  where id = p_run_id
    and locked_by = p_worker_id
    and status = 'processing'
  returning id into v_updated_id;

  return jsonb_build_object('ok', v_updated_id is not null, 'runId', p_run_id);
end;
$$;

create or replace function api.list_sent_campaign_delivery_token_hashes(
  p_run_id uuid,
  p_token_hashes text[]
)
returns table(token_hash text)
language sql
security invoker
set search_path = ''
as $$
  select d.token_hash
  from internal.campaign_notification_deliveries d
  where d.run_id = p_run_id
    and d.status = 'sent'
    and d.token_hash = any(coalesce(p_token_hashes, '{}'::text[]));
$$;

create or replace function api.upsert_campaign_notification_deliveries(
  p_deliveries jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  if jsonb_typeof(coalesce(p_deliveries, '[]'::jsonb)) <> 'array' then
    raise exception 'p_deliveries must be a JSON array';
  end if;

  insert into internal.campaign_notification_deliveries (
    run_id,
    uid,
    token_hash,
    status,
    error_code,
    error_message,
    sent_at,
    updated_at
  )
  select
    item.run_id,
    item.uid,
    item.token_hash,
    item.status,
    item.error_code,
    item.error_message,
    item.sent_at,
    item.updated_at
  from jsonb_to_recordset(coalesce(p_deliveries, '[]'::jsonb)) as item(
    run_id uuid,
    uid text,
    token_hash text,
    status text,
    error_code text,
    error_message text,
    sent_at bigint,
    updated_at bigint
  )
  where item.run_id is not null
    and item.uid is not null
    and item.token_hash is not null
    and item.status in ('sent', 'failed', 'permanent_failed')
  on conflict (run_id, token_hash) do update
  set uid = excluded.uid,
      status = excluded.status,
      error_code = excluded.error_code,
      error_message = excluded.error_message,
      sent_at = excluded.sent_at,
      updated_at = excluded.updated_at;

  get diagnostics v_count = row_count;
  return jsonb_build_object('ok', true, 'count', v_count);
end;
$$;

revoke execute on function api.upsert_campaign_notification_run(text, text, text, bigint, bigint, bigint) from public, anon, authenticated;
revoke execute on function api.claim_campaign_notification_run(uuid, text, bigint, bigint) from public, anon, authenticated;
revoke execute on function api.complete_campaign_notification_run(uuid, text, bigint, integer, integer, integer) from public, anon, authenticated;
revoke execute on function api.fail_campaign_notification_run(uuid, text, bigint, text) from public, anon, authenticated;
revoke execute on function api.list_sent_campaign_delivery_token_hashes(uuid, text[]) from public, anon, authenticated;
revoke execute on function api.upsert_campaign_notification_deliveries(jsonb) from public, anon, authenticated;
grant execute on function api.upsert_campaign_notification_run(text, text, text, bigint, bigint, bigint) to service_role;
grant execute on function api.claim_campaign_notification_run(uuid, text, bigint, bigint) to service_role;
grant execute on function api.complete_campaign_notification_run(uuid, text, bigint, integer, integer, integer) to service_role;
grant execute on function api.fail_campaign_notification_run(uuid, text, bigint, text) to service_role;
grant execute on function api.list_sent_campaign_delivery_token_hashes(uuid, text[]) to service_role;
grant execute on function api.upsert_campaign_notification_deliveries(jsonb) to service_role;
