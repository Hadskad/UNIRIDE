const DEFAULT_REST_BROADCAST_TIMEOUT_MS = 5_000;
const MAX_LOGGED_RESPONSE_BODY_CHARS = 500;

function createNoopPublisher() {
  return {
    async publishDriverOffer() {
      return { ok: true, skipped: true };
    },
    async publishDriverOfferOrThrow() {
      return { ok: true, skipped: true };
    },
    async publishRideState() {
      return { ok: true, skipped: true };
    },
    async publishRideStateOrThrow() {
      return { ok: true, skipped: true };
    },
  };
}

function normalizeSupabaseUrl(value) {
  const trimmed = (value ?? "").toString().trim();
  if (!trimmed) return null;
  return trimmed.replace(/\/+$/, "");
}

function asPositiveInteger(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const normalized = Math.trunc(parsed);
  return normalized > 0 ? normalized : fallback;
}

function traceFieldsFromPayload(payload) {
  if (!payload || typeof payload !== "object") return {};
  return {
    eventId: payload.eventId ?? null,
    offerId: payload.offerId ?? null,
    rideId: payload.rideId ?? null,
    driverId: payload.driverId ?? null,
    notificationIdentity: payload.notificationIdentity ?? null,
  };
}

function truncateForLog(value) {
  const text = (value ?? "").toString();
  if (text.length <= MAX_LOGGED_RESPONSE_BODY_CHARS) return text;
  return `${text.slice(0, MAX_LOGGED_RESPONSE_BODY_CHARS)}...`;
}

async function readResponseBody(response) {
  if (!response || typeof response.text !== "function") return "";
  try {
    return await response.text();
  } catch (_) {
    return "";
  }
}

function buildBroadcastEndpoint(supabaseUrl) {
  const normalized = normalizeSupabaseUrl(supabaseUrl);
  return normalized ? `${normalized}/realtime/v1/api/broadcast` : null;
}

async function createRealtimePublisher({
  supabaseUrl,
  serviceKey,
  logger,
  enabled = false,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_REST_BROADCAST_TIMEOUT_MS,
} = {}) {
  if (!enabled) return createNoopPublisher();

  const endpoint = buildBroadcastEndpoint(supabaseUrl);
  const key = (serviceKey ?? "").toString().trim();
  if (!endpoint || !key) {
    throw new Error(
      "Realtime REST publisher requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."
    );
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Realtime REST publisher requires a fetch implementation.");
  }

  const requestTimeoutMs = asPositiveInteger(
    timeoutMs,
    DEFAULT_REST_BROADCAST_TIMEOUT_MS
  );

  async function publish({ topic, event, payload, privateChannel = true }) {
    const message = { topic, event, payload, private: privateChannel };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    timer.unref?.();

    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          apikey: key,
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ messages: [message] }),
        signal: controller.signal,
      });
      const responseBody = await readResponseBody(response);
      const ok = response?.ok === true;
      const statusCode = response?.status ?? null;

      logger?.[ok ? "info" : "error"]?.({
        event: ok ? "realtime_rest_broadcast_sent" : "realtime_rest_broadcast_rejected",
        topic,
        realtimeEvent: event,
        statusCode,
        responseBody: truncateForLog(responseBody),
        ...traceFieldsFromPayload(payload),
      });

      return ok
        ? { ok: true, statusCode, responseBody }
        : {
            ok: false,
            statusCode,
            responseBody,
            error: `Realtime REST broadcast returned HTTP ${statusCode ?? "unknown"}`,
          };
    } catch (error) {
      const timedOut = error?.name === "AbortError";
      const messageText = timedOut
        ? `Realtime REST broadcast timed out after ${requestTimeoutMs}ms`
        : String(error);
      logger?.error?.({
        event: "realtime_rest_broadcast_failed",
        topic,
        realtimeEvent: event,
        ...traceFieldsFromPayload(payload),
        err: messageText,
      });
      return { ok: false, error: messageText };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async publishDriverOffer({ driverId, event, payload }) {
      return publish({
        topic: `driver:${driverId}:offers`,
        event,
        payload,
      });
    },
    async publishDriverOfferOrThrow({ driverId, event, payload }) {
      const result = await publish({
        topic: `driver:${driverId}:offers`,
        event,
        payload,
      });
      if (!result?.ok) {
        throw new Error(
          `Failed to publish driver offer ${event} for driver ${driverId}: ${result?.error ?? "unknown"}`
        );
      }
      return result;
    },
    async publishRideState({ rideId, event, payload }) {
      return publish({
        topic: `ride:${rideId}:state`,
        event,
        payload,
      });
    },
    async publishRideStateOrThrow({ rideId, event, payload }) {
      const result = await publish({
        topic: `ride:${rideId}:state`,
        event,
        payload,
      });
      if (!result?.ok) {
        throw new Error(
          `Failed to publish ride state ${event} for ride ${rideId}: ${result?.error ?? "unknown"}`
        );
      }
      return result;
    },
  };
}

module.exports = {
  createRealtimePublisher,
  buildBroadcastEndpoint,
};
