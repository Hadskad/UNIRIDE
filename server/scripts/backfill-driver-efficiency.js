const { Client } = require("pg");

const DEFAULT_BATCH_SIZE = 500;
const MAX_BATCH_SIZE = 5_000;

function databaseUrl(env = process.env) {
  return (
    env.SUPABASE_DB_URL ||
    env.DATABASE_URL ||
    env.POSTGRES_URL ||
    null
  );
}

function parseArgs(argv = process.argv.slice(2)) {
  const apply = argv.includes("--apply");
  const batchArg = argv.find((value) => value.startsWith("--batch-size="));
  const parsedBatchSize = Number(batchArg?.split("=")[1]);
  const batchSize =
    Number.isFinite(parsedBatchSize) && parsedBatchSize > 0
      ? Math.min(MAX_BATCH_SIZE, Math.trunc(parsedBatchSize))
      : DEFAULT_BATCH_SIZE;
  return { apply, batchSize };
}

const BACKFILL_COUNTS_SQL = `
  with accepted_offers as (
    select
      o.id,
      o.ride_id,
      o.driver_id,
      o.accepted_at,
      lead(o.accepted_at) over (
        partition by o.ride_id
        order by o.accepted_at, o.id
      ) as next_accepted_at
    from internal.driver_offers as o
    where o.accepted_at is not null
  ),
  classified as (
    select
      a.*,
      r.status as ride_status,
      r.driver_id as final_driver_id,
      exists (
        select 1
        from internal.outbox_events as e
        where e.aggregate_type = 'ride'
          and e.aggregate_id = a.ride_id
          and e.event_type = 'ride.requeued'
          and e.created_at >= a.accepted_at
          and (a.next_accepted_at is null or e.created_at < a.next_accepted_at)
          and e.payload_json ->> 'driverId' = a.driver_id
      ) as has_retained_requeue,
      exists (
        select 1
        from internal.driver_ride_assignments as existing
        where existing.ride_id = a.ride_id
          and existing.driver_id = a.driver_id
          and existing.accepted_at = a.accepted_at
      ) as already_backfilled
    from accepted_offers as a
    join public.rides as r on r.id = a.ride_id
  )
  select
    count(*)::bigint as accepted_offers,
    count(*) filter (where already_backfilled)::bigint as existing_assignments,
    count(*) filter (
      where not already_backfilled and has_retained_requeue
    )::bigint as provable_driver_cancellations,
    count(*) filter (
      where not already_backfilled
        and not has_retained_requeue
        and next_accepted_at is null
        and final_driver_id = driver_id
        and ride_status = 'completed'
    )::bigint as provable_completions,
    count(*) filter (where not already_backfilled)::bigint as pending_inserts
  from classified
`;

const BACKFILL_BATCH_SQL = `
  with accepted_offers as (
    select
      o.id,
      o.ride_id,
      o.driver_id,
      o.accepted_at,
      lead(o.accepted_at) over (
        partition by o.ride_id
        order by o.accepted_at, o.id
      ) as next_accepted_at
    from internal.driver_offers as o
    where o.accepted_at is not null
  ),
  candidates as (
    select
      a.*,
      r.driver_name,
      r.driver_phone,
      r.vehicle_info,
      coalesce(r.ride_type, 'private') as ride_type,
      coalesce(r.schedule_type, 'on_demand') as schedule_type,
      r.status as ride_status,
      r.driver_id as final_driver_id,
      r.completed_at,
      r.cancelled_at,
      r.updated_at as ride_updated_at,
      requeue.requeued_at,
      exists (
        select 1
        from internal.driver_ride_assignments as open_assignment
        where open_assignment.ride_id = a.ride_id
          and open_assignment.outcome = 'active'
      ) as has_existing_active
    from accepted_offers as a
    join public.rides as r on r.id = a.ride_id
    left join lateral (
      select e.created_at as requeued_at
      from internal.outbox_events as e
      where e.aggregate_type = 'ride'
        and e.aggregate_id = a.ride_id
        and e.event_type = 'ride.requeued'
        and e.created_at >= a.accepted_at
        and (a.next_accepted_at is null or e.created_at < a.next_accepted_at)
        and e.payload_json ->> 'driverId' = a.driver_id
      order by e.created_at
      limit 1
    ) as requeue on true
    where not exists (
      select 1
      from internal.driver_ride_assignments as existing
      where existing.ride_id = a.ride_id
        and existing.driver_id = a.driver_id
        and existing.accepted_at = a.accepted_at
    )
    order by a.accepted_at, a.id
    limit $1
  ),
  inserted as (
    insert into internal.driver_ride_assignments (
      ride_id,
      driver_id,
      driver_name,
      driver_phone,
      vehicle_info,
      ride_type,
      schedule_type,
      accepted_at,
      outcome,
      completed_at,
      driver_cancelled_at,
      terminal_at,
      source,
      created_at,
      updated_at
    )
    select
      c.ride_id,
      c.driver_id,
      case when c.final_driver_id = c.driver_id then c.driver_name else null end,
      case when c.final_driver_id = c.driver_id then c.driver_phone else null end,
      case when c.final_driver_id = c.driver_id then c.vehicle_info else null end,
      c.ride_type,
      c.schedule_type,
      c.accepted_at,
      case
        when c.requeued_at is not null then 'driver_cancelled'
        when c.next_accepted_at is null
          and c.final_driver_id = c.driver_id
          and c.ride_status = 'completed' then 'completed'
        when c.next_accepted_at is null
          and c.final_driver_id = c.driver_id
          and c.ride_status in ('accepted', 'picked_up', 'in_progress')
          and not c.has_existing_active then 'active'
        when c.next_accepted_at is null
          and c.final_driver_id = c.driver_id
          and c.ride_status = 'cancelled' then 'cancelled_other'
        when c.next_accepted_at is null
          and c.final_driver_id = c.driver_id
          and c.ride_status = 'missed' then 'missed'
        else 'historical_unknown'
      end,
      case
        when c.next_accepted_at is null
          and c.final_driver_id = c.driver_id
          and c.ride_status = 'completed'
          then coalesce(c.completed_at, c.ride_updated_at)
        else null
      end,
      c.requeued_at,
      case
        when c.requeued_at is not null then c.requeued_at
        when c.next_accepted_at is null
          and c.final_driver_id = c.driver_id
          and c.ride_status = 'completed'
          then coalesce(c.completed_at, c.ride_updated_at)
        when c.next_accepted_at is null
          and c.final_driver_id = c.driver_id
          and c.ride_status = 'cancelled'
          then coalesce(c.cancelled_at, c.ride_updated_at)
        when c.next_accepted_at is null
          and c.final_driver_id = c.driver_id
          and c.ride_status = 'missed'
          then c.ride_updated_at
        else null
      end,
      'backfill',
      c.accepted_at,
      greatest(c.accepted_at, coalesce(c.requeued_at, c.ride_updated_at))
    from candidates as c
    on conflict do nothing
    returning outcome
  )
  select
    (select count(*)::integer from candidates) as candidate_count,
    count(*)::integer as inserted_count,
    count(*) filter (where outcome = 'completed')::integer as completed_count,
    count(*) filter (where outcome = 'driver_cancelled')::integer
      as driver_cancelled_count,
    count(*) filter (where outcome = 'historical_unknown')::integer
      as historical_unknown_count
  from inserted
`;

async function inspectBackfill(client) {
  const result = await client.query(BACKFILL_COUNTS_SQL);
  return result.rows[0] ?? {};
}

async function applyBackfill(client, { batchSize = DEFAULT_BATCH_SIZE } = {}) {
  const totals = {
    insertedCount: 0,
    completedCount: 0,
    driverCancelledCount: 0,
    historicalUnknownCount: 0,
  };

  while (true) {
    await client.query("begin");
    try {
      const result = await client.query(BACKFILL_BATCH_SQL, [batchSize]);
      const row = result.rows[0] ?? {};
      const candidateCount = Number(row.candidate_count ?? 0);
      const insertedCount = Number(row.inserted_count ?? 0);
      if (candidateCount > 0 && insertedCount === 0) {
        throw new Error(
          "Driver efficiency backfill made no progress; retry after checking assignment uniqueness conflicts."
        );
      }
      await client.query("commit");
      totals.insertedCount += insertedCount;
      totals.completedCount += Number(row.completed_count ?? 0);
      totals.driverCancelledCount += Number(
        row.driver_cancelled_count ?? 0
      );
      totals.historicalUnknownCount += Number(
        row.historical_unknown_count ?? 0
      );
      if (candidateCount === 0) break;
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  }

  return totals;
}

async function main() {
  const config = parseArgs();
  const connectionString = databaseUrl();
  if (!connectionString) {
    throw new Error(
      "SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL is required."
    );
  }

  const client = new Client({ connectionString });
  await client.connect();
  try {
    const inspection = await inspectBackfill(client);
    process.stdout.write(
      `${JSON.stringify({ mode: config.apply ? "apply" : "dry-run", ...inspection }, null, 2)}\n`
    );
    if (!config.apply) {
      process.stdout.write(
        "Dry run only. Re-run with --apply after reviewing these counts.\n"
      );
      return;
    }
    const applied = await applyBackfill(client, config);
    process.stdout.write(`${JSON.stringify(applied, null, 2)}\n`);
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  BACKFILL_BATCH_SQL,
  BACKFILL_COUNTS_SQL,
  applyBackfill,
  databaseUrl,
  inspectBackfill,
  parseArgs,
};
