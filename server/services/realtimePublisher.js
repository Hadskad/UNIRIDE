async function loadSupabaseCreateClient() {
  try {
    const pkg = require("@supabase/supabase-js");
    if (pkg && typeof pkg.createClient === "function") return pkg.createClient;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      (error.code === "ERR_REQUIRE_ESM" || `${error}`.includes("ERR_REQUIRE_ESM"))
    ) {
      // Fall through to dynamic import.
    } else {
      throw error;
    }
  }

  const mod = await import("@supabase/supabase-js");
  if (!mod || typeof mod.createClient !== "function") {
    throw new Error("Failed to load @supabase/supabase-js createClient.");
  }
  return mod.createClient;
}

async function createRealtimePublisher({
  supabaseUrl,
  serviceKey,
  logger,
  enabled = false,
} = {}) {
  if (!enabled) {
    return {
      async publishDriverOffer() {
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

  const createClient = await loadSupabaseCreateClient();
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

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

  function isSuccessfulRealtimeResponse(response) {
    return response === "ok" || response?.ok === true || response?.success === true;
  }

  async function publish({ topic, event, payload }) {
    const channel = supabase.channel(topic, {
      config: {
        private: true,
      },
    });

    try {
      const response = await channel.send({
        type: "broadcast",
        event,
        payload,
      });

      const ok = isSuccessfulRealtimeResponse(response);
      logger?.[ok ? "info" : "error"]?.({
        event: ok ? "realtime_broadcast_sent" : "realtime_broadcast_rejected",
        topic,
        realtimeEvent: event,
        ...traceFieldsFromPayload(payload),
        response,
      });

      return ok
        ? { ok: true, response }
        : { ok: false, error: `Realtime broadcast returned ${response}`, response };
    } catch (error) {
      logger?.error?.({
        event: "realtime_broadcast_failed",
        topic,
        realtimeEvent: event,
        ...traceFieldsFromPayload(payload),
        err: String(error),
      });
      return { ok: false, error: String(error) };
    } finally {
      try {
        await supabase.removeChannel(channel);
      } catch (_) {}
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
};
