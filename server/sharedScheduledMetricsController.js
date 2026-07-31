const DEFAULT_RANGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 366 * 24 * 60 * 60 * 1000;

class SharedScheduledMetricsRequestError extends Error {
  constructor(message) {
    super(message);
    this.name = "SharedScheduledMetricsRequestError";
  }
}

function parseTimestamp(value, fallback, label) {
  if (value == null || value === "") return fallback;
  const numeric = Number(value);
  const timestamp = Number.isFinite(numeric) ? numeric : Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new SharedScheduledMetricsRequestError(
      `${label} must be a valid timestamp.`
    );
  }
  return Math.trunc(timestamp);
}

function normalizeSummary(row, { from, to, asOf }) {
  const summary = {
    totalRideRequests: Number(row?.totalRideRequests ?? 0),
    served: Number(row?.servedCount ?? 0),
    grouped: Number(row?.groupedCount ?? 0),
    groupingFailures: Number(row?.groupingFailureCount ?? 0),
    batchFullErrors: Number(row?.batchFullErrorCount ?? 0),
    notGrouped: Number(row?.notGroupedCount ?? 0),
    trackingCompleteFrom: Number(row?.trackingCompleteFrom),
    coverageComplete: row?.coverageComplete === true,
    calculatedAt: Number(row?.calculatedAt ?? asOf),
  };
  const effectiveFrom = Number(row?.effectiveFrom);
  const integerValues = [
    summary.totalRideRequests,
    summary.served,
    summary.grouped,
    summary.groupingFailures,
    summary.batchFullErrors,
    summary.notGrouped,
    summary.trackingCompleteFrom,
    summary.calculatedAt,
    effectiveFrom,
  ];
  if (
    integerValues.some((value) => !Number.isSafeInteger(value) || value < 0) ||
    effectiveFrom !== Math.max(from, summary.trackingCompleteFrom) ||
    summary.coverageComplete !== (from >= summary.trackingCompleteFrom) ||
    summary.notGrouped !== summary.totalRideRequests - summary.grouped ||
    summary.grouped > summary.totalRideRequests ||
    summary.served > summary.grouped ||
    summary.groupingFailures > summary.notGrouped ||
    summary.batchFullErrors > summary.notGrouped ||
    summary.calculatedAt !== asOf ||
    to <= from
  ) {
    throw new Error("Shared scheduled metrics failed integrity validation.");
  }
  return { summary, effectiveFrom };
}

function getAdminSharedScheduledMetrics({
  sharedScheduledMetrics,
  logger,
  now = Date.now,
} = {}) {
  return async (req, res) => {
    if (typeof res.set === "function") {
      res.set("Cache-Control", "private, no-store, max-age=0");
      res.set("Pragma", "no-cache");
    } else {
      res.header?.("Cache-Control", "private, no-store, max-age=0");
      res.header?.("Pragma", "no-cache");
    }
    if (typeof sharedScheduledMetrics?.getSummary !== "function") {
      logger?.error?.({ event: "shared_scheduled_metrics_store_missing" });
      return res
        .status(503)
        .json({ error: "Shared scheduled metrics are unavailable." });
    }

    try {
      const asOf = Math.trunc(typeof now === "function" ? now() : Date.now());
      const from = parseTimestamp(
        req.query?.from,
        asOf - DEFAULT_RANGE_MS,
        "from"
      );
      const to = parseTimestamp(req.query?.to, asOf, "to");
      if (to <= from) {
        throw new SharedScheduledMetricsRequestError(
          "to must be later than from."
        );
      }
      if (to - from > MAX_RANGE_MS) {
        throw new SharedScheduledMetricsRequestError(
          "The selected time range cannot exceed 366 days."
        );
      }

      const row = await sharedScheduledMetrics.getSummary({ from, to, asOf });
      const { summary, effectiveFrom } = normalizeSummary(row, {
        from,
        to,
        asOf,
      });

      logger?.info?.({
        event: "admin_shared_scheduled_metrics_loaded",
        adminId: req.auth?.uid ?? null,
        from,
        to,
        coverageComplete: summary.coverageComplete,
        calculatedAt: summary.calculatedAt,
      });
      return res.status(200).json({
        range: {
          from,
          to,
          effectiveFrom,
          cohort: "attempted_at",
        },
        summary,
      });
    } catch (error) {
      if (error instanceof SharedScheduledMetricsRequestError) {
        return res.status(400).json({ error: error.message });
      }
      logger?.error?.({
        event: "admin_shared_scheduled_metrics_failed",
        adminId: req.auth?.uid ?? null,
        err: String(error),
      });
      return res
        .status(500)
        .json({ error: "Unable to load shared scheduled metrics." });
    }
  };
}

module.exports = {
  DEFAULT_RANGE_MS,
  MAX_RANGE_MS,
  SharedScheduledMetricsRequestError,
  getAdminSharedScheduledMetrics,
  normalizeSummary,
  parseTimestamp,
};
