create or replace function api.list_pending_driver_offers(
  p_driver_id text,
  p_limit integer
) returns setof internal.driver_offers
language sql
stable
security invoker
set search_path = ''
as $$
  select offers.*
    from internal.driver_offers as offers
    join public.rides as rides
      on rides.id = offers.ride_id
   where offers.driver_id = p_driver_id
     and offers.status = 'pending'
     and rides.status = 'waiting'
   order by offers.created_at desc, offers.id desc
   limit least(greatest(coalesce(p_limit, 100), 1), 500);
$$;

revoke all on function api.list_pending_driver_offers(text, integer)
  from public, anon, authenticated;

grant execute on function api.list_pending_driver_offers(text, integer)
  to service_role;
