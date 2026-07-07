const test = require("node:test");
const assert = require("node:assert/strict");

const Database = require("better-sqlite3");

const { createSqliteStores } = require("../storage/sqliteStores");
const { createWorkerLoop } = require("../worker/loop");
const rideCompletedHandler = require("../worker/handlers/rideCompleted");
const { createTempSqliteStores, createTestLogger } = require("../test-support/helpers");

function withDbPath(dbPath, fn) {
  const previousDbPath = process.env.UNIRIDE_DB_PATH;
  process.env.UNIRIDE_DB_PATH = dbPath;
  try {
    return fn();
  } finally {
    if (previousDbPath == null) {
      delete process.env.UNIRIDE_DB_PATH;
    } else {
      process.env.UNIRIDE_DB_PATH = previousDbPath;
    }
  }
}

function createSqliteStoresForDb(dbPath) {
  return withDbPath(dbPath, () => createSqliteStores({ logger: createTestLogger() }));
}

function insertOutboxEvent(dbPath, event) {
  const db = new Database(dbPath);
  try {
    db.prepare(`
      INSERT INTO outbox_events (
        id,
        aggregateType,
        aggregateId,
        eventType,
        payloadJson,
        dedupeKey,
        status,
        attemptCount,
        availableAt,
        lockedAt,
        lockedBy,
        lockToken,
        lastError,
        createdAt,
        processedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.id,
      event.aggregateType,
      event.aggregateId,
      event.eventType,
      JSON.stringify(event.payloadJson ?? {}),
      event.dedupeKey ?? null,
      event.status ?? "pending",
      event.attemptCount ?? 0,
      event.availableAt,
      event.lockedAt ?? null,
      event.lockedBy ?? null,
      event.lockToken ?? null,
      event.lastError ?? null,
      event.createdAt,
      event.processedAt ?? null
    );
  } finally {
    db.close();
  }
}

function getOutboxRow(dbPath, eventId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.prepare("SELECT * FROM outbox_events WHERE id = ?").get(eventId) ?? null;
  } finally {
    db.close();
  }
}

test("worker loop exits cleanly after stop request while idle", async () => {
  const claimCalls = [];
  const stores = {
    workflow: {
      outbox: {
        async claimBatch(args) {
          claimCalls.push(args);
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

  let loop;
  const sleepCalls = [];
  loop = createWorkerLoop({
    logger: createTestLogger(),
    stores,
    workerId: "worker_idle",
    handleEvent: async () => {},
    sleep: async (ms) => {
      sleepCalls.push(ms);
      loop.requestStop();
    },
    idleSleepMs: 3_000,
    processingLeaseMs: 9_000,
    idleJitterRatio: 0,
  });

  await loop.run();

  assert.equal(claimCalls.length, 1);
  assert.equal(claimCalls[0].processingLeaseMs, 9_000);
  assert.equal(sleepCalls.length, 1);
  assert.equal(loop.isStopRequested(), true);
});

test("worker loop marks successful events processed and errored events failed", async () => {
  const completed = [];
  const failed = [];
  const handled = [];
  let claimCount = 0;
  let loop;

  const events = [
    {
      id: "evt_ok",
      aggregateType: "ride",
      aggregateId: "ride_ok",
      eventType: "ride.requested",
      payloadJson: {},
      attemptCount: 1,
      lockToken: "token_ok",
      availableAt: 1_000,
      createdAt: 1_000,
    },
    {
      id: "evt_fail",
      aggregateType: "ride",
      aggregateId: "ride_fail",
      eventType: "ride.cancelled",
      payloadJson: {},
      attemptCount: 2,
      lockToken: "token_fail",
      availableAt: 1_000,
      createdAt: 1_001,
    },
  ];

  const stores = {
    workflow: {
      outbox: {
        async claimBatch() {
          claimCount += 1;
          return claimCount === 1 ? events : [];
        },
        async completeEvent(args) {
          completed.push(args);
          return { ok: true, eventId: args.eventId };
        },
        async failEvent(args) {
          failed.push(args);
          return { ok: true, eventId: args.eventId };
        },
      },
    },
  };

  loop = createWorkerLoop({
    logger: createTestLogger(),
    stores,
    workerId: "worker_process",
    now: () => 10_000,
    errorBackoffMs: 5_000,
    idleJitterRatio: 0,
    sleep: async () => {
      loop.requestStop();
    },
    handleEvent: async (event) => {
      handled.push(event.id);
      if (event.id === "evt_fail") {
        throw new Error("forced handler failure");
      }
    },
  });

  await loop.run();

  assert.deepEqual(handled, ["evt_ok", "evt_fail"]);
  assert.deepEqual(completed, [
    {
      eventId: "evt_ok",
      workerId: "worker_process",
      lockToken: "token_ok",
      processedAt: 10_000,
    },
  ]);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].eventId, "evt_fail");
  assert.equal(failed[0].workerId, "worker_process");
  assert.equal(failed[0].lockToken, "token_fail");
  assert.equal(failed[0].availableAt, 15_000);
  assert.match(failed[0].lastError, /forced handler failure/);
});

test("worker loop treats lost claim during complete as a benign race", async () => {
  const logEvents = [];
  const logger = {
    info(payload) {
      logEvents.push({ level: "info", event: payload?.event, payload });
    },
    debug(payload) {
      logEvents.push({ level: "debug", event: payload?.event, payload });
    },
    warn(payload) {
      logEvents.push({ level: "warn", event: payload?.event, payload });
    },
    error(payload) {
      logEvents.push({ level: "error", event: payload?.event, payload });
    },
  };
  let claimCount = 0;
  let loop;

  const event = {
    id: "evt_lost_claim_complete",
    eventType: "ride.requested",
    aggregateType: "ride",
    aggregateId: "ride_lost_claim_complete",
    attemptCount: 1,
    lockToken: "token_complete",
  };

  const stores = {
    workflow: {
      outbox: {
        async claimBatch() {
          claimCount += 1;
          return claimCount === 1 ? [event] : [];
        },
        async completeEvent() {
          return { ok: false, reason: "not_claimed_by_worker", eventId: event.id };
        },
        async failEvent(args) {
          throw new Error(`failEvent should not be called for ${args.eventId}`);
        },
      },
    },
  };

  loop = createWorkerLoop({
    logger,
    stores,
    workerId: "worker_lost_claim_complete",
    now: () => 10_000,
    idleJitterRatio: 0,
    sleep: async () => {
      loop.requestStop();
    },
    handleEvent: async () => {},
  });

  await loop.run();

  assert.equal(logEvents.some((entry) => entry.event === "worker_event_lost_claim_after_success"), true);
  assert.equal(logEvents.some((entry) => entry.event === "worker_loop_iteration_failed"), false);
  assert.equal(logEvents.some((entry) => entry.event === "worker_event_processed"), false);
});

test("worker loop treats lost claim during fail as a benign race", async () => {
  const logEvents = [];
  const logger = {
    info(payload) {
      logEvents.push({ level: "info", event: payload?.event, payload });
    },
    debug(payload) {
      logEvents.push({ level: "debug", event: payload?.event, payload });
    },
    warn(payload) {
      logEvents.push({ level: "warn", event: payload?.event, payload });
    },
    error(payload) {
      logEvents.push({ level: "error", event: payload?.event, payload });
    },
  };
  let claimCount = 0;
  let loop;

  const event = {
    id: "evt_lost_claim_fail",
    eventType: "ride.requested",
    aggregateType: "ride",
    aggregateId: "ride_lost_claim_fail",
    attemptCount: 1,
    lockToken: "token_fail",
  };

  const stores = {
    workflow: {
      outbox: {
        async claimBatch() {
          claimCount += 1;
          return claimCount === 1 ? [event] : [];
        },
        async completeEvent(args) {
          throw new Error(`completeEvent should not be called for ${args.eventId}`);
        },
        async failEvent() {
          return { ok: false, reason: "not_claimed_by_worker", eventId: event.id };
        },
      },
    },
  };

  loop = createWorkerLoop({
    logger,
    stores,
    workerId: "worker_lost_claim_fail",
    now: () => 10_000,
    errorBackoffMs: 5_000,
    idleJitterRatio: 0,
    sleep: async () => {
      loop.requestStop();
    },
    handleEvent: async () => {
      throw new Error("forced handler failure");
    },
  });

  await loop.run();

  assert.equal(logEvents.some((entry) => entry.event === "worker_event_lost_claim_after_failure"), true);
  assert.equal(logEvents.some((entry) => entry.event === "worker_loop_iteration_failed"), false);
  assert.equal(logEvents.some((entry) => entry.event === "worker_event_finished_with_retry"), false);
});

test("worker loop passes hybridFlags into handleEvent context", async () => {
  let loop;
  let capturedContext = null;
  let claimCount = 0;

  const stores = {
    workflow: {
      outbox: {
        async claimBatch() {
          claimCount += 1;
          return claimCount === 1
            ? [
                {
                  id: "evt_flags",
                  aggregateType: "ride",
                  aggregateId: "ride_1",
                  eventType: "ride.requested",
                  payloadJson: {},
                  attemptCount: 1,
                  availableAt: 1_000,
                  createdAt: 1_000,
                },
              ]
            : [];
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

  const hybridFlags = {
    workerRideRequestsEnabled: true,
    workerRideStateEffectsEnabled: true,
    broadcastPublishEnabled: true,
  };

  loop = createWorkerLoop({
    logger: createTestLogger(),
    stores,
    workerId: "worker_flags",
    hybridFlags,
    idleJitterRatio: 0,
    sleep: async () => {
      loop.requestStop();
    },
    handleEvent: async (_event, context) => {
      capturedContext = context;
    },
  });

  await loop.run();

  assert.equal(capturedContext?.hybridFlags, hybridFlags);
});

test("worker loop runs reconciliation before claiming outbox work", async () => {
  const sequence = [];
  let loop;

  const stores = {
    workflow: {
      outbox: {
        async claimBatch() {
          sequence.push("claim");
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

  loop = createWorkerLoop({
    logger: createTestLogger(),
    stores,
    workerId: "worker_reconcile",
    idleJitterRatio: 0,
    reconcileIntervalMs: 60_000,
    reconcile: async () => {
      sequence.push("reconcile");
      return { dueCount: 0, enqueuedCount: 0, wallet: { scanned: 0 } };
    },
    sleep: async () => {
      loop.requestStop();
    },
    handleEvent: async () => {},
  });

  await loop.run();

  assert.deepEqual(sequence, ["reconcile", "claim"]);
});

test("worker loop continues when reconciliation returns wallet errors", async () => {
  const sequence = [];
  let loop;

  const stores = {
    workflow: {
      outbox: {
        async claimBatch() {
          sequence.push("claim");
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

  loop = createWorkerLoop({
    logger: createTestLogger(),
    stores,
    workerId: "worker_reconcile_safe",
    idleJitterRatio: 0,
    reconcileIntervalMs: 60_000,
    reconcile: async () => {
      sequence.push("reconcile");
      return { dueCount: 0, enqueuedCount: 0, wallet: { errored: 1 } };
    },
    sleep: async () => {
      loop.requestStop();
    },
    handleEvent: async () => {},
  });

  await loop.run();

  assert.deepEqual(sequence, ["reconcile", "claim"]);
});

test("worker loop marks ride-state event processed after successful critical broadcast", async () => {
  const completed = [];
  const failed = [];
  let claimCount = 0;
  let fcmCount = 0;
  let loop;

  const event = {
    id: "evt_ride_completed_broadcast_ok",
    aggregateType: "ride",
    aggregateId: "ride_broadcast_ok",
    eventType: "ride.completed",
    payloadJson: { rideId: "ride_broadcast_ok" },
    attemptCount: 1,
    availableAt: 1_000,
    createdAt: 1_000,
  };
  const stores = {
    rides: {
      async getRideById() {
        return {
          id: "ride_broadcast_ok",
          studentId: "student_1",
        };
      },
    },
    workflow: {
      outbox: {
        async claimBatch() {
          claimCount += 1;
          return claimCount === 1 ? [event] : [];
        },
        async completeEvent(args) {
          completed.push(args);
          return { ok: true, eventId: args.eventId };
        },
        async failEvent(args) {
          failed.push(args);
          return { ok: true, eventId: args.eventId };
        },
      },
    },
  };

  loop = createWorkerLoop({
    logger: createTestLogger(),
    stores,
    workerId: "worker_ride_state_ok",
    now: () => 20_000,
    idleJitterRatio: 0,
    sleep: async () => {
      loop.requestStop();
    },
    handleEvent: async (outboxEvent, context) =>
      rideCompletedHandler(outboxEvent, {
        ...context,
        fcmTokens: {},
        fcmService: {
          async notifyStudentRideStatus() {
            fcmCount += 1;
          },
        },
        realtimePublisher: {
          async publishRideStateOrThrow() {
            return { ok: true };
          },
        },
      }),
  });

  await loop.run();

  assert.equal(completed.length, 1);
  assert.equal(completed[0].eventId, event.id);
  assert.equal(failed.length, 0);
  assert.equal(fcmCount, 1);
});

test("worker loop leaves ride-state event retryable when critical broadcast fails", async () => {
  const completed = [];
  const failed = [];
  let claimCount = 0;
  let fcmCount = 0;
  let loop;

  const event = {
    id: "evt_ride_completed_broadcast_fail",
    aggregateType: "ride",
    aggregateId: "ride_broadcast_fail",
    eventType: "ride.completed",
    payloadJson: { rideId: "ride_broadcast_fail" },
    attemptCount: 1,
    availableAt: 1_000,
    createdAt: 1_000,
  };
  const stores = {
    rides: {
      async getRideById() {
        return {
          id: "ride_broadcast_fail",
          studentId: "student_1",
        };
      },
    },
    workflow: {
      outbox: {
        async claimBatch() {
          claimCount += 1;
          return claimCount === 1 ? [event] : [];
        },
        async completeEvent(args) {
          completed.push(args);
          return { ok: true, eventId: args.eventId };
        },
        async failEvent(args) {
          failed.push(args);
          return { ok: true, eventId: args.eventId };
        },
      },
    },
  };

  loop = createWorkerLoop({
    logger: createTestLogger(),
    stores,
    workerId: "worker_ride_state_fail",
    now: () => 20_000,
    errorBackoffMs: 5_000,
    idleJitterRatio: 0,
    sleep: async () => {
      loop.requestStop();
    },
    handleEvent: async (outboxEvent, context) =>
      rideCompletedHandler(outboxEvent, {
        ...context,
        fcmTokens: {},
        fcmService: {
          async notifyStudentRideStatus() {
            fcmCount += 1;
          },
        },
        realtimePublisher: {
          async publishRideStateOrThrow() {
            throw new Error("forced critical broadcast failure");
          },
        },
      }),
  });

  await loop.run();

  assert.equal(completed.length, 0);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].eventId, event.id);
  assert.equal(failed[0].availableAt, 25_000);
  assert.match(failed[0].lastError, /forced critical broadcast failure/);
  assert.equal(fcmCount, 0);
});

test("sqlite outbox wrappers mirror complete and fail ownership semantics", async () => {
  const temp = createTempSqliteStores();

  try {
    insertOutboxEvent(temp.dbPath, {
      id: "evt_complete",
      aggregateType: "ride",
      aggregateId: "ride_complete",
      eventType: "ride.requested",
      availableAt: 1_000,
      createdAt: 1_000,
    });
    insertOutboxEvent(temp.dbPath, {
      id: "evt_fail",
      aggregateType: "ride",
      aggregateId: "ride_fail",
      eventType: "ride.cancelled",
      availableAt: 1_001,
      createdAt: 1_001,
    });

    const claimed = await temp.stores.workflow.outbox.claimBatch({
      workerId: "worker_sqlite",
      now: 2_000,
      limit: 2,
    });

    assert.equal(claimed.length, 2);
    assert.equal(claimed[0].status, "processing");
    assert.equal(claimed[0].lockedBy, "worker_sqlite");
    assert.ok(claimed[0].lockToken);
    assert.equal(claimed[0].attemptCount, 1);

    const wrongComplete = await temp.stores.workflow.outbox.completeEvent({
      eventId: "evt_complete",
      workerId: "worker_other",
      lockToken: claimed.find((event) => event.id === "evt_complete").lockToken,
      processedAt: 3_000,
    });
    assert.deepEqual(wrongComplete, {
      ok: false,
      reason: "not_claimed_by_worker",
      eventId: "evt_complete",
    });

    const completed = await temp.stores.workflow.outbox.completeEvent({
      eventId: "evt_complete",
      workerId: "worker_sqlite",
      lockToken: claimed.find((event) => event.id === "evt_complete").lockToken,
      processedAt: 3_000,
    });
    assert.deepEqual(completed, {
      ok: true,
      eventId: "evt_complete",
    });

    const wrongFail = await temp.stores.workflow.outbox.failEvent({
      eventId: "evt_fail",
      workerId: "worker_other",
      lockToken: claimed.find((event) => event.id === "evt_fail").lockToken,
      availableAt: 4_000,
      lastError: "wrong worker",
    });
    assert.deepEqual(wrongFail, {
      ok: false,
      reason: "not_claimed_by_worker",
      eventId: "evt_fail",
    });

    const failed = await temp.stores.workflow.outbox.failEvent({
      eventId: "evt_fail",
      workerId: "worker_sqlite",
      lockToken: claimed.find((event) => event.id === "evt_fail").lockToken,
      availableAt: 4_000,
      lastError: "forced retry",
    });
    assert.deepEqual(failed, {
      ok: true,
      eventId: "evt_fail",
    });

    const completedRow = getOutboxRow(temp.dbPath, "evt_complete");
    assert.equal(completedRow.status, "processed");
    assert.equal(completedRow.processedAt, 3_000);
    assert.equal(completedRow.lockedBy, null);

    const failedRow = getOutboxRow(temp.dbPath, "evt_fail");
    assert.equal(failedRow.status, "failed");
    assert.equal(failedRow.availableAt, 4_000);
    assert.equal(failedRow.lastError, "forced retry");
    assert.equal(failedRow.lockedBy, null);
  } finally {
    temp.cleanup();
  }
});

test("separate sqlite workers do not double-claim the same outbox event", async () => {
  const temp = createTempSqliteStores();
  const secondStores = createSqliteStoresForDb(temp.dbPath);

  try {
    insertOutboxEvent(temp.dbPath, {
      id: "evt_shared",
      aggregateType: "ride",
      aggregateId: "ride_shared",
      eventType: "ride.requested",
      availableAt: 1_000,
      createdAt: 1_000,
    });

    const firstClaim = await temp.stores.workflow.outbox.claimBatch({
      workerId: "worker_a",
      now: 2_000,
      limit: 1,
    });
    const secondClaim = await secondStores.workflow.outbox.claimBatch({
      workerId: "worker_b",
      now: 2_000,
      limit: 1,
    });

    assert.equal(firstClaim.length + secondClaim.length, 1);
    const claimedEvent = [...firstClaim, ...secondClaim][0];
    assert.equal(claimedEvent.id, "evt_shared");

    const row = getOutboxRow(temp.dbPath, "evt_shared");
    assert.equal(row.status, "processing");
    assert.match(row.lockedBy, /^worker_[ab]$/);
    assert.ok(row.lockToken);
  } finally {
    secondStores.close();
    temp.cleanup();
  }
});

test("sqlite outbox claims stale processing before older pending backlog", async () => {
  const temp = createTempSqliteStores();

  try {
    insertOutboxEvent(temp.dbPath, {
      id: "evt_older_pending",
      aggregateType: "ride",
      aggregateId: "ride_older_pending",
      eventType: "ride.requested",
      status: "pending",
      attemptCount: 0,
      availableAt: 1_000,
      createdAt: 1,
    });
    insertOutboxEvent(temp.dbPath, {
      id: "evt_newer_stale",
      aggregateType: "ride",
      aggregateId: "ride_newer_stale",
      eventType: "ride.requested",
      status: "processing",
      attemptCount: 1,
      availableAt: 1_000,
      lockedAt: 1_000,
      lockedBy: "worker_old",
      lockToken: "old_priority_token",
      createdAt: 999_999,
    });

    const claimed = await temp.stores.workflow.outbox.claimBatch({
      workerId: "worker_new",
      now: 10_000,
      limit: 1,
      processingLeaseMs: 5_000,
    });

    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].id, "evt_newer_stale");
    assert.equal(claimed[0].lockedBy, "worker_new");
    assert.notEqual(claimed[0].lockToken, "old_priority_token");

    const pendingRow = getOutboxRow(temp.dbPath, "evt_older_pending");
    assert.equal(pendingRow.status, "pending");
  } finally {
    temp.cleanup();
  }
});

test("sqlite outbox reclaims stale processing events and fences old tokens", async () => {
  const temp = createTempSqliteStores();

  try {
    insertOutboxEvent(temp.dbPath, {
      id: "evt_stale_complete",
      aggregateType: "ride",
      aggregateId: "ride_stale_complete",
      eventType: "ride.requested",
      status: "processing",
      attemptCount: 1,
      availableAt: 1_000,
      lockedAt: 1_000,
      lockedBy: "worker_old",
      lockToken: "old_complete_token",
      createdAt: 1_000,
    });
    insertOutboxEvent(temp.dbPath, {
      id: "evt_stale_fail",
      aggregateType: "ride",
      aggregateId: "ride_stale_fail",
      eventType: "ride.requested",
      status: "processing",
      attemptCount: 1,
      availableAt: 1_001,
      lockedAt: 1_001,
      lockedBy: "worker_old",
      lockToken: "old_fail_token",
      createdAt: 1_001,
    });
    insertOutboxEvent(temp.dbPath, {
      id: "evt_fresh_processing",
      aggregateType: "ride",
      aggregateId: "ride_fresh_processing",
      eventType: "ride.requested",
      status: "processing",
      attemptCount: 1,
      availableAt: 1_002,
      lockedAt: 9_500,
      lockedBy: "worker_fresh",
      lockToken: "fresh_token",
      createdAt: 1_002,
    });

    const claimed = await temp.stores.workflow.outbox.claimBatch({
      workerId: "worker_new",
      now: 10_000,
      limit: 10,
      processingLeaseMs: 5_000,
    });

    assert.deepEqual(
      claimed.map((event) => event.id).sort(),
      ["evt_stale_complete", "evt_stale_fail"]
    );

    const reclaimedComplete = claimed.find((event) => event.id === "evt_stale_complete");
    const reclaimedFail = claimed.find((event) => event.id === "evt_stale_fail");
    assert.equal(reclaimedComplete.lockedBy, "worker_new");
    assert.notEqual(reclaimedComplete.lockToken, "old_complete_token");
    assert.equal(reclaimedComplete.attemptCount, 2);
    assert.equal(reclaimedFail.lockedBy, "worker_new");
    assert.notEqual(reclaimedFail.lockToken, "old_fail_token");
    assert.equal(reclaimedFail.attemptCount, 2);

    const freshRow = getOutboxRow(temp.dbPath, "evt_fresh_processing");
    assert.equal(freshRow.lockedBy, "worker_fresh");
    assert.equal(freshRow.lockToken, "fresh_token");

    const oldComplete = await temp.stores.workflow.outbox.completeEvent({
      eventId: "evt_stale_complete",
      workerId: "worker_old",
      lockToken: "old_complete_token",
      processedAt: 11_000,
    });
    assert.deepEqual(oldComplete, {
      ok: false,
      reason: "not_claimed_by_worker",
      eventId: "evt_stale_complete",
    });

    const newComplete = await temp.stores.workflow.outbox.completeEvent({
      eventId: "evt_stale_complete",
      workerId: "worker_new",
      lockToken: reclaimedComplete.lockToken,
      processedAt: 11_001,
    });
    assert.deepEqual(newComplete, {
      ok: true,
      eventId: "evt_stale_complete",
    });

    const oldFail = await temp.stores.workflow.outbox.failEvent({
      eventId: "evt_stale_fail",
      workerId: "worker_old",
      lockToken: "old_fail_token",
      availableAt: 12_000,
      lastError: "old failure",
    });
    assert.deepEqual(oldFail, {
      ok: false,
      reason: "not_claimed_by_worker",
      eventId: "evt_stale_fail",
    });

    const newFail = await temp.stores.workflow.outbox.failEvent({
      eventId: "evt_stale_fail",
      workerId: "worker_new",
      lockToken: reclaimedFail.lockToken,
      availableAt: 12_001,
      lastError: "new failure",
    });
    assert.deepEqual(newFail, {
      ok: true,
      eventId: "evt_stale_fail",
    });
  } finally {
    temp.cleanup();
  }
});
