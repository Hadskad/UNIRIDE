revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all routines in schema public from anon, authenticated;

alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on routines from anon, authenticated;

grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant all on all routines in schema public to service_role;

alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant all on routines to service_role;

grant usage on schema realtime to authenticated, service_role;
grant select, insert on realtime.messages to authenticated, service_role;
revoke all on realtime.messages from anon;

alter table realtime.messages enable row level security;

create or replace function public.uniride_driver_offers_topic_uid(
  p_topic text
) returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_topic is null then null
    when pg_catalog.split_part(p_topic, ':', 1) <> 'driver' then null
    when pg_catalog.split_part(p_topic, ':', 2) = '' then null
    when pg_catalog.split_part(p_topic, ':', 3) <> 'offers' then null
    when pg_catalog.split_part(p_topic, ':', 4) <> '' then null
    else pg_catalog.split_part(p_topic, ':', 2)
  end;
$$;

create or replace function public.uniride_ride_state_topic_ride_id(
  p_topic text
) returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_topic is null then null
    when pg_catalog.split_part(p_topic, ':', 1) <> 'ride' then null
    when pg_catalog.split_part(p_topic, ':', 2) = '' then null
    when pg_catalog.split_part(p_topic, ':', 3) <> 'state' then null
    when pg_catalog.split_part(p_topic, ':', 4) <> '' then null
    else pg_catalog.split_part(p_topic, ':', 2)
  end;
$$;

create or replace function public.authorize_uniride_realtime_read(
  p_topic text
) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with caller as (
    select
      auth.jwt() ->> 'sub' as uid,
      auth.jwt() ->> 'app_role' as app_role,
      public.uniride_driver_offers_topic_uid(p_topic) as driver_topic_uid,
      public.uniride_ride_state_topic_ride_id(p_topic) as ride_topic_ride_id
  )
  select case
    when caller.uid is null then false
    when caller.driver_topic_uid is not null then
      caller.app_role = 'rider' and caller.driver_topic_uid = caller.uid
    when caller.ride_topic_ride_id is not null then
      exists (
        select 1
          from public.rides as rides
         where rides.id = caller.ride_topic_ride_id
           and (
             rides.student_id = caller.uid
             or rides.driver_id = caller.uid
           )
      )
    else false
  end
  from caller;
$$;

revoke all on function public.uniride_driver_offers_topic_uid(text) from public, anon, authenticated;
revoke all on function public.uniride_ride_state_topic_ride_id(text) from public, anon, authenticated;
revoke all on function public.authorize_uniride_realtime_read(text) from public, anon;

grant execute on function public.authorize_uniride_realtime_read(text) to authenticated, service_role;
grant execute on function public.uniride_driver_offers_topic_uid(text) to service_role;
grant execute on function public.uniride_ride_state_topic_ride_id(text) to service_role;

drop policy if exists "uniride_broadcast_read_base" on realtime.messages;
create policy "uniride_broadcast_read_base"
on realtime.messages
for select
to authenticated
using (
  realtime.messages.extension = 'broadcast'
);

drop policy if exists "uniride_broadcast_read_authz" on realtime.messages;
create policy "uniride_broadcast_read_authz"
on realtime.messages
as restrictive
for select
to authenticated
using (
  realtime.messages.extension = 'broadcast'
  and (select public.authorize_uniride_realtime_read(realtime.topic())) is true
);

drop policy if exists "uniride_broadcast_publish_denied" on realtime.messages;
create policy "uniride_broadcast_publish_denied"
on realtime.messages
as restrictive
for insert
to authenticated
with check (false);
