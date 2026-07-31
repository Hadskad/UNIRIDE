const DEFAULT_RANGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 366 * 24 * 60 * 60 * 1000;
const DEFAULT_ROUTE_LIMIT = 50;
const MAX_ROUTE_LIMIT = 100;
const MAX_ROUTE_OFFSET = 2_147_483_647;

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

function parseNonNegativeInteger(value, fallback, label) {
  if (value == null || value === "") return fallback;
  const numeric = Number(value);
  if (!Number.isSafeInteger(numeric) || numeric < 0) {
    throw new SharedScheduledMetricsRequestError(
      `${label} must be a non-negative integer.`
    );
  }
  return numeric;
}

function normalizeBreakdowns(row, { routeOffset, routeLimit, summary }) {
  const demandByRoute = Array.isArray(row?.demandByRoute)
    ? row.demandByRoute.map((item) => ({
        weekday: Number(item?.weekday),
        slotMinutes: Number(item?.slotMinutes),
        pickupId: String(item?.pickupId ?? ""),
        pickupName: String(item?.pickupName ?? ""),
        destinationId: String(item?.destinationId ?? ""),
        destinationName: String(item?.destinationName ?? ""),
        requested: Number(item?.requested),
        grouped: Number(item?.grouped),
        assigningDriver: Number(item?.assigningDriver),
        driverAssigned: Number(item?.driverAssigned),
        notGrouped: Number(item?.notGrouped),
      }))
    : [];
  const demandByTime = Array.isArray(row?.demandByTime)
    ? row.demandByTime.map((item) => ({
        weekday: Number(item?.weekday),
        slotMinutes: Number(item?.slotMinutes),
        requested: Number(item?.requested),
        served: Number(item?.served),
        batchFull: Number(item?.batchFull),
      }))
    : [];
  const routeTotalRows = Number(row?.routeTotalRows);
  const unattributedRequestCount = Number(row?.unattributedRequestCount);
  const validDimension = (item) =>
    Number.isSafeInteger(item.weekday) &&
    item.weekday >= 1 &&
    item.weekday <= 7 &&
    Number.isSafeInteger(item.slotMinutes) &&
    item.slotMinutes >= 0 &&
    item.slotMinutes < 24 * 60 &&
    item.slotMinutes % 20 === 0;
  const validCounts = (values) =>
    values.every((value) => Number.isSafeInteger(value) && value >= 0);
  const timeTotals = demandByTime.reduce(
    (total, item) => ({
      requested: total.requested + item.requested,
      served: total.served + item.served,
      batchFull: total.batchFull + item.batchFull,
    }),
    { requested: 0, served: 0, batchFull: 0 }
  );
  if (
    !Number.isSafeInteger(routeTotalRows) ||
    routeTotalRows < 0 ||
    !Number.isSafeInteger(unattributedRequestCount) ||
    unattributedRequestCount < 0 ||
    unattributedRequestCount > summary.totalRideRequests ||
    demandByRoute.length > routeLimit ||
    demandByRoute.some(
      (item) =>
        !validDimension(item) ||
        !item.pickupName ||
        !item.destinationName ||
        !validCounts([
          item.requested,
          item.grouped,
          item.assigningDriver,
          item.driverAssigned,
          item.notGrouped,
        ]) ||
        item.notGrouped !== item.requested - item.grouped ||
        item.assigningDriver > item.grouped ||
        item.driverAssigned > item.grouped ||
        item.assigningDriver + item.driverAssigned > item.grouped
    ) ||
    demandByTime.some(
      (item) =>
        !validDimension(item) ||
        !validCounts([item.requested, item.served, item.batchFull]) ||
        item.served > item.requested ||
        item.batchFull > item.requested
    ) ||
    timeTotals.requested !== summary.totalRideRequests ||
    timeTotals.served !== summary.served ||
    timeTotals.batchFull !== summary.batchFullErrors
  ) {
    throw new Error("Shared scheduled demand breakdowns failed integrity validation.");
  }
  return {
    demandByRoute,
    demandByTime,
    unattributedRequestCount,
    routePage: {
      offset: routeOffset,
      limit: routeLimit,
      totalRows: routeTotalRows,
      hasPrevious: routeOffset > 0,
      hasNext: routeOffset + demandByRoute.length < routeTotalRows,
    },
  };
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
    if (typeof sharedScheduledMetrics?.getDashboard !== "function") {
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
      const routeOffset = parseNonNegativeInteger(
        req.query?.routeOffset,
        0,
        "routeOffset"
      );
      const routeLimit = parseNonNegativeInteger(
        req.query?.routeLimit,
        DEFAULT_ROUTE_LIMIT,
        "routeLimit"
      );
      if (routeOffset > MAX_ROUTE_OFFSET) {
        throw new SharedScheduledMetricsRequestError(
          `routeOffset cannot exceed ${MAX_ROUTE_OFFSET}.`
        );
      }
      if (routeLimit < 1 || routeLimit > MAX_ROUTE_LIMIT) {
        throw new SharedScheduledMetricsRequestError(
          `routeLimit must be between 1 and ${MAX_ROUTE_LIMIT}.`
        );
      }

      const row = await sharedScheduledMetrics.getDashboard({
        from,
        to,
        asOf,
        routeOffset,
        routeLimit,
      });
      const { summary, effectiveFrom } = normalizeSummary(row, {
        from,
        to,
        asOf,
      });
      const breakdowns = normalizeBreakdowns(row, {
        routeOffset,
        routeLimit,
        summary,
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
        ...breakdowns,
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
  DEFAULT_ROUTE_LIMIT,
  MAX_ROUTE_LIMIT,
  MAX_ROUTE_OFFSET,
  SharedScheduledMetricsRequestError,
  getAdminSharedScheduledMetrics,
  normalizeSummary,
  normalizeBreakdowns,
  parseNonNegativeInteger,
  parseTimestamp,
};
