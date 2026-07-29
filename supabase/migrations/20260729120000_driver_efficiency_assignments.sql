create table if not exists internal.driver_ride_assignments (
  id uuid primary key default extensions.gen_random_uuid(),
  ride_id text not null,
  driver_id text not null,
  driver_name text,
  driver_phone text,
  vehicle_info text,
  ride_type text not null default 'private',
  schedule_type text not null default 'on_demand',
  accepted_at bigint not null,
  outcome text not null default 'active' check (outcome in (
    'active',
    'completed',
    'driver_cancelled',
    'cancelled_other',
    'missed',
    'historical_unknown'
  )),
  completed_at bigint,
  driver_cancelled_at bigint,
  terminal_at bigint,
  source text not null default 'live' check (source in ('live', 'backfill')),
  created_at bigint not null,
  updated_at bigint not null,
  unique (ride_id, driver_id, accepted_at)
);

create index if not exists driver_ride_assignments_accepted_idx
  on internal.driver_ride_assignments(accepted_at desc, driver_id);

create index if not exists driver_ride_assignments_driver_accepted_idx
  on internal.driver_ride_assignments(driver_id, accepted_at desc);

create index if not exists driver_ride_assignments_outcome_accepted_idx
  on internal.driver_ride_assignments(outcome, accepted_at desc);

create unique index if not exists driver_ride_assignments_open_ride_idx
  on internal.driver_ride_assignments(ride_id)
  where outcome = 'active';

create table if not exists internal.driver_efficiency_metadata (
  singleton boolean primary key default true check (singleton),
  tracking_complete_from bigint not null,
  updated_at bigint not null
);

insert into internal.driver_efficiency_metadata (
  singleton,
  tracking_complete_from,
  updated_at
) values (
  true,
  (extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint,
  (extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint
)
on conflict (singleton) do nothing;

create or replace function internal.capture_driver_assignment_transition()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transition_at bigint;
begin
  v_transition_at := coalesce(new.updated_at, old.updated_at);

  if new.status = 'accepted'
     and new.driver_id is not null
     and (
       tg_op = 'INSERT'
       or old.status is distinct from 'accepted'
       or old.driver_id is distinct from new.driver_id
     ) then
    insert into internal.driver_ride_assignments (
      ride_id,
      driver_id,
      driver_name,
      driver_phone,
      vehicle_info,
      ride_type,
      schedule_type,
      accepted_at,
      outcome,
      source,
      created_at,
      updated_at
    ) values (
      new.id,
      new.driver_id,
      new.driver_name,
      new.driver_phone,
      new.vehicle_info,
      coalesce(new.ride_type, 'private'),
      coalesce(new.schedule_type, 'on_demand'),
      v_transition_at,
      'active',
      'live',
      v_transition_at,
      v_transition_at
    )
    on conflict do nothing;
  end if;

  if tg_op = 'UPDATE'
     and old.driver_id is not null
     and new.status = 'completed'
     and old.status in ('accepted', 'picked_up', 'in_progress') then
    update internal.driver_ride_assignments
       set outcome = 'completed',
           completed_at = coalesce(new.completed_at, v_transition_at),
           terminal_at = coalesce(new.completed_at, v_transition_at),
           updated_at = v_transition_at
     where ride_id = new.id
       and driver_id = old.driver_id
       and outcome = 'active';
  elsif tg_op = 'UPDATE'
     and old.status = 'accepted'
     and old.driver_id is not null
     and new.status = 'waiting'
     and new.driver_id is null then
    update internal.driver_ride_assignments
       set outcome = 'driver_cancelled',
           driver_cancelled_at = v_transition_at,
           terminal_at = v_transition_at,
           updated_at = v_transition_at
     where ride_id = new.id
       and driver_id = old.driver_id
       and outcome = 'active';
  elsif tg_op = 'UPDATE'
     and old.driver_id is not null
     and new.status = 'cancelled'
     and old.status in ('accepted', 'picked_up', 'in_progress') then
    update internal.driver_ride_assignments
       set outcome = 'cancelled_other',
           terminal_at = coalesce(new.cancelled_at, v_transition_at),
           updated_at = v_transition_at
     where ride_id = new.id
       and driver_id = old.driver_id
       and outcome = 'active';
  elsif tg_op = 'UPDATE'
     and old.driver_id is not null
     and new.status = 'missed'
     and old.status in ('accepted', 'picked_up', 'in_progress') then
    update internal.driver_ride_assignments
       set outcome = 'missed',
           terminal_at = v_transition_at,
           updated_at = v_transition_at
     where ride_id = new.id
       and driver_id = old.driver_id
       and outcome = 'active';
  end if;

  return new;
end;
$$;

revoke all on function internal.capture_driver_assignment_transition()
  from public, anon, authenticated;

drop trigger if exists capture_driver_assignment_transition on public.rides;
create trigger capture_driver_assignment_transition
after insert or update of
  status,
  driver_id,
  driver_name,
  driver_phone,
  vehicle_info,
  updated_at,
  completed_at,
  cancelled_at
on public.rides
for each row
execute function internal.capture_driver_assignment_transition();

create or replace function api.get_driver_efficiency_summary(
  p_from bigint,
  p_to bigint
) returns table (
  accepted_count bigint,
  completed_count bigint,
  driver_cancellation_count bigint,
  tracking_complete_from bigint
)
language sql
security definer
set search_path = ''
as $$
  select
    count(*)::bigint as accepted_count,
    count(*) filter (where a.outcome = 'completed')::bigint as completed_count,
    count(*) filter (where a.outcome = 'driver_cancelled')::bigint
      as driver_cancellation_count,
    (
      select m.tracking_complete_from
      from internal.driver_efficiency_metadata as m
      where m.singleton = true
    ) as tracking_complete_from
  from internal.driver_ride_assignments as a
  where a.accepted_at >= p_from
    and a.accepted_at < p_to;
$$;

create or replace function api.list_driver_efficiency_metrics(
  p_driver_ids text[],
  p_from bigint,
  p_to bigint
) returns table (
  driver_id text,
  accepted_count bigint,
  completed_count bigint,
  driver_cancellation_count bigint
)
language sql
security definer
set search_path = ''
as $$
  select
    a.driver_id,
    count(*)::bigint as accepted_count,
    count(*) filter (where a.outcome = 'completed')::bigint as completed_count,
    count(*) filter (where a.outcome = 'driver_cancelled')::bigint
      as driver_cancellation_count
  from internal.driver_ride_assignments as a
  where a.driver_id = any(p_driver_ids)
    and a.accepted_at >= p_from
    and a.accepted_at < p_to
  group by a.driver_id;
$$;

revoke all on table internal.driver_ride_assignments from public, anon, authenticated;
revoke all on table internal.driver_efficiency_metadata from public, anon, authenticated;
revoke all on function api.get_driver_efficiency_summary(bigint, bigint)
  from public, anon, authenticated;
revoke all on function api.list_driver_efficiency_metrics(text[], bigint, bigint)
  from public, anon, authenticated;

grant execute on function api.get_driver_efficiency_summary(bigint, bigint)
  to service_role;
grant execute on function api.list_driver_efficiency_metrics(text[], bigint, bigint)
  to service_role;
