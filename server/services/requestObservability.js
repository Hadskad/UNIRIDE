const { getRequestContext, normalizeRequestId, runWithRequestContext } = require("../requestContext");

function isWriteRequestMethod(method) {
  const normalized = (method ?? "").toString().trim().toUpperCase();
  return ["POST", "PUT", "PATCH", "DELETE"].includes(normalized);
}

function buildRouteLabel(req) {
  const method = (req?.method ?? "UNKNOWN").toString().toUpperCase();
  const routePath =
    typeof req?.route?.path === "string" && req.route.path.length > 0
      ? `${req.baseUrl ?? ""}${req.route.path}`
      : req?.path ?? "unknown";
  return `${method} ${routePath}`;
}

function createRequestObservabilityMiddleware({ logger, releaseEnv = process.env.RELEASE_ENV } = {}) {
  return (req, res, next) => {
    const requestId = normalizeRequestId(
      req.get?.("x-request-id") ??
        req.headers?.["x-request-id"] ??
        req.headers?.["X-Request-Id"] ??
        null
    );
    const startedAt = Date.now();

    runWithRequestContext(
      {
        requestId,
        method: req.method,
        path: req.path,
      },
      () => {
        req.requestId = requestId;
        res.locals = res.locals ?? {};
        res.locals.requestId = requestId;
        res.setHeader?.("x-request-id", requestId);
        res.header?.("x-request-id", requestId);

        res.on("finish", () => {
          if (!isWriteRequestMethod(req.method)) {
            return;
          }

          const context = getRequestContext();
          const trace = res.locals?.trace ?? null;
          logger?.info?.({
            event: "api_request_completed",
            requestId: context?.requestId ?? requestId,
            method: req.method,
            route: buildRouteLabel(req),
            path: req.path,
            statusCode: res.statusCode,
            durationMs: Date.now() - startedAt,
            userId: req.user?.uid ?? null,
            rideId: trace?.rideId ?? null,
            driverId: trace?.driverId ?? null,
            releaseEnv: (releaseEnv ?? "unknown").toString().trim() || "unknown",
          });
        });

        next();
      }
    );
  };
}

module.exports = {
  buildRouteLabel,
  createRequestObservabilityMiddleware,
  isWriteRequestMethod,
};
