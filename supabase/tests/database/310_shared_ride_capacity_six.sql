begin;

select extensions.plan(1);

select extensions.is(
  (
    select value_int::integer
      from public.app_config
     where key = 'shared_ride_seat_capacity'
  ),
  6,
  'shared ride policy supports six reserved seats'
);

select * from extensions.finish();

rollback;