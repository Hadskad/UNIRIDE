begin;

select extensions.plan(1);

do $$
declare
  v_select_policy_count integer;
  v_insert_policy_count integer;
begin
  assert has_schema_privilege('authenticated', 'realtime', 'USAGE'),
    'authenticated must have usage on realtime schema';
  assert has_table_privilege('authenticated', 'realtime.messages', 'SELECT'),
    'authenticated must have select privilege on realtime.messages';
  assert has_table_privilege('authenticated', 'realtime.messages', 'INSERT'),
    'authenticated must have insert privilege on realtime.messages';
  assert not has_table_privilege('anon', 'realtime.messages', 'SELECT'),
    'anon must not have select privilege on realtime.messages';
  assert not has_table_privilege('anon', 'public.rides', 'SELECT'),
    'anon must not have select privilege on public.rides';
  assert not has_table_privilege('authenticated', 'public.rides', 'SELECT'),
    'authenticated must not have select privilege on public.rides';
  assert has_function_privilege(
    'authenticated',
    'public.authorize_uniride_realtime_read(text)',
    'EXECUTE'
  ), 'authenticated must execute authorize_uniride_realtime_read';

  select count(*)
    into v_select_policy_count
    from pg_policies
   where schemaname = 'realtime'
     and tablename = 'messages'
     and policyname in ('uniride_broadcast_read_base', 'uniride_broadcast_read_authz')
     and pg_catalog.lower(cmd) = 'select';
  assert v_select_policy_count = 2,
    'stage6 select policies must exist on realtime.messages';

  select count(*)
    into v_insert_policy_count
    from pg_policies
   where schemaname = 'realtime'
     and tablename = 'messages'
     and policyname = 'uniride_broadcast_publish_denied'
     and pg_catalog.lower(cmd) = 'insert'
     and coalesce(with_check, '') = 'false';
  assert v_insert_policy_count = 1,
    'stage6 insert denial policy must exist on realtime.messages';
end;
$$;

do $$
begin
  insert into public.rides (
    id,
    pickup_id,
    pickup_name,
    pickup_lat,
    pickup_lng,
    destination_id,
    dest_lat,
    dest_lng,
    destination_name,
    status,
    student_id,
    student_name,
    student_phone,
    scheduled_time_label,
    driver_id,
    driver_name,
    driver_phone,
    vehicle_info,
    created_at,
    updated_at
  ) values (
    'ride_stage6_auth_a',
    'female_hostel',
    'Female Hostel',
    11.85,
    13.16,
    'library',
    11.86,
    13.17,
    'Library',
    'accepted',
    'student_stage6_a',
    'Ada',
    '+2348000000000',
    '8:30 AM',
    'driver_stage6_a',
    'Driver A',
    '+2348011111111',
    'ABC-123',
    1000,
    2000
  )
  on conflict (id) do nothing;
end;
$$;

do $$
begin
  perform set_config(
    'request.jwt.claims',
    jsonb_build_object(
      'sub', 'driver_stage6_a',
      'role', 'authenticated',
      'app_role', 'rider'
    )::text,
    true
  );

  assert public.authorize_uniride_realtime_read('driver:driver_stage6_a:offers'),
    'rider must join only their own driver offers channel';
  assert not public.authorize_uniride_realtime_read('driver:driver_stage6_b:offers'),
    'rider must not join another driver offers channel';
  assert public.authorize_uniride_realtime_read('ride:ride_stage6_auth_a:state'),
    'assigned driver must join their own ride state channel';
  assert not public.authorize_uniride_realtime_read('ride:ride_unknown:state'),
    'driver must not join an unrelated ride state channel';
end;
$$;

do $$
begin
  perform set_config(
    'request.jwt.claims',
    jsonb_build_object(
      'sub', 'student_stage6_a',
      'role', 'authenticated',
      'app_role', 'student'
    )::text,
    true
  );

  assert not public.authorize_uniride_realtime_read('driver:driver_stage6_a:offers'),
    'student must not join driver offers channels';
  assert public.authorize_uniride_realtime_read('ride:ride_stage6_auth_a:state'),
    'student participant must join their own ride state channel';
end;
$$;

do $$
begin
  perform set_config(
    'request.jwt.claims',
    jsonb_build_object(
      'sub', 'outsider_stage6_a',
      'role', 'authenticated',
      'app_role', 'rider'
    )::text,
    true
  );

  assert not public.authorize_uniride_realtime_read('ride:ride_stage6_auth_a:state'),
    'non-participant must not join unrelated ride channels';
  assert not public.authorize_uniride_realtime_read('driver::offers'),
    'malformed driver topic must be rejected';
  assert not public.authorize_uniride_realtime_read('ride::state'),
    'malformed ride topic must be rejected';
end;
$$;

select extensions.pass('stage6 realtime auth assertions completed');

select * from extensions.finish();

rollback;
