begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;

select extensions.plan(2);

select extensions.ok(
  to_regclass('public.rides') is not null,
  'public.rides exists'
);

select extensions.ok(
  to_regclass('public.driver_locations') is not null,
  'public.driver_locations exists'
);

select * from extensions.finish();

rollback;
