begin;

select extensions.plan(10);

select extensions.ok(
  exists (
    select 1
      from pg_catalog.pg_attribute as a
      join pg_catalog.pg_class as c
        on c.oid = a.attrelid
      join pg_catalog.pg_namespace as n
        on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'rides'
       and a.attname = 'pickup_geog'
       and not a.attisdropped
       and pg_catalog.format_type(a.atttypid, a.atttypmod) = 'geography(Point,4326)'
  ),
  'rides.pickup_geog is geography(Point,4326)'
);

select extensions.ok(
  to_regclass('public.rides_waiting_pickup_geog_gix') is not null,
  'rides waiting pickup_geog GiST index exists'
);

select extensions.ok(
  exists (
    select 1
      from pg_catalog.pg_constraint
     where conname = 'rides_pickup_lat_range_chk'
       and conrelid = 'public.rides'::regclass
       and convalidated
  ),
  'rides pickup latitude range constraint is validated'
);

select extensions.ok(
  exists (
    select 1
      from pg_catalog.pg_constraint
     where conname = 'rides_pickup_lng_range_chk'
       and conrelid = 'public.rides'::regclass
       and convalidated
  ),
  'rides pickup longitude range constraint is validated'
);

select extensions.ok(
  exists (
    select 1
      from pg_catalog.pg_trigger
     where tgrelid = 'public.rides'::regclass
       and tgname = 'set_ride_pickup_geog'
       and not tgisinternal
  ),
  'rides pickup_geog trigger exists'
);

select extensions.ok(
  (api.create_ride_request(
    'ride_postgis_pickup_rpc',
    'female_hostel',
    'Female Hostel',
    11.855,
    13.152,
    'library',
    11.86,
    13.16,
    'Library',
    'student_postgis_pickup_rpc',
    'Ada',
    '+2348000000000',
    null,
    1000,
    1000,
    1000,
    13000,
    25000
  )->>'ok')::boolean,
  'api.create_ride_request succeeds with pickup geography'
);

select extensions.ok(
  pickup_geog is not null,
  'api.create_ride_request writes pickup_geog'
)
from public.rides
where id = 'ride_postgis_pickup_rpc';

select extensions.ok(
  extensions.ST_DWithin(
    pickup_geog,
    extensions.ST_SetSRID(extensions.ST_MakePoint(13.152, 11.855), 4326)::extensions.geography,
    1
  ),
  'ride pickup geography is built from pickup_lng/pickup_lat'
)
from public.rides
where id = 'ride_postgis_pickup_rpc';

insert into public.rides (
  id,
  pickup_name,
  pickup_lat,
  pickup_lng,
  dest_lat,
  dest_lng,
  destination_name,
  status,
  created_at,
  updated_at
) values (
  'ride_postgis_pickup_trigger',
  'Female Hostel',
  11.855,
  13.152,
  11.86,
  13.16,
  'Library',
  'waiting',
  2000,
  2000
);

select extensions.ok(
  pickup_geog is not null,
  'direct ride insert populates pickup_geog through trigger'
)
from public.rides
where id = 'ride_postgis_pickup_trigger';

update public.rides
   set pickup_lat = 11.856,
       pickup_lng = 13.153,
       updated_at = 3000
 where id = 'ride_postgis_pickup_trigger';

select extensions.ok(
  extensions.ST_DWithin(
    pickup_geog,
    extensions.ST_SetSRID(extensions.ST_MakePoint(13.153, 11.856), 4326)::extensions.geography,
    1
  ),
  'ride pickup update refreshes pickup_geog'
)
from public.rides
where id = 'ride_postgis_pickup_trigger';

select * from extensions.finish();

rollback;
