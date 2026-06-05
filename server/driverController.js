const {
  findNearbyRidesExpanding,
  haversineMeters,
  readMatchingConfigFromEnv,
} = require("./matchingService");
const {
  readHybridFlags,
  shouldUseHybridWorkflow,
  shouldRunLegacySideEffects,
} = require("./hybridFlags");

const DRIVER_AVAILABILITY_REFRESH_MIN_INTERVAL_MS_DEFAULT = 30_000;
const DRIVER_AVAILABILITY_REFRESH_MOVEMENT_METERS_DEFAULT = 150;
const DRIVER_STALE_MS_DEFAULT = 90_000;
const AVAILABLE_RIDES_SNAPSHOT_LIMIT_DEFAULT = 100;
const AVAILABLE_RIDES_SNAPSHOT_LIMIT_MAX = 500;

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asPositiveInt(value) {
  const parsed = asNumber(value);
  if (parsed == null) return null;
  const normalized = Math.trunc(parsed);
  return normalized > 0 ? normalized : null;
}

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function asBooleanOrDefault(value, fallback) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.trim().toLowerCase() === "true";
  if (typeof value === "number") return value !== 0;
  return fallback;
}

function readDriverAvailabilityRefreshConfig(env = process.env) {
  const movementMeters = asNumber(env.DRIVER_AVAILABILITY_REFRESH_MOVEMENT_METERS);
  return {
    minIntervalMs:
      asPositiveInt(env.DRIVER_AVAILABILITY_REFRESH_MIN_INTERVAL_MS) ??
      DRIVER_AVAILABILITY_REFRESH_MIN_INTERVAL_MS_DEFAULT,
    movementMeters:
      movementMeters != null && movementMeters > 0
        ? movementMeters
        : DRIVER_AVAILABILITY_REFRESH_MOVEMENT_METERS_DEFAULT,
    staleDriverMs: asPositiveInt(env.DRIVER_STALE_MS) ?? DRIVER_STALE_MS_DEFAULT,
  };
}

function resolveHybridFlags(overrides) {
  return overrides ?? readHybridFlags();
}

function buildDriverAvailabilityRefreshDecision({
  existingAvailable,
  existingLat,
  existingLng,
  existingReceivedAt,
  effectiveAvailable,
  effectiveLat,
  effectiveLng,
  receivedAt,
  config,
}) {
  if (!effectiveAvailable || effectiveLat == null || effectiveLng == null) {
    return { shouldEnqueue: false, reason: "not_available" };
  }

  if (existingLat == null || existingLng == null || existingReceivedAt == null) {
    return { shouldEnqueue: true, reason: "first_valid_location" };
  }

  if (existingAvailable !== true && effectiveAvailable === true) {
    return { shouldEnqueue: true, reason: "went_online" };
  }

  if (existingReceivedAt < receivedAt - config.staleDriverMs) {
    return { shouldEnqueue: true, reason: "recovered_after_stale" };
  }

  const distanceMeters = haversineMeters(
    existingLat,
    existingLng,
    effectiveLat,
    effectiveLng
  );
  if (
    Number.isFinite(distanceMeters) &&
    distanceMeters >= config.movementMeters
  ) {
    return {
      shouldEnqueue: true,
      reason: "significant_movement",
      distanceMeters,
    };
  }

  const previousBucket = Math.floor(existingReceivedAt / config.minIntervalMs);
  const currentBucket = Math.floor(receivedAt / config.minIntervalMs);
  if (currentBucket > previousBucket) {
    return { shouldEnqueue: true, reason: "periodic_catchup" };
  }

  return { shouldEnqueue: false, reason: "throttled" };
}

function buildDriverAvailabilityRefreshDedupeKey({
  driverId,
  reason,
  receivedAt,
  minIntervalMs,
}) {
  const bucket = Math.floor(receivedAt / minIntervalMs);
  return `driver.availability.refreshed:${driverId}:${reason}:${bucket}`;
}

function postDriverLocation({
  driverLocations,
  rides,
  workflow,
  rideNotifications,
  logger,
  notificationService,
  fcmTokens,
  hybridFlags,
  realtimePublisher,
}) {
  return async (req, res) => {
    const body = req.body ?? {};
    const driverId = asNonEmptyString(body.driverId);
    const lat = asNumber(body.lat);
    const lng = asNumber(body.lng);
    const sampledAtMs = asPositiveInt(body.sampledAtMs);
    const accuracyMeters = asNumber(body.accuracyMeters);
    const isKeepalive = asBooleanOrDefault(body.isKeepalive, false);
    const heartbeatAtMs = asPositiveInt(body.heartbeatAtMs);
    const available = asBooleanOrDefault(body.available, true);

    if (driverId == null || lat == null || lng == null) {
      logger?.warn?.({
        event: "driver_location_invalid_payload",
        driverId,
        lat,
        lng,
      });
      return res
        .status(400)
        .json({ error: "Expected driverId, lat, lng." });
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      logger?.warn?.({
        event: "driver_location_invalid_coordinates",
        driverId,
        lat,
        lng,
      });
      return res.status(400).json({ error: "Invalid lat/lng coordinates." });
    }

    const tokenUid = req.user?.uid;
    if (tokenUid && tokenUid !== driverId) {
      logger?.warn?.({
        event: "driver_location_auth_mismatch",
        driverId,
        tokenUid,
      });
      return res.status(403).json({ error: "driverId must match your auth user." });
    }

    const receivedAt = Date.now();
    const effectiveSampledAtMs = sampledAtMs ?? receivedAt;
    const flags = resolveHybridFlags(hybridFlags);

    let existing = null;
    try {
      existing = await driverLocations?.getByDriverId?.(driverId);
    } catch (e) {
      logger?.error?.({ event: "driver_location_lookup_failed", driverId, err: String(e) });
      return res.status(500).json({ error: "Failed to load current driver location." });
    }

    const existingSampledAt =
      asPositiveInt(existing?.sampledAt) ??
      asPositiveInt(existing?.updatedAt);
    const existingReceivedAt = asPositiveInt(existing?.updatedAt);
    const existingAvailable = asBooleanOrDefault(existing?.available, false);
    const existingLat = asNumber(existing?.lat);
    const existingLng = asNumber(existing?.lng);
    const applied =
      existingSampledAt == null || effectiveSampledAtMs >= existingSampledAt;
    const keepaliveAccepted =
      isKeepalive &&
      (existingLat != null || lat != null) &&
      (existingLng != null || lng != null);
    const persistedLat =
      applied ? lat : keepaliveAccepted ? (existingLat ?? lat) : existingLat;
    const persistedLng =
      applied ? lng : keepaliveAccepted ? (existingLng ?? lng) : existingLng;
    const persistedSampledAt =
      applied
        ? effectiveSampledAtMs
        : keepaliveAccepted
          ? (existingSampledAt ?? effectiveSampledAtMs)
          : existingSampledAt;
    const persistedAvailable =
      applied || keepaliveAccepted ? available : existingAvailable;
    const freshnessUpdated =
      (applied || keepaliveAccepted) &&
      persistedLat != null &&
      persistedLng != null;

    try {
      if (freshnessUpdated) {
        await driverLocations.upsertLocation({
          driverId,
          lat: persistedLat,
          lng: persistedLng,
          sampledAt: persistedSampledAt,
          updatedAt: receivedAt,
          available: persistedAvailable,
        });
      }
    } catch (e) {
      logger?.error?.({ event: "driver_location_upsert_failed", driverId, err: String(e) });
      return res.status(500).json({ error: "Failed to update driver location." });
    }

    logger?.info?.({
      event: applied
        ? "driver_location_updated"
        : keepaliveAccepted
          ? "driver_location_keepalive_refreshed"
          : "driver_location_ignored_stale",
      driverId,
      sampledAtMs: effectiveSampledAtMs,
      keepalive: isKeepalive,
    });

    const effectiveLat = freshnessUpdated ? persistedLat : existingLat;
    const effectiveLng = freshnessUpdated ? persistedLng : existingLng;
    const effectiveAvailable = freshnessUpdated ? persistedAvailable : existingAvailable;
    const effectiveReceivedAt = freshnessUpdated ? receivedAt : existingReceivedAt;
    const effectiveSampledAt =
      applied
        ? effectiveSampledAtMs
        : keepaliveAccepted
          ? persistedSampledAt
          : (existingSampledAt ?? effectiveSampledAtMs);
    const catchUpLat = effectiveLat;
    const catchUpLng = effectiveLng;
    const availabilityRefreshConfig = readDriverAvailabilityRefreshConfig();
    const availabilityRefreshDecision = buildDriverAvailabilityRefreshDecision({
      existingAvailable,
      existingLat,
      existingLng,
      existingReceivedAt,
      effectiveAvailable,
      effectiveLat: catchUpLat,
      effectiveLng: catchUpLng,
      receivedAt,
      config: availabilityRefreshConfig,
    });

    if (
      effectiveAvailable &&
      catchUpLat != null &&
      catchUpLng != null &&
      freshnessUpdated &&
      availabilityRefreshDecision.shouldEnqueue
    ) {
      if (shouldUseHybridWorkflow(flags) && workflow?.outbox?.enqueueEvent) {
        try {
          const result = await workflow.outbox.enqueueEvent({
            aggregateType: "driver",
            aggregateId: driverId,
            eventType: "driver.availability.refreshed",
            payloadJson: {
              driverId,
              lat: catchUpLat,
              lng: catchUpLng,
              sampledAt: effectiveSampledAt,
              updatedAt: effectiveReceivedAt ?? receivedAt,
              available: true,
              refreshReason: availabilityRefreshDecision.reason,
              movementMeters:
                availabilityRefreshDecision.distanceMeters != null
                  ? Math.round(availabilityRefreshDecision.distanceMeters)
                  : null,
            },
            dedupeKey: buildDriverAvailabilityRefreshDedupeKey({
              driverId,
              reason: availabilityRefreshDecision.reason,
              receivedAt,
              minIntervalMs: availabilityRefreshConfig.minIntervalMs,
            }),
            availableAt: receivedAt,
            createdAt: receivedAt,
          });
          if (result?.ok !== true) {
            throw new Error(`driver_availability_enqueue_failed:${result?.reason ?? "unknown"}`);
          }
        } catch (err) {
          logger?.error?.({
            event: "driver_availability_enqueue_failed",
            driverId,
            err: String(err),
          });
          return res.status(500).json({ error: "Failed to queue driver availability refresh." });
        }
      }

      if (shouldRunLegacySideEffects(flags)) {
        Promise.resolve(
          notificationService?.notifyDriverAvailabilityCatchUp?.({
            logger,
            rides,
            rideNotifications,
            fcmTokens,
            driverId,
            lat: catchUpLat,
            lng: catchUpLng,
          })
        ).catch((err) => {
          logger?.error?.({
            event: "driver_availability_catchup_failed",
            driverId,
            err: String(err),
          });
        });
      }
    } else if (
      effectiveAvailable &&
      catchUpLat != null &&
      catchUpLng != null &&
      freshnessUpdated
    ) {
      logger?.debug?.({
        event: "driver_availability_refresh_throttled",
        driverId,
        reason: availabilityRefreshDecision.reason,
        minIntervalMs: availabilityRefreshConfig.minIntervalMs,
        movementMeters: availabilityRefreshConfig.movementMeters,
        staleDriverMs: availabilityRefreshConfig.staleDriverMs,
      });
    }

    if (
      flags?.broadcastPublishEnabled === true &&
      flags?.rideStateRealtimeServerEnabled === true &&
      freshnessUpdated &&
      effectiveAvailable &&
      effectiveLat != null &&
      effectiveLng != null &&
      typeof realtimePublisher?.publishRideState === "function"
    ) {
      try {
        const activeRide = await rides?.getLatestActiveRideByDriver?.(driverId, [
          "accepted",
          "picked_up",
          "in_progress",
          "__unmatched_status__",
        ]);
        if (activeRide?.id && activeRide.driverId === driverId) {
          const payload = {
            rideId: activeRide.id,
            driverId,
            lat: effectiveLat,
            lng: effectiveLng,
            accuracyMeters:
              accuracyMeters != null && accuracyMeters >= 0
                ? accuracyMeters
                : null,
            sampledAt: effectiveSampledAt ?? null,
            updatedAt: effectiveReceivedAt ?? receivedAt,
          };
          const result = await realtimePublisher.publishRideState({
            rideId: activeRide.id,
            event: "driver.location_updated",
            payload,
          });
          logger?.[result?.ok ? "info" : "warn"]?.({
            event: result?.ok
              ? "driver_location_realtime_published"
              : "driver_location_realtime_publish_failed",
            rideId: activeRide.id,
            driverId,
            realtimeEvent: "driver.location_updated",
            error: result?.error ?? null,
          });
        }
      } catch (err) {
        logger?.warn?.({
          event: "driver_location_realtime_publish_failed",
          driverId,
          err: String(err),
        });
      }
    }

    return res.status(200).json({
      ok: true,
      driverId,
      applied,
      keepaliveAccepted,
      freshnessUpdated,
      available,
      receivedAt,
      heartbeatAtMs: heartbeatAtMs ?? receivedAt,
      isKeepalive,
      sampledAtMs: effectiveSampledAtMs,
      lat: effectiveLat,
      lng: effectiveLng,
      effectiveLat,
      effectiveLng,
      effectiveAvailable,
      effectiveAccuracyMeters:
        accuracyMeters != null && accuracyMeters >= 0 ? accuracyMeters : null,
      effectiveReceivedAt,
      effectiveSampledAtMs: effectiveSampledAt,
      effectiveIsKeepalive: isKeepalive,
      effectiveHeartbeatAtMs: heartbeatAtMs ?? receivedAt,
    });
  };
}

function snapshotLimitFromQuery(value) {
  const requested = asPositiveInt(value) ?? AVAILABLE_RIDES_SNAPSHOT_LIMIT_DEFAULT;
  return Math.min(AVAILABLE_RIDES_SNAPSHOT_LIMIT_MAX, requested);
}

function driverOfferToAvailableRideSnapshot(offer) {
  if (!offer) return null;
  const rideId = asNonEmptyString(offer.rideId);
  const offerId = asNonEmptyString(offer.id);
  if (!rideId || !offerId) return null;

  return {
    id: rideId,
    offerId,
    pickupName: offer.pickupName,
    pickupLat: offer.pickupLat,
    pickupLng: offer.pickupLng,
    destLat: offer.destLat,
    destLng: offer.destLng,
    destinationName: offer.destinationName,
    scheduledTimeLabel: offer.scheduledTimeLabel ?? null,
    rideType: offer.rideType ?? "private",
    seatCount: offer.seatCount ?? 1,
    passengerCount: offer.passengerCount ?? 1,
    seatCapacity: offer.seatCapacity ?? 1,
    scheduleType: offer.scheduleType ?? "on_demand",
    scheduledDate: offer.scheduledDate ?? null,
    scheduledDepartureAt: offer.scheduledDepartureAt ?? null,
    latestArrivalAt: offer.latestArrivalAt ?? null,
    dispatchAt: offer.dispatchAt ?? null,
    scheduleGroupKey: offer.scheduleGroupKey ?? null,
    driverId: offer.driverId ?? null,
    eventId: `snapshot:${offerId}`,
    notificationIdentity: offerId,
    offerIdentitySource: "hybrid_snapshot",
    createdAt: offer.createdAt ?? null,
  };
}

function getAvailableRides({ rides, workflow, hybridFlags, logger }) {
  return async (req, res) => {
    const driverId = (req.user?.uid ?? "").toString().trim();
    const flags = resolveHybridFlags(hybridFlags);

    if (flags?.driverOffersSnapshotSource === "hybrid") {
      if (!driverId) {
        return res.status(401).json({ error: "Authentication required." });
      }

      const listPendingByDriverId = workflow?.driverOffers?.listPendingByDriverId;
      if (typeof listPendingByDriverId !== "function") {
        logger?.error?.({
          event: "available_rides_hybrid_snapshot_unavailable",
          driverId,
        });
        return res.status(500).json({ error: "Driver offer snapshots are unavailable." });
      }

      try {
        const offers = await listPendingByDriverId({
          driverId,
          limit: snapshotLimitFromQuery(req.query.limit),
        });
        return res.status(200).json(
          (offers ?? [])
            .map(driverOfferToAvailableRideSnapshot)
            .filter(Boolean)
        );
      } catch (e) {
        logger?.error?.({
          event: "available_rides_hybrid_snapshot_failed",
          driverId,
          err: String(e),
        });
        return res.status(500).json({ error: "Failed to load available rides." });
      }
    }

    const lat = asNumber(req.query.lat);
    const lng = asNumber(req.query.lng);

    if (lat == null || lng == null) {
      return res
        .status(400)
        .json({ error: "Expected lat and lng query parameters." });
    }

    const { stepMeters, maxMeters, stepIntervalMs } = readMatchingConfigFromEnv();

    let waiting;
    try {
      waiting = await rides.listWaitingRides();
    } catch (_) {
      return res.status(500).json({ error: "Failed to load available rides." });
    }

    const nearby = findNearbyRidesExpanding({
      driverLat: lat,
      driverLng: lng,
      rides: waiting,
      nowMs: Date.now(),
      stepMeters,           
      maxMeters,
      stepIntervalMs,
    });

    const offers = nearby.map((ride) => {
      const rideId = ride.id;
      const notificationIdentity =
        driverId && rideId ? `${driverId}:${rideId}` : rideId;
      return {
        id: rideId,
        pickupName: ride.pickupName,
        pickupLat: ride.pickupLat,
        pickupLng: ride.pickupLng,
        destLat: ride.destLat,
        destLng: ride.destLng,
        destinationName: ride.destinationName,
        scheduledTimeLabel: ride.scheduledTimeLabel ?? null,
        rideType: ride.rideType ?? "private",
        seatCount: ride.seatCount ?? 1,
        passengerCount: ride.passengerCount ?? 1,
        seatCapacity: ride.seatCapacity ?? 1,
        scheduleType: ride.scheduleType ?? "on_demand",
        scheduledDate: ride.scheduledDate ?? null,
        scheduledDepartureAt: ride.scheduledDepartureAt ?? null,
        latestArrivalAt: ride.latestArrivalAt ?? null,
        dispatchAt: ride.dispatchAt ?? null,
        scheduleGroupKey: ride.scheduleGroupKey ?? null,
        driverId: driverId || null,
        eventId: notificationIdentity
          ? `snapshot:${notificationIdentity}`
          : null,
        notificationIdentity: notificationIdentity || null,
        offerIdentitySource: "legacy_snapshot",
        createdAt: ride.createdAt ?? null,
      };
    });

    return res.status(200).json(offers);
  };
}

module.exports = {
  postDriverLocation,
  getAvailableRides,
  driverOfferToAvailableRideSnapshot,
};
