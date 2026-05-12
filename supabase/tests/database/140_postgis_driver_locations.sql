begin;

select extensions.plan(10);

select extensions.ok(
  exists (
    select 1
      from pg_catalog.pg_extension
     where extname = 'postgis'
  ),
  'postgis extension is installed'
);

select extensions.ok(
  exists (
    select 1
      from pg_catalog.pg_attribute as a
      join pg_catalog.pg_class as c
        on c.oid = a.attrelid
      join pg_catalog.pg_namespace as n
        on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'driver_locations'
       and a.attname = 'location_geog'
       and not a.attisdropped
       and pg_catalog.format_type(a.atttypid, a.atttypmod) = 'geography(Point,4326)'
  ),
  'driver_locations.location_geog is geography(Point,4326)'
);

select extensions.ok(
  to_regclass('public.driver_locations_location_geog_gix') is not null,
  'driver_locations location_geog GiST index exists'
);

select extensions.ok(
  to_regclass('public.driver_locations_available_updated_idx') is not null,
  'driver_locations existing available/fresh index remains available'
);

select extensions.ok(
  exists (
    select 1
      from pg_catalog.pg_constraint
     where conname = 'driver_locations_lat_range_chk'
       and conrelid = 'public.driver_locations'::regclass
       and convalidated
  ),
  'driver_locations latitude range constraint is validated'
);

select extensions.ok(
  exists (
    select 1
      from pg_catalog.pg_constraint
     where conname = 'driver_locations_lng_range_chk'
       and conrelid = 'public.driver_locations'::regclass
       and convalidated
  ),
  'driver_locations longitude range constraint is validated'
);

select extensions.ok(
  exists (
    select 1
      from pg_catalog.pg_trigger
     where tgrelid = 'public.driver_locations'::regclass
       and tgname = 'set_driver_location_geog'
       and not tgisinternal
  ),
  'driver_locations location_geog trigger exists'
);

insert into public.driver_locations (
  driver_id,
  lat,
  lng,
  sampled_at,
  updated_at,
  available
) values (
  'postgis_test_driver',
  11.855,
  13.152,
  1000,
  1000,
  true
);

select extensions.ok(
  location_geog is not null,
  'driver location insert populates location_geog'
)
from public.driver_locations
where driver_id = 'postgis_test_driver';

select extensions.ok(
  extensions.ST_DWithin(
    location_geog,
    extensions.ST_SetSRID(extensions.ST_MakePoint(13.152, 11.855), 4326)::extensions.geography,
    1
  ),
  'driver location geography is built from lng/lat in meters'
)
from public.driver_locations
where driver_id = 'postgis_test_driver';

update public.driver_locations
   set lat = 11.856,
       lng = 13.153,
       updated_at = 2000
 where driver_id = 'postgis_test_driver';

select extensions.ok(
  extensions.ST_DWithin(
    location_geog,
    extensions.ST_SetSRID(extensions.ST_MakePoint(13.153, 11.856), 4326)::extensions.geography,
    1
  ),
  'driver location update refreshes location_geog'
)
from public.driver_locations
where driver_id = 'postgis_test_driver';

select * from extensions.finish();

rollback;
