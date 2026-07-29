const test = require("node:test");
const assert = require("node:assert/strict");

const {
  applyBackfill,
  databaseUrl,
  parseArgs,
} = require("../scripts/backfill-driver-efficiency");

test("driver efficiency backfill is dry-run by default and bounds batch size", () => {
  assert.deepEqual(parseArgs([]), { apply: false, batchSize: 500 });
  assert.deepEqual(parseArgs(["--apply", "--batch-size=250"]), {
    apply: true,
    batchSize: 250,
  });
  assert.deepEqual(parseArgs(["--batch-size=999999"]), {
    apply: false,
    batchSize: 5_000,
  });
});

test("driver efficiency backfill resolves supported database URL variables", () => {
  assert.equal(
    databaseUrl({
      SUPABASE_DB_URL: "postgres://supabase",
      DATABASE_URL: "postgres://database",
    }),
    "postgres://supabase"
  );
  assert.equal(
    databaseUrl({ DATABASE_URL: "postgres://database" }),
    "postgres://database"
  );
  assert.equal(databaseUrl({}), null);
});

test("driver efficiency backfill applies idempotent batches in transactions", async () => {
  const calls = [];
  const rows = [
    {
      candidate_count: 2,
      inserted_count: 2,
      completed_count: 1,
      driver_cancelled_count: 1,
      historical_unknown_count: 0,
    },
    {
      candidate_count: 1,
      inserted_count: 1,
      completed_count: 0,
      driver_cancelled_count: 0,
      historical_unknown_count: 1,
    },
    {
      candidate_count: 0,
      inserted_count: 0,
      completed_count: 0,
      driver_cancelled_count: 0,
      historical_unknown_count: 0,
    },
  ];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql === "begin" || sql === "commit" || sql === "rollback") {
        return { rows: [] };
      }
      return { rows: [rows.shift()] };
    },
  };

  const result = await applyBackfill(client, { batchSize: 2 });
  assert.deepEqual(result, {
    insertedCount: 3,
    completedCount: 1,
    driverCancelledCount: 1,
    historicalUnknownCount: 1,
  });
  assert.equal(calls.filter((call) => call.sql === "begin").length, 3);
  assert.equal(calls.filter((call) => call.sql === "commit").length, 3);
});

test("driver efficiency backfill fails loudly when a batch cannot progress", async () => {
  const client = {
    async query(sql) {
      if (sql === "begin" || sql === "commit" || sql === "rollback") {
        return { rows: [] };
      }
      return {
        rows: [{ candidate_count: 1, inserted_count: 0 }],
      };
    },
  };

  await assert.rejects(
    applyBackfill(client, { batchSize: 2 }),
    /made no progress/
  );
});
