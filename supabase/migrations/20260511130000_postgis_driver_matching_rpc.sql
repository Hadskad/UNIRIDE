create or replace function api.list_available_drivers_within_radius(
  p_pickup_lat double precision,
  p_pickup_lng double precision,
  p_radius_meters double precision,
  p_since_ms bigint,
  p_limit integer
)
returns table (
  driver_id text,
  distance_meters double precision
)
language sql
stable
security invoker
set search_path = ''
as $$
  with params as (
    select
      extensions.ST_SetSRID(
        extensions.ST_MakePoint(p_pickup_lng, p_pickup_lat),
        4326
      )::extensions.geography as pickup_geog
    where p_pickup_lat between -90 and 90
      and p_pickup_lng between -180 and 180
      and p_radius_meters is not null
      and p_radius_meters > 0
      and p_since_ms is not null
  )
  select
    d.driver_id,
    extensions.ST_Distance(d.location_geog, params.pickup_geog) as distance_meters
  from public.driver_locations as d
  cross join params
  where d.available = true
    and d.updated_at >= p_since_ms
    and d.location_geog is not null
    and extensions.ST_DWithin(d.location_geog, params.pickup_geog, p_radius_meters)
  order by
    distance_meters asc,
    d.updated_at desc,
    d.driver_id asc
  limit greatest(coalesce(p_limit, 1), 1);
$$;

revoke all on function api.list_available_drivers_within_radius(
  double precision,
  double precision,
  double precision,
  bigint,
  integer
) from public, anon, authenticated;

grant execute on function api.list_available_drivers_within_radius(
  double precision,
  double precision,
  double precision,
  bigint,
  integer
) to service_role;
