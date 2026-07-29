const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const DEFAULT_RANGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 366 * 24 * 60 * 60 * 1000;
const CURSOR_VERSION = 1;

class DriverEfficiencyRequestError extends Error {
  constructor(message) {
    super(message);
    this.name = "DriverEfficiencyRequestError";
  }
}

function asPositiveInteger(value, fallback, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(maximum, Math.trunc(parsed));
}

function parseTimestamp(value, fallback, label) {
  if (value == null || value === "") return fallback;
  const numeric = Number(value);
  const timestamp = Number.isFinite(numeric) ? numeric : Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new DriverEfficiencyRequestError(`${label} must be a valid timestamp.`);
  }
  return Math.trunc(timestamp);
}

function encodeCursor(driverId) {
  if (!driverId) return null;
  return Buffer.from(
    JSON.stringify({ version: CURSOR_VERSION, driverId }),
    "utf8"
  ).toString("base64url");
}

function decodeCursor(value) {
  if (value == null || value === "") return null;
  try {
    const payload = JSON.parse(
      Buffer.from(value.toString(), "base64url").toString("utf8")
    );
    if (
      payload?.version !== CURSOR_VERSION ||
      typeof payload.driverId !== "string" ||
      !payload.driverId.trim()
    ) {
      throw new Error("invalid cursor");
    }
    return payload.driverId.trim();
  } catch (_) {
    throw new DriverEfficiencyRequestError("cursor is invalid.");
  }
}

function completionRate(completed, accepted) {
  if (accepted < 1) return null;
  return Math.round((completed / accepted) * 10_000) / 100;
}

function normalizeMetrics(row) {
  const accepted = Number(row?.acceptedCount ?? 0);
  const completed = Number(row?.completedCount ?? 0);
  const driverCancellations = Number(row?.driverCancellationCount ?? 0);
  return {
    accepted,
    completed,
    completionRate: completionRate(completed, accepted),
    driverCancellations,
  };
}

function listAdminDriverEfficiency({
  driverDirectory,
  driverEfficiency,
  logger,
  now = Date.now,
} = {}) {
  return async (req, res) => {
    try {
      if (
        typeof driverDirectory?.listRegisteredDriversPage !== "function" ||
        typeof driverEfficiency?.getSummary !== "function" ||
        typeof driverEfficiency?.getMetricsForDriverIds !== "function"
      ) {
        return res
          .status(503)
          .json({ error: "Driver efficiency reporting is unavailable." });
      }

      const currentNow = typeof now === "function" ? now() : Date.now();
      const from = parseTimestamp(
        req.query?.from,
        currentNow - DEFAULT_RANGE_MS,
        "from"
      );
      const to = parseTimestamp(req.query?.to, currentNow, "to");
      if (to <= from) {
        throw new DriverEfficiencyRequestError("to must be later than from.");
      }
      if (to - from > MAX_RANGE_MS) {
        throw new DriverEfficiencyRequestError(
          "The selected time range cannot exceed 366 days."
        );
      }

      const limit = asPositiveInteger(
        req.query?.limit,
        DEFAULT_PAGE_SIZE,
        MAX_PAGE_SIZE
      );
      const directoryCursor = decodeCursor(req.query?.cursor);

      const [page, summaryRow] = await Promise.all([
        driverDirectory.listRegisteredDriversPage({
          limit,
          cursor: directoryCursor,
        }),
        driverEfficiency.getSummary({ from, to }),
      ]);
      const driverIds = (page.drivers ?? []).map((driver) => driver.driverId);
      const metricRows = await driverEfficiency.getMetricsForDriverIds({
        driverIds,
        from,
        to,
      });
      const metricsByDriver = new Map(
        metricRows.map((row) => [row.driverId, normalizeMetrics(row)])
      );

      const drivers = (page.drivers ?? []).map((driver) => ({
        ...driver,
        metrics:
          metricsByDriver.get(driver.driverId) ??
          normalizeMetrics({
            acceptedCount: 0,
            completedCount: 0,
            driverCancellationCount: 0,
          }),
      }));

      logger?.info?.({
        event: "admin_driver_efficiency_listed",
        adminId: req.auth?.uid ?? null,
        from,
        to,
        driverCount: drivers.length,
      });

      return res.status(200).json({
        range: { from, to, cohort: "accepted_at" },
        summary: {
          ...normalizeMetrics(summaryRow),
          trackingCompleteFrom: summaryRow?.trackingCompleteFrom ?? null,
        },
        drivers,
        pageInfo: {
          hasMore: page.hasMore === true,
          nextCursor: page.hasMore
            ? encodeCursor(page.nextCursor)
            : null,
        },
      });
    } catch (error) {
      if (error instanceof DriverEfficiencyRequestError) {
        return res.status(400).json({ error: error.message });
      }
      logger?.error?.({
        event: "admin_driver_efficiency_list_failed",
        adminId: req.auth?.uid ?? null,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to load driver efficiency." });
    }
  };
}

module.exports = {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  MAX_RANGE_MS,
  completionRate,
  decodeCursor,
  encodeCursor,
  listAdminDriverEfficiency,
  normalizeMetrics,
  parseTimestamp,
};
