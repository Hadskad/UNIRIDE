begin;

select extensions.plan(8);

select extensions.ok(
  to_regprocedure(
    'api.list_available_drivers_within_radius(double precision,double precision,double precision,bigint,integer)'
  ) is not null,
  'api.list_available_drivers_within_radius exists'
);

select extensions.ok(
  pg_catalog.has_function_privilege(
    'service_role',
    'api.list_available_drivers_within_radius(double precision,double precision,double precision,bigint,integer)',
    'execute'
  ),
  'service_role can execute list_available_drivers_within_radius'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'anon',
    'api.list_available_drivers_within_radius(double precision,double precision,double precision,bigint,integer)',
    'execute'
  ),
  'anon cannot execute list_available_drivers_within_radius'
);

insert into public.driver_locations (
  driver_id,
  lat,
  lng,
  sampled_at,
  updated_at,
  available
) values
  ('postgis_rpc_near', 11.8550, 13.1520, 10000, 10000, true),
  ('postgis_rpc_far', 11.8630, 13.1520, 10000, 10000, true),
  ('postgis_rpc_unavailable', 11.8550, 13.1521, 10000, 10000, false),
  ('postgis_rpc_stale', 11.8550, 13.1522, 10000, 1000, true);

select extensions.is(
  (
    select count(*)::integer
    from api.list_available_drivers_within_radius(
      11.8550,
      13.1520,
      1000,
      5000,
      10
    )
  ),
  2,
  'RPC returns only fresh available drivers inside radius'
);

select extensions.is(
  (
    select driver_id
    from api.list_available_drivers_within_radius(
      11.8550,
      13.1520,
      1000,
      5000,
      10
    )
    limit 1
  ),
  'postgis_rpc_near',
  'RPC orders drivers by PostGIS distance'
);

select extensions.ok(
  (
    select bool_and(distance_meters >= 0 and distance_meters <= 1000)
    from api.list_available_drivers_within_radius(
      11.8550,
      13.1520,
      1000,
      5000,
      10
    )
  ),
  'RPC returns meter distances inside the requested radius'
);

select extensions.is(
  (
    select count(*)::integer
    from api.list_available_drivers_within_radius(
      11.8550,
      13.1520,
      1000,
      5000,
      1
    )
  ),
  1,
  'RPC enforces the requested candidate limit'
);

select extensions.is(
  (
    select count(*)::integer
    from api.list_available_drivers_within_radius(
      91,
      13.1520,
      1000,
      5000,
      10
    )
  ),
  0,
  'RPC returns no rows for invalid pickup latitude'
);

select * from extensions.finish();

rollback;
