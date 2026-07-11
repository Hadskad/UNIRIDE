create schema if not exists extensions;

create extension if not exists postgis with schema extensions;

do $$
begin
  if not exists (
    select 1
      from pg_catalog.pg_type as t
      join pg_catalog.pg_namespace as n
        on n.oid = t.typnamespace
     where n.nspname = 'extensions'
       and t.typname = 'geography'
  ) then
    raise exception 'PostGIS geography type was not installed in the extensions schema';
  end if;
end;
$$;

alter table public.driver_locations
  add column if not exists location_geog extensions.geography(Point, 4326);

do $$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conname = 'driver_locations_lat_range_chk'
       and conrelid = 'public.driver_locations'::regclass
  ) then
    alter table public.driver_locations
      add constraint driver_locations_lat_range_chk
      check (lat >= '-90'::double precision and lat <= '90'::double precision)
      not valid;
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conname = 'driver_locations_lng_range_chk'
       and conrelid = 'public.driver_locations'::regclass
  ) then
    alter table public.driver_locations
      add constraint driver_locations_lng_range_chk
      check (lng >= '-180'::double precision and lng <= '180'::double precision)
      not valid;
  end if;
end;
$$;

alter table public.driver_locations
  validate constraint driver_locations_lat_range_chk;

alter table public.driver_locations
  validate constraint driver_locations_lng_range_chk;

create or replace function internal.set_driver_location_geog()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.location_geog :=
    extensions.ST_SetSRID(extensions.ST_MakePoint(new.lng, new.lat), 4326)::extensions.geography;
  return new;
end;
$$;

update public.driver_locations
   set location_geog =
     extensions.ST_SetSRID(extensions.ST_MakePoint(lng, lat), 4326)::extensions.geography
 where location_geog is null;

drop trigger if exists set_driver_location_geog on public.driver_locations;

create trigger set_driver_location_geog
before insert or update of lat, lng
on public.driver_locations
for each row
execute function internal.set_driver_location_geog();

create index if not exists driver_locations_location_geog_gix
  on public.driver_locations
  using gist (location_geog);

-- Existing migration 20260428183000_stage3_hybrid_foundation.sql already
-- provides the production equivalent of the proposed available/fresh index:
-- public.driver_locations_available_updated_idx on (available, updated_at desc).
