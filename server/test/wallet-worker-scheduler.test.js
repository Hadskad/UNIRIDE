const test = require("node:test");
const assert = require("node:assert/strict");

const {
  boundedBackoffMs,
  createWalletWorkerScheduler,
} = require("../services/walletWorkerScheduler");
const {
  createWalletWorkerRuntimeReporter,
} = require("../services/walletWorkerRuntime");

test("wallet worker backoff is exponential and bounded", () => {
  assert.equal(boundedBackoffMs(1, 1000, 8000), 1000);
  assert.equal(boundedBackoffMs(2, 1000, 8000), 2000);
  assert.equal(boundedBackoffMs(20, 1000, 8000), 8000);
});

test("scheduler runs each job serially and shuts down gracefully", async () => {
  const events = [];
  let active = 0;
  let scheduler;
  const reporter = {
    markStarting: async () => events.push("starting"),
    markRunning: async () => events.push("running"),
    markJobSuccess: async (name) => events.push(`success:${name}`),
    markStopped: async () => events.push("stopped"),
  };
  scheduler = createWalletWorkerScheduler({
    jobs: [
      {
        name: "payments",
        intervalMs: 1000,
        run: async () => {
          active += 1;
          assert.equal(active, 1, "a job must never overlap itself");
          await Promise.resolve();
          active -= 1;
          scheduler.requestStop();
          return { repaired: 1 };
        },
      },
    ],
    reporter,
    heartbeatIntervalMs: 1000,
  });
  await scheduler.run();
  assert.deepEqual(events, ["starting", "running", "success:payments", "stopped"]);
});

test("one failing job does not prevent another job from running", async () => {
  let healthyRan = false;
  let scheduler;
  scheduler = createWalletWorkerScheduler({
    jobs: [
      { name: "failing", intervalMs: 1000, run: async () => { throw new Error("boom"); } },
      {
        name: "healthy",
        intervalMs: 1000,
        run: async () => {
          healthyRan = true;
          scheduler.requestStop();
        },
      },
    ],
    reporter: { markStarting: async () => {}, markRunning: async () => {}, markStopped: async () => {} },
    logger: { error() {}, warn() {} },
    errorBackoffMs: 1000,
  });
  await scheduler.run();
  assert.equal(healthyRan, true);
});

test("runtime reporter preserves independent job outcomes", async () => {
  const stored = {};
  const firestore = {
    collection: () => ({
      doc: () => ({
        async set(value) {
          Object.assign(stored, value);
        },
      }),
    }),
  };
  const reporter = createWalletWorkerRuntimeReporter({
    firestore,
    workerId: "worker_1",
    releaseEnv: "test",
    now: () => 10_000,
  });

  await reporter.markJobFailure("payments", Object.assign(new Error("temporary"), {
    code: "unavailable",
  }));
  await reporter.markJobSuccess("deposits", { credited: 2 });

  assert.equal(stored.jobHealth_payments.ok, false);
  assert.equal(stored.jobHealth_payments.error.code, "unavailable");
  assert.equal(stored.jobHealth_deposits.ok, true);
  assert.deepEqual(stored.jobHealth_deposits.summary, { credited: 2 });
});
