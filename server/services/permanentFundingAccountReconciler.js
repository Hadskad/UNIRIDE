const { toErrorLogFields } = require("../errorUtils");
const { hasNextProviderPage } = require("./permanentFundingAccountService");

function retryDelayMs(attemptCount) {
  const exponent = Math.max(0, Math.min(8, Number(attemptCount) || 0));
  const base = Math.min(15 * 60_000, 5_000 * 2 ** exponent);
  return Math.round(base * (0.8 + Math.random() * 0.4));
}

function timestampToMs(value) {
  if (typeof value?.toMillis === "function") {
    const parsed = Number(value.toMillis());
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(`${value ?? ""}`);
  return Number.isFinite(parsed) ? parsed : null;
}

function elapsedMs(since, nowMs) {
  const sinceMs = timestampToMs(since);
  return sinceMs == null ? null : Math.max(0, nowMs - sinceMs);
}

function discoverySource(event) {
  return event?.source === "charge_scan" ? "charge_scan" : "webhook_delivery";
}

async function mapWithConcurrency(items, concurrency, work) {
  const queue = [...items];
  const workers = Array.from(
    { length: Math.max(1, Math.min(Number(concurrency) || 1, queue.length || 1)) },
    async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        if (item != null) await work(item);
      }
    }
  );
  await Promise.all(workers);
}

function createPermanentFundingAccountReconciler({
  store,
  service,
  flutterwave,
  config,
  workerId,
  logger,
  now = Date.now,
} = {}) {
  if (!store || !service) throw new Error("Permanent funding store and service are required.");

  async function reconcileProvisioning(summary) {
    const accounts = await store.claimDueProvisioning({
      workerId,
      limit: config.provisioningBatchSize,
      leaseMs: config.leaseMs,
    });
    summary.provisioningClaimed = accounts.length;
    await mapWithConcurrency(accounts, config.workerConcurrency, async (account) => {
      try {
        const result = await service.reconcileProvisioning(account);
        if (result?.state === "ACTIVE") summary.provisioningActivated += 1;
        else if (result?.state === "PROVISIONING_REVIEW") {
          summary.provisioningReview += 1;
          logger?.warn?.({
            event: "permanent_funding_provisioning_manual_review_required",
            uid: account.uid,
            accountVersion: account.accountVersion,
          });
        }
        else if (
          result?.state === "RETRY_REQUIRED" &&
          result?.userAction === "reenter_identity"
        ) {
          summary.provisioningResumable += 1;
          logger?.info?.({
            event: "permanent_funding_provisioning_resume_required",
            uid: account.uid,
            accountVersion: account.accountVersion,
            reasonCode: result.reasonCode ?? result.publicErrorCode ?? null,
          });
        }
        else summary.provisioningPending += 1;
      } catch (error) {
        summary.provisioningFailed += 1;
        logger?.warn?.({
          event: "permanent_funding_provisioning_reconcile_failed",
          uid: account.uid,
          ...toErrorLogFields(error),
        });
      }
    });
  }

  async function reconcileWebhooks(summary) {
    const events = await store.claimDueWebhookEvents({
      workerId,
      limit: config.webhookBatchSize,
      leaseMs: config.leaseMs,
    });
    summary.webhooksClaimed = events.length;
    await mapWithConcurrency(events, config.workerConcurrency, async (event) => {
      const eventId = event.eventId ?? event.id;
      const source = discoverySource(event);
      const processingStartedAtMs = now();
      const queueLatencyMs = elapsedMs(event.receivedAt, processingStartedAtMs);
      logger?.info?.({
        event: "permanent_funding_deposit_processing_started",
        eventId,
        providerChargeId: event.chargeId,
        discoverySource: source,
        attemptCount: Math.max(0, Number(event.attemptCount) || 0),
        queueLatencyMs,
      });
      try {
        const result = await service.processChargeId(event.chargeId);
        await store.markWebhookProcessed({
          eventId,
          leaseToken: event.leaseToken,
          outcome: result?.status ?? "processed",
        });
        summary.webhooksProcessed += 1;
        logger?.info?.({
          event: "permanent_funding_deposit_processing_completed",
          eventId,
          providerChargeId: event.chargeId,
          discoverySource: source,
          outcome: result?.status ?? "processed",
          alreadyProcessed: result?.alreadyProcessed === true,
          creditedAmountPresent:
            Number.isSafeInteger(result?.creditedAmount) && result.creditedAmount > 0,
          queueLatencyMs,
          processingDurationMs: Math.max(0, now() - processingStartedAtMs),
        });
      } catch (error) {
        const terminal =
          error?.terminal === true ||
          error?.code === "PFA_CUSTOMER_NOT_FOUND" ||
          (error?.code === "PFA_CHARGE_NOT_SUCCEEDED" && error?.retryable !== true);
        if (terminal) {
          await store.markWebhookProcessed({
            eventId,
            leaseToken: event.leaseToken,
            outcome: error.code ?? "ignored",
          });
          summary.webhooksIgnored += 1;
          logger?.warn?.({
            event: "permanent_funding_deposit_processing_ignored",
            eventId,
            providerChargeId: event.chargeId,
            discoverySource: source,
            outcome: error.code ?? "ignored",
            queueLatencyMs,
            processingDurationMs: Math.max(0, now() - processingStartedAtMs),
            ...toErrorLogFields(error),
          });
          return;
        }
        const delayMs = retryDelayMs(event.attemptCount);
        await store.rescheduleWebhook({
          eventId,
          leaseToken: event.leaseToken,
          error,
          delayMs,
        });
        summary.webhooksRetried += 1;
        logger?.warn?.({
          // Preserve the established event name so existing alerts and log
          // queries continue to work while adding source/latency diagnostics.
          event: "permanent_funding_webhook_reconcile_failed",
          eventId,
          chargeId: event.chargeId,
          providerChargeId: event.chargeId,
          discoverySource: source,
          retryScheduled: true,
          queueLatencyMs,
          processingDurationMs: Math.max(0, now() - processingStartedAtMs),
          retryDelayMs: delayMs,
          ...toErrorLogFields(error),
        });
      }
    });
  }

  async function reconcileChargeWindow(summary) {
    if (!flutterwave?.listV4Charges) return;
    const claim = await store.claimChargeScan({
      workerId,
      leaseMs: config.leaseMs,
      lagMs: config.reconciliationLagMs,
      overlapMs: config.reconciliationOverlapMs,
      lookbackMs: config.reconciliationLookbackMs,
    });
    if (claim == null) return;
    let page = claim.page;
    try {
      for (let processedPages = 0; processedPages < config.reconciliationMaxPages; processedPages += 1) {
        await service.reserveCapacity(1);
        const response = await flutterwave.listV4Charges({
          status: "succeeded",
          from: new Date(claim.fromMs).toISOString(),
          to: new Date(claim.toMs).toISOString(),
          page,
          size: 50,
          traceId: require("node:crypto").randomBytes(24).toString("hex"),
        });
        summary.chargePagesScanned += 1;
        for (const charge of response.data) {
          const chargeId = typeof charge?.id === "string" ? charge.id.trim() : "";
          if (chargeId.length === 0 || (await store.hasDeposit(chargeId))) continue;
          // Persist a deterministic recovery event and let the bounded,
          // concurrent webhook queue retrieve and verify the charge. Keeping
          // provider work out of this loop prevents a full page from
          // outliving its scan lease under mass usage.
          const receipt = await store.recordWebhookEvent({
            source: "charge_scan",
            body: {
              type: "charge.completed",
              data: {
                id: chargeId,
                customer_id: charge?.customer_id,
                reference: charge?.reference,
              },
            },
          });
          summary.chargesQueued += 1;
          logger?.info?.({
            event: "permanent_funding_charge_scan_recovery_queued",
            eventId: receipt?.eventId ?? null,
            providerChargeId: chargeId,
            discoverySource: "charge_scan",
            providerChargeAgeMs: elapsedMs(charge?.created_datetime, now()),
            scanPage: page,
          });
        }
        if (!hasNextProviderPage(response, page, 50)) {
          await store.advanceChargeScan({
            leaseToken: claim.leaseToken,
            completedToMs: claim.toMs,
            nextScanAtMs: Date.now() + 5 * 60_000,
          });
          return;
        }
        page += 1;
      }
      await store.advanceChargeScan({ leaseToken: claim.leaseToken, nextPage: page });
    } catch (error) {
      await store.advanceChargeScan({ leaseToken: claim.leaseToken, nextPage: page });
      summary.chargeScanFailed += 1;
      logger?.warn?.({
        event: "permanent_funding_charge_scan_failed",
        page,
        ...toErrorLogFields(error),
      });
    }
  }

  return async function reconcilePermanentFundingAccounts() {
    const summary = {
      provisioningClaimed: 0,
      provisioningActivated: 0,
      provisioningPending: 0,
      provisioningFailed: 0,
      provisioningReview: 0,
      provisioningResumable: 0,
      webhooksClaimed: 0,
      webhooksProcessed: 0,
      webhooksIgnored: 0,
      webhooksRetried: 0,
      chargePagesScanned: 0,
      chargesQueued: 0,
      chargeScanFailed: 0,
    };
    await reconcileProvisioning(summary);
    await reconcileWebhooks(summary);
    await reconcileChargeWindow(summary);
    return summary;
  };
}

module.exports = {
  createPermanentFundingAccountReconciler,
  discoverySource,
  elapsedMs,
  mapWithConcurrency,
  retryDelayMs,
  timestampToMs,
};
