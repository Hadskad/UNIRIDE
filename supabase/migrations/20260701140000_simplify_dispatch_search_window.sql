create or replace function internal.compute_search_window(
  p_created_at bigint,
  p_now bigint,
  p_step_meters integer,
  p_max_meters integer,
  p_step_interval_ms integer
) returns table (
  current_step integer,
  max_step integer,
  current_radius_meters double precision,
  max_radius_meters double precision,
  next_expansion_at bigint
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_safe_now bigint;
begin
  if p_step_meters is null or p_step_meters <= 0 then
    raise exception 'p_step_meters must be > 0';
  end if;
  if p_max_meters is null or p_max_meters <= 0 then
    raise exception 'p_max_meters must be > 0';
  end if;
  if p_step_interval_ms is null or p_step_interval_ms <= 0 then
    raise exception 'p_step_interval_ms must be > 0';
  end if;
  if p_created_at is null or p_now is null then
    raise exception 'p_created_at and p_now are required';
  end if;

  v_safe_now := greatest(p_now, p_created_at);

  current_step := 1;
  max_step := 1;
  current_radius_meters := p_max_meters::double precision;
  max_radius_meters := p_max_meters::double precision;
  next_expansion_at := v_safe_now + p_step_interval_ms;

  return next;
end;
$$;

update internal.ride_search_state
   set current_step = 1,
       max_step = 1,
       current_radius_meters = max_radius_meters,
       updated_at = greatest(updated_at, created_at)
 where status = 'searching';
