const test = require("node:test");
const assert = require("node:assert/strict");

const { createWorkerLoop } = require("../worker/loop");
const { createTestLogger } = require("../test-support/helpers");

function createOutboxStores({ onClaim } = {}) {
  return {
    workflow: {
      outbox: {
        async claimBatch() {
          onClaim?.();
          return [];
        },
        async completeEvent() {
          return { ok: true };
        },
        async failEvent() {
          return { ok: true };
        },
      },
    },
  };
}

test("worker loop runs scheduled and backlog reconciliation on separate cadences", async () => {
  const sequence = [];
  let currentNow = 10_000;
  let loop;

  loop = createWorkerLoop({
    logger: createTestLogger(),
    stores: createOutboxStores({
      onClaim() {
        sequence.push(`claim:${currentNow}`);
      },
    }),
    workerId: "worker_reconcile_strategies",
    now: () => currentNow,
    idleJitterRatio: 0,
    reconcileStrategies: [
      {
        name: "scheduled",
        intervalMs: 5_000,
        reconcile: async () => {
          sequence.push(`scheduled:${currentNow}`);
          return { scheduledDispatch: { dueCount: 1 } };
        },
      },
      {
        name: "backlog",
        intervalMs: 60_000,
        reconcile: async () => {
          sequence.push(`backlog:${currentNow}`);
          return { search: { dueCount: 1 } };
        },
      },
    ],
    sleep: async () => {
      if (sequence.length < 6) {
        currentNow += 5_000;
        return;
      }
      loop.requestStop();
    },
    handleEvent: async () => {},
  });

  await loop.run();

  assert.deepEqual(sequence, [
    "scheduled:10000",
    "backlog:10000",
    "claim:10000",
    "scheduled:15000",
    "claim:15000",
    "scheduled:20000",
    "claim:20000",
  ]);
});

test("worker loop reports reconcile strategy names to observers", async () => {
  const observed = [];
  let loop;

  loop = createWorkerLoop({
    logger: createTestLogger(),
    stores: createOutboxStores(),
    workerId: "worker_reconcile_observer",
    now: () => 5_000,
    idleJitterRatio: 0,
    reconcileStrategies: [
      {
        name: "scheduled",
        intervalMs: 5_000,
        reconcile: async () => ({ scheduledDispatch: { dueCount: 1, enqueuedCount: 1 } }),
      },
      {
        name: "backlog",
        intervalMs: 60_000,
        reconcile: async () => ({ search: { dueCount: 2 } }),
      },
    ],
    onReconcile: (payload) => {
      observed.push({
        name: payload.name,
        result: payload.result,
      });
    },
    sleep: async () => {
      loop.requestStop();
    },
    handleEvent: async () => {},
  });

  await loop.run();

  assert.deepEqual(observed, [
    {
      name: "scheduled",
      result: { scheduledDispatch: { dueCount: 1, enqueuedCount: 1 } },
    },
    {
      name: "backlog",
      result: { search: { dueCount: 2 } },
    },
  ]);
});

test("worker loop continues backlog reconciliation when scheduled reconciliation fails", async () => {
  const sequence = [];
  let loop;

  loop = createWorkerLoop({
    logger: createTestLogger(),
    stores: createOutboxStores({
      onClaim() {
        sequence.push("claim");
      },
    }),
    workerId: "worker_reconcile_failure_isolation",
    now: () => 8_000,
    idleJitterRatio: 0,
    reconcileStrategies: [
      {
        name: "scheduled",
        intervalMs: 5_000,
        reconcile: async () => {
          sequence.push("scheduled");
          throw new Error("scheduled reconcile failed");
        },
      },
      {
        name: "backlog",
        intervalMs: 60_000,
        reconcile: async () => {
          sequence.push("backlog");
          return { search: { dueCount: 1 } };
        },
      },
    ],
    sleep: async () => {
      loop.requestStop();
    },
    handleEvent: async () => {},
  });

  await loop.run();

  assert.deepEqual(sequence, ["scheduled", "backlog", "claim"]);
});

