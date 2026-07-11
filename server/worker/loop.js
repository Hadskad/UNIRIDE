const { formatError, toErrorLogFields } = require("../errorUtils");

function sanitizePositiveInteger(value, fallback, minimum = 1) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum) {
    return fallback;
  }
  return Math.trunc(parsed);
}

function applyJitter(baseMs, jitterRatio) {
  if (baseMs <= 0) return 0;
  const safeRatio = Number.isFinite(jitterRatio) && jitterRatio > 0 ? jitterRatio : 0;
  if (safeRatio === 0) return baseMs;

  const span = Math.max(1, Math.trunc(baseMs * safeRatio));
  const offset = Math.trunc(Math.random() * ((span * 2) + 1)) - span;
  return Math.max(1, baseMs + offset);
}

function createStopController() {
  let stopRequested = false;
  const listeners = new Set();

  return {
    get requested() {
      return stopRequested;
    },
    requestStop() {
      if (stopRequested) return;
      stopRequested = true;
      const pending = Array.from(listeners);
      listeners.clear();
      for (const listener of pending) {
        try {
          listener();
        } catch (_) {}
      }
    },
    onStop(listener) {
      if (typeof listener !== "function") return () => {};
      if (stopRequested) {
        listener();
        return () => {};
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function defaultSleep(ms, stopController) {
  if (ms <= 0) return Promise.resolve();

  return new Promise((resolve) => {
    let timer = null;

    const finish = () => {
      if (timer != null) {
        clearTimeout(timer);
        timer = null;
      }
      unsubscribe();
      resolve();
    };

    const unsubscribe = stopController?.onStop?.(finish) ?? (() => {});
    timer = setTimeout(finish, ms);
  });
}

async function processWithConcurrency(items, limit, worker) {
  const queue = Array.isArray(items) ? items.slice() : [];
  if (queue.length === 0) return;

  const workerCount = Math.max(1, Math.min(limit, queue.length));

  async function run() {
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) return;
      await worker(item);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => run()));
}

function normalizeReconcileStrategies({ reconcile, reconcileIntervalMs, reconcileStrategies } = {}) {
  if (Array.isArray(reconcileStrategies) && reconcileStrategies.length > 0) {
    return reconcileStrategies
      .filter((strategy) => strategy && typeof strategy.reconcile === "function")
      .map((strategy, index) => ({
        name:
          (strategy.name ?? "").toString().trim() ||
          `reconcile_${index + 1}`,
        reconcile: strategy.reconcile,
        intervalMs: sanitizePositiveInteger(
          strategy.intervalMs,
          sanitizePositiveInteger(reconcileIntervalMs, 60_000, 1_000),
          1_000
        ),
      }));
  }

  if (typeof reconcile === "function") {
    return [
      {
        name: "default",
        reconcile,
        intervalMs: sanitizePositiveInteger(reconcileIntervalMs, 60_000, 1_000),
      },
    ];
  }

  return [];
}

function createWorkerLoop(options) {
  const logger = options?.logger;
  const stores = options?.stores;
  const workerId = (options?.workerId ?? "").toString().trim();
  const hybridFlags = options?.hybridFlags ?? null;
  const handleEvent = options?.handleEvent;

  if (!workerId) {
    throw new Error("workerId is required for createWorkerLoop.");
  }
  if (!stores?.workflow?.outbox?.claimBatch) {
    throw new Error("stores.workflow.outbox.claimBatch is required for createWorkerLoop.");
  }
  if (!stores?.workflow?.outbox?.completeEvent) {
    throw new Error("stores.workflow.outbox.completeEvent is required for createWorkerLoop.");
  }
  if (!stores?.workflow?.outbox?.failEvent) {
    throw new Error("stores.workflow.outbox.failEvent is required for createWorkerLoop.");
  }
  if (typeof handleEvent !== "function") {
    throw new Error("handleEvent is required for createWorkerLoop.");
  }

  const batchSize = sanitizePositiveInteger(options?.batchSize, 10, 1);
  const idleSleepMs = sanitizePositiveInteger(options?.idleSleepMs, 30_000, 1_000);
  const errorBackoffMs = sanitizePositiveInteger(options?.errorBackoffMs, 5_000, 1_000);
  const processingLeaseMs = sanitizePositiveInteger(
    options?.processingLeaseMs,
    120_000,
    1_000
  );
  const reconcileStrategies = normalizeReconcileStrategies({
    reconcile: typeof options?.reconcile === "function" ? options.reconcile : null,
    reconcileIntervalMs: options?.reconcileIntervalMs,
    reconcileStrategies: options?.reconcileStrategies,
  });
  const maxEventConcurrency = sanitizePositiveInteger(options?.maxEventConcurrency, 1, 1);
  const jitterRatio =
    Number.isFinite(Number(options?.idleJitterRatio)) && Number(options?.idleJitterRatio) >= 0
      ? Number(options.idleJitterRatio)
      : 0.1;
  const now = typeof options?.now === "function" ? options.now : () => Date.now();
  const sleep = typeof options?.sleep === "function" ? options.sleep : defaultSleep;
  const onLoopStarted = typeof options?.onLoopStarted === "function" ? options.onLoopStarted : null;
  const onLoopStopped = typeof options?.onLoopStopped === "function" ? options.onLoopStopped : null;
  const onIdle = typeof options?.onIdle === "function" ? options.onIdle : null;
  const onBatchClaimed =
    typeof options?.onBatchClaimed === "function" ? options.onBatchClaimed : null;
  const onReconcile = typeof options?.onReconcile === "function" ? options.onReconcile : null;
  const onEventProcessed =
    typeof options?.onEventProcessed === "function" ? options.onEventProcessed : null;
  const onEventFailed =
    typeof options?.onEventFailed === "function" ? options.onEventFailed : null;
  const onLostClaim = typeof options?.onLostClaim === "function" ? options.onLostClaim : null;

  const stopController = createStopController();
  let runPromise = null;

  async function runObserver(name, fn, payload) {
    if (!fn) return;
    try {
      await fn(payload);
    } catch (error) {
      logger?.warn?.({
        event: "worker_observer_failed",
        workerId,
        observer: name,
        ...toErrorLogFields(error),
      });
    }
  }

  function isLostClaimResult(result) {
    return result?.ok === false && result?.reason === "not_claimed_by_worker";
  }

  async function markProcessed(event) {
    const processedAt = now();
    const result = await stores.workflow.outbox.completeEvent({
      eventId: event.id,
      workerId,
      lockToken: event.lockToken ?? null,
      processedAt,
    });

    if (isLostClaimResult(result)) {
      logger?.info?.({
        event: "worker_event_lost_claim_after_success",
        workerId,
        eventId: event.id,
        eventType: event.eventType,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        attemptCount: event.attemptCount,
        processedAt,
      });
      await runObserver("onLostClaim", onLostClaim, { event, lostAt: processedAt, phase: "complete" });
      return {
        ok: false,
        reason: "lost_claim",
      };
    }

    if (!result?.ok) {
      throw new Error(
        `Failed to mark outbox event ${event.id} processed: ${result?.reason ?? "unknown"}`
      );
    }

    logger?.info?.({
      event: "worker_event_processed",
      workerId,
      eventId: event.id,
      eventType: event.eventType,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      attemptCount: event.attemptCount,
      processedAt,
    });

    return {
      ok: true,
    };
  }

  async function markFailed(event, error) {
    const availableAt = now() + errorBackoffMs;
    const lastError = formatError(error);
    const result = await stores.workflow.outbox.failEvent({
      eventId: event.id,
      workerId,
      lockToken: event.lockToken ?? null,
      availableAt,
      lastError,
    });

    if (isLostClaimResult(result)) {
      logger?.warn?.({
        event: "worker_event_lost_claim_after_failure",
        workerId,
        eventId: event.id,
        eventType: event.eventType,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        attemptCount: event.attemptCount,
        availableAt,
        ...toErrorLogFields(error, "handlerError"),
      });
      await runObserver("onLostClaim", onLostClaim, { event, lostAt: availableAt, phase: "fail", error });
      return {
        ok: false,
        reason: "lost_claim",
      };
    }

    if (!result?.ok) {
      throw new Error(
        `Failed to mark outbox event ${event.id} failed: ${result?.reason ?? "unknown"}`
      );
    }

    logger?.warn?.({
      event: "worker_event_failed",
      workerId,
      eventId: event.id,
      eventType: event.eventType,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      attemptCount: event.attemptCount,
      availableAt,
      ...toErrorLogFields(error, "handlerError"),
    });

    return {
      ok: true,
    };
  }

  async function processEvent(event) {
    const startedAt = now();
    logger?.info?.({
      event: "worker_event_started",
      workerId,
      eventId: event.id,
      eventType: event.eventType,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      attemptCount: event.attemptCount,
    });

    try {
      await handleEvent(event, {
        workerId,
        stores,
        hybridFlags,
        logger,
        now,
      });
      const processedResult = await markProcessed(event);
      if (processedResult?.reason === "lost_claim") {
        return;
      }
      await runObserver("onEventProcessed", onEventProcessed, { event, processedAt: now() });
      logger?.info?.({
        event: "worker_event_finished",
        workerId,
        eventId: event.id,
        eventType: event.eventType,
        elapsedMs: now() - startedAt,
      });
    } catch (error) {
      const failedResult = await markFailed(event, error);
      if (failedResult?.reason === "lost_claim") {
        return;
      }
      await runObserver("onEventFailed", onEventFailed, { event, error, failedAt: now() });
      logger?.warn?.({
        event: "worker_event_finished_with_retry",
        workerId,
        eventId: event.id,
        eventType: event.eventType,
        elapsedMs: now() - startedAt,
      });
    }
  }

  async function runReconciliation(strategy) {
    const startedAt = now();
    const result = await strategy.reconcile({
      workerId,
      stores,
      logger,
      now,
    });
    const finishedAt = now();
    const elapsedMs = finishedAt - startedAt;
    await runObserver("onReconcile", onReconcile, {
      name: strategy.name,
      result,
      startedAt,
      finishedAt,
      elapsedMs,
    });
    logger?.debug?.({
      event: "worker_reconcile_completed",
      workerId,
      reconcileName: strategy.name,
      elapsedMs,
    });
  }

  async function executeLoop() {
    logger?.info?.({
      event: "worker_loop_started",
      workerId,
      batchSize,
      idleSleepMs,
      errorBackoffMs,
      processingLeaseMs,
      reconcileStrategies: reconcileStrategies.map((strategy) => ({
        name: strategy.name,
        intervalMs: strategy.intervalMs,
      })),
      maxEventConcurrency,
    });
    await runObserver("onLoopStarted", onLoopStarted, { startedAt: now() });

    const lastReconcileAt = new Map();

    while (!stopController.requested) {
      try {
        const currentNow = now();
        for (const strategy of reconcileStrategies) {
          const previousRunAt = lastReconcileAt.get(strategy.name) ?? 0;
          if (previousRunAt === 0 || currentNow - previousRunAt >= strategy.intervalMs) {
            try {
              await runReconciliation(strategy);
              lastReconcileAt.set(strategy.name, currentNow);
            } catch (error) {
              logger?.error?.({
                event: "worker_reconcile_failed",
                workerId,
                reconcileName: strategy.name,
                ...toErrorLogFields(error),
              });
            }
          }
        }

        const claimed = await stores.workflow.outbox.claimBatch({
          workerId,
          now: currentNow,
          limit: batchSize,
          processingLeaseMs,
        });

        if (!Array.isArray(claimed) || claimed.length === 0) {
          logger?.debug?.({
            event: "worker_loop_idle",
            workerId,
          });
          await runObserver("onIdle", onIdle, { at: currentNow });
          await sleep(applyJitter(idleSleepMs, jitterRatio), stopController);
          continue;
        }

        logger?.info?.({
          event: "worker_batch_claimed",
          workerId,
          count: claimed.length,
        });
        await runObserver("onBatchClaimed", onBatchClaimed, {
          at: currentNow,
          count: claimed.length,
        });

        await processWithConcurrency(claimed, maxEventConcurrency, processEvent);
      } catch (error) {
        logger?.error?.({
          event: "worker_loop_iteration_failed",
          workerId,
          ...toErrorLogFields(error),
        });
        await runObserver("onEventFailed", onEventFailed, {
          event: null,
          error,
          failedAt: now(),
        });

        if (!stopController.requested) {
          await sleep(errorBackoffMs, stopController);
        }
      }
    }

    logger?.info?.({
      event: "worker_loop_stopped",
      workerId,
    });
    await runObserver("onLoopStopped", onLoopStopped, { stoppedAt: now() });
  }

  return {
    run() {
      if (!runPromise) {
        runPromise = executeLoop();
      }
      return runPromise;
    },
    requestStop() {
      stopController.requestStop();
    },
    isStopRequested() {
      return stopController.requested;
    },
  };
}

module.exports = {
  createWorkerLoop,
  formatError,
};

