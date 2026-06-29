insert into public.app_config (key, value_text, value_int, updated_at)
values (
  'shared_ride_seat_capacity',
  null,
  6,
  (extract(epoch from now()) * 1000)::bigint
)
on conflict (key) do update
set value_text = null,
    value_int = excluded.value_int,
    updated_at = excluded.updated_at;