function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function loadSupabaseCreateClient() {
  try {
    // Prefer CommonJS require when supported.
    // eslint-disable-next-line global-require
    const pkg = require("@supabase/supabase-js");
    if (pkg && typeof pkg.createClient === "function") return pkg.createClient;
  } catch (e) {
    if (e && typeof e === "object" && (e.code === "ERR_REQUIRE_ESM" || `${e}`.includes("ERR_REQUIRE_ESM"))) {
      // Fall through to dynamic import.
    } else {
      throw e;
    }
  }

  const mod = await import("@supabase/supabase-js");
  if (!mod || typeof mod.createClient !== "function") {
    throw new Error("Failed to load @supabase/supabase-js createClient.");
  }
  return mod.createClient;
}

function isUniqueViolation(error) {
  const message = (error?.message ?? "").toString().toLowerCase();
  return message.includes("duplicate key") || message.includes("unique constraint");
}

function toBool(value, defaultValue) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const t = value.trim().toLowerCase();
    if (t === "true") return true;
    if (t === "false") return false;
  }
  return defaultValue;
}

function rideToDb(ride) {
  const pickupLat = asNumber(ride.pickupLat);
  const pickupLng = asNumber(ride.pickupLng);
  if (
    pickupLat == null ||
    pickupLng == null ||
    pickupLat < -90 ||
    pickupLat > 90 ||
    pickupLng < -180 ||
    pickupLng > 180
  ) {
    throw new Error("Invalid ride pickup coordinates.");
  }

  return {
    id: ride.id,
    pickup_id: ride.pickupId ?? null,
    pickup_name: ride.pickupName,
    pickup_lat: pickupLat,
    pickup_lng: pickupLng,
    pickup_geog: ridePickupGeographyEwkt({
      pickupLat,
      pickupLng,
    }),
    destination_id: ride.destinationId ?? null,
    dest_lat: ride.destLat,
    dest_lng: ride.destLng,
    destination_name: ride.destinationName,
    status: ride.status,
    student_id: ride.studentId ?? null,
    student_name: ride.studentName ?? null,
    student_phone: ride.studentPhone ?? null,
    scheduled_time_label: ride.scheduledTimeLabel ?? null,
    driver_id: ride.driverId ?? null,
    driver_name: ride.driverName ?? null,
    driver_phone: ride.driverPhone ?? null,
    vehicle_info: ride.vehicleInfo ?? null,
    driver_to_pickup_meters: ride.driverToPickupMeters ?? null,
    pickup_to_destination_meters: ride.pickupToDestinationMeters ?? null,
    total_meters: ride.totalMeters ?? null,
    route_base_fare_naira: ride.routeBaseFareNaira ?? null,
    driver_pickup_surcharge_naira: ride.driverPickupSurchargeNaira ?? null,
    fare_naira: ride.fareNaira ?? null,
    fare_message: ride.fareMessage ?? null,
    fare_calculated_at: ride.fareCalculatedAt ?? null,
    completed_at: ride.completedAt ?? null,
    cancelled_at: ride.cancelledAt ?? null,
    created_at: ride.createdAt,
    updated_at: ride.updatedAt,
  };
}

function ridePickupGeographyEwkt({ pickupLat, pickupLng }) {
  return `SRID=4326;POINT(${pickupLng} ${pickupLat})`;
}

function rideFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    pickupId: row.pickup_id ?? null,
    pickupName: row.pickup_name,
    pickupLat: row.pickup_lat,
    pickupLng: row.pickup_lng,
    destinationId: row.destination_id ?? null,
    destLat: row.dest_lat,
    destLng: row.dest_lng,
    destinationName: row.destination_name,
    status: row.status,
    studentId: row.student_id ?? null,
    studentName: row.student_name ?? null,
    studentPhone: row.student_phone ?? null,
    scheduledTimeLabel: row.scheduled_time_label ?? null,
    driverId: row.driver_id ?? null,
    driverName: row.driver_name ?? null,
    driverPhone: row.driver_phone ?? null,
    vehicleInfo: row.vehicle_info ?? null,
    driverToPickupMeters: row.driver_to_pickup_meters ?? null,
    pickupToDestinationMeters: row.pickup_to_destination_meters ?? null,
    totalMeters: row.total_meters ?? null,
    routeBaseFareNaira: row.route_base_fare_naira ?? null,
    driverPickupSurchargeNaira: row.driver_pickup_surcharge_naira ?? null,
    fareNaira: row.fare_naira ?? null,
    fareMessage: row.fare_message ?? null,
    fareCalculatedAt: row.fare_calculated_at ?? null,
    completedAt: row.completed_at ?? null,
    cancelledAt: row.cancelled_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function pickupPointToDb(point) {
  return {
    id: point.id,
    name: point.name,
    lat: point.lat,
    lng: point.lng,
    created_at: point.createdAt,
    created_by: point.createdBy ?? null,
  };
}

function pickupPointFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    lat: row.lat,
    lng: row.lng,
    createdAt: row.created_at,
  };
}

function managedLocationFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    lat: row.lat,
    lng: row.lng,
    enabled: row.enabled === true,
    pickupEnabled: row.pickup_enabled === true,
    destinationEnabled: row.destination_enabled === true,
    sortOrder: row.sort_order ?? 0,
    updatedAt: row.updated_at ?? null,
  };
}

function driverLocationToDb(item) {
  const lat = asNumber(item.lat);
  const lng = asNumber(item.lng);
  if (lat == null || lng == null || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new Error("Invalid driver location coordinates.");
  }

  return {
    driver_id: item.driverId,
    lat,
    lng,
    location_geog: driverLocationGeographyEwkt({ lat, lng }),
    sampled_at: item.sampledAt ?? null,
    updated_at: item.updatedAt,
    available: toBool(item.available, true),
  };
}

function driverLocationGeographyEwkt({ lat, lng }) {
  return `SRID=4326;POINT(${lng} ${lat})`;
}

function driverLocationFromDb(row) {
  if (!row) return null;
  return {
    driverId: row.driver_id,
    lat: row.lat,
    lng: row.lng,
    sampledAt: row.sampled_at ?? null,
    updatedAt: row.updated_at,
    available: toBool(row.available, true),
  };
}

function availableDriverWithinRadiusFromRpc(row) {
  if (!row) return null;
  const driverId = asNonEmptyString(row.driver_id ?? row.driverId);
  const distanceMeters = asNumber(row.distance_meters ?? row.distanceMeters);
  if (!driverId || distanceMeters == null || distanceMeters < 0) return null;
  return {
    driverId,
    distanceMeters,
  };
}

function rideNotificationFromDb(row) {
  if (!row) return null;
  return {
    rideId: row.ride_id,
    driverId: row.driver_id,
    lastNotifiedStep: row.last_notified_step,
    lastNotifiedAt: row.last_notified_at,
  };
}

function rideNotificationToDb(item) {
  return {
    ride_id: item.rideId,
    driver_id: item.driverId,
    last_notified_step: item.lastNotifiedStep,
    last_notified_at: item.lastNotifiedAt,
  };
}

function routeFareFromDb(row) {
  if (!row) return null;
  return {
    pickupId: row.pickup_id,
    destinationId: row.destination_id,
    baseFareNaira: row.base_fare_naira,
    active: row.active === true,
    updatedAt: row.updated_at,
  };
}

function outboxEventFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    eventType: row.event_type,
    payloadJson: row.payload_json,
    dedupeKey: row.dedupe_key ?? null,
    status: row.status,
    attemptCount: row.attempt_count ?? 0,
    availableAt: row.available_at,
    lockedAt: row.locked_at ?? null,
    lockedBy: row.locked_by ?? null,
    lastError: row.last_error ?? null,
    createdAt: row.created_at,
    processedAt: row.processed_at ?? null,
  };
}

function driverOfferFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    rideId: row.ride_id,
    driverId: row.driver_id,
    status: row.status,
    searchStep: row.search_step,
    distanceMeters: row.distance_meters,
    pickupName: row.pickup_name,
    pickupLat: row.pickup_lat,
    pickupLng: row.pickup_lng,
    destinationName: row.destination_name,
    destLat: row.dest_lat,
    destLng: row.dest_lng,
    scheduledTimeLabel: row.scheduled_time_label ?? null,
    farePreviewNaira: row.fare_preview_naira ?? null,
    farePreviewMessage: row.fare_preview_message ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    acceptedAt: row.accepted_at ?? null,
    dismissedAt: row.dismissed_at ?? null,
    withdrawnAt: row.withdrawn_at ?? null,
  };
}

function driverOfferDraftToRpcJson(offer) {
  if (!offer || typeof offer !== "object") return {};
  return {
    driver_id: offer.driverId,
    search_step: offer.searchStep,
    distance_meters: offer.distanceMeters,
    pickup_name: offer.pickupName,
    pickup_lat: offer.pickupLat,
    pickup_lng: offer.pickupLng,
    destination_name: offer.destinationName,
    dest_lat: offer.destLat,
    dest_lng: offer.destLng,
    scheduled_time_label: offer.scheduledTimeLabel ?? null,
    fare_preview_naira: offer.farePreviewNaira ?? null,
    fare_preview_message: offer.farePreviewMessage ?? null,
  };
}

function rideSearchStateFromDb(row) {
  if (!row) return null;
  return {
    rideId: row.ride_id,
    status: row.status,
    currentStep: row.current_step,
    maxStep: row.max_step,
    currentRadiusMeters: row.current_radius_meters,
    maxRadiusMeters: row.max_radius_meters,
    notifiedDriversCount: row.notified_drivers_count ?? 0,
    lastNotifiedAt: row.last_notified_at ?? null,
    lastNotifiedStep: row.last_notified_step ?? null,
    lastExpandedAt: row.last_expanded_at ?? null,
    nextExpansionAt: row.next_expansion_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function workerRuntimeStatusFromDb(row) {
  if (!row) return null;
  return {
    workerId: row.worker_id,
    releaseEnv: row.release_env,
    status: row.status,
    processingEnabled: row.processing_enabled === true,
    startedAt: row.started_at ?? null,
    lastHeartbeatAt: row.last_heartbeat_at ?? null,
    lastClaimAt: row.last_claim_at ?? null,
    lastClaimedCount: row.last_claimed_count ?? null,
    lastProcessedEventAt: row.last_processed_event_at ?? null,
    lastProcessedEventId: row.last_processed_event_id ?? null,
    lastProcessedEventType: row.last_processed_event_type ?? null,
    lastReconcileAt: row.last_reconcile_at ?? null,
    lastReconcileDueCount: row.last_reconcile_due_count ?? null,
    lastReconcileEnqueuedCount: row.last_reconcile_enqueued_count ?? null,
    lastErrorAt: row.last_error_at ?? null,
    lastError: row.last_error ?? null,
    stopRequestedAt: row.stop_requested_at ?? null,
    stoppedAt: row.stopped_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

function subscriptionFromDb(row) {
  if (!row) return null;
  return {
    userId: row.user_id,
    billingEmail: row.billing_email,
    status: row.status,
    provider: row.provider,
    paymentPlanId: row.payment_plan_id ?? null,
    flutterwaveSubscriptionId: row.flutterwave_subscription_id ?? null,
    flutterwaveCustomerId: row.flutterwave_customer_id ?? null,
    lastTxRef: row.last_tx_ref ?? null,
    startedAt: row.started_at ?? null,
    currentPeriodEnd: row.current_period_end ?? null,
    cancelledAt: row.cancelled_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function subscriptionToDb(item) {
  return {
    user_id: item.userId,
    billing_email: item.billingEmail,
    status: item.status,
    provider: item.provider,
    payment_plan_id: item.paymentPlanId ?? null,
    flutterwave_subscription_id: item.flutterwaveSubscriptionId ?? null,
    flutterwave_customer_id: item.flutterwaveCustomerId ?? null,
    last_tx_ref: item.lastTxRef ?? null,
    started_at: item.startedAt ?? null,
    current_period_end: item.currentPeriodEnd ?? null,
    cancelled_at: item.cancelledAt ?? null,
    created_at: item.createdAt,
    updated_at: item.updatedAt,
  };
}

async function createSupabaseStores({ supabaseUrl, serviceKey, logger } = {}) {
  const createClient = await loadSupabaseCreateClient();
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  async function callApiRpc(name, args = {}) {
    const { data, error } = await supabase.schema("api").rpc(name, args);
    if (error) throw error;
    return data ?? null;
  }

  const rides = {
    async insertRide(ride) {
      const { data, error } = await supabase
        .from("rides")
        .insert([rideToDb(ride)])
        .select("*");
      if (error) throw error;
      return Array.isArray(data) && data.length > 0 ? rideFromDb(data[0]) : null;
    },
    async getRideById(id) {
      const { data, error } = await supabase
        .from("rides")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (error) throw error;
      return rideFromDb(data);
    },
    async listWaitingRides() {
      const { data, error } = await supabase
        .from("rides")
        .select("id,pickup_name,pickup_lat,pickup_lng,dest_lat,dest_lng,destination_name,status,scheduled_time_label,created_at")
        .eq("status", "waiting");
      if (error) throw error;
      return (data ?? []).map(rideFromDb).filter(Boolean);
    },
    async acceptRide({ rideId, driverId, driverName, driverPhone, vehicleInfo, updatedAt }) {
      const { data, error } = await supabase
        .from("rides")
        .update({
          status: "accepted",
          driver_id: driverId,
          driver_name: driverName,
          driver_phone: driverPhone,
          vehicle_info: vehicleInfo,
          updated_at: updatedAt,
        })
        .eq("id", rideId)
        .eq("status", "waiting")
        .select("*");
      if (error) throw error;
      return Array.isArray(data) && data.length > 0 ? rideFromDb(data[0]) : null;
    },
    async updateRideStatus({ rideId, status, updatedAt, completedAt, cancelledAt }) {
      const update = {
        status,
        updated_at: updatedAt,
      };
      if (completedAt != null) update.completed_at = completedAt;
      if (cancelledAt != null) update.cancelled_at = cancelledAt;

      const { error } = await supabase
        .from("rides")
        .update(update)
        .eq("id", rideId);
      if (error) throw error;
      return true;
    },
    async countCompletedRidesByStudent(studentId) {
      const id = asNonEmptyString(studentId);
      if (!id) return 0;

      const { count, error } = await supabase
        .from("rides")
        .select("id", { count: "exact", head: true })
        .eq("student_id", id)
        .eq("status", "completed");
      if (error) throw error;
      return count ?? 0;
    },
    async getLatestActiveRideByStudent(studentId, statuses) {
      const id = asNonEmptyString(studentId);
      if (!id || !Array.isArray(statuses) || statuses.length === 0) return null;

      const { data, error } = await supabase
        .from("rides")
        .select("*")
        .eq("student_id", id)
        .in("status", statuses)
        .order("updated_at", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return rideFromDb(data);
    },
    async getLatestActiveRideByDriver(driverId, statuses) {
      const id = asNonEmptyString(driverId);
      if (!id || !Array.isArray(statuses) || statuses.length === 0) return null;

      const { data, error } = await supabase
        .from("rides")
        .select("*")
        .eq("driver_id", id)
        .in("status", statuses)
        .order("updated_at", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return rideFromDb(data);
    },
    async listRidesByStatuses({ statuses, limit }) {
      const safeStatuses = Array.isArray(statuses)
        ? statuses
            .map((status) => asNonEmptyString(status))
            .filter(Boolean)
        : [];
      if (safeStatuses.length === 0) return [];

      const safeLimit =
        typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : 100;

      const { data, error } = await supabase
        .from("rides")
        .select("*")
        .in("status", safeStatuses)
        .order("updated_at", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(safeLimit);
      if (error) throw error;
      return (data ?? []).map(rideFromDb).filter(Boolean);
    },
    async setFareDetails({
      rideId,
      driverToPickupMeters,
      routeBaseFareNaira,
      driverPickupSurchargeNaira,
      fareNaira,
      fareMessage,
      fareCalculatedAt,
    }) {
      const now = Date.now();
      const { error } = await supabase
        .from("rides")
        .update({
          driver_to_pickup_meters: driverToPickupMeters ?? null,
          pickup_to_destination_meters: null,
          total_meters: null,
          route_base_fare_naira: routeBaseFareNaira ?? null,
          driver_pickup_surcharge_naira: driverPickupSurchargeNaira ?? null,
          fare_naira: fareNaira ?? null,
          fare_message: fareMessage ?? null,
          fare_calculated_at: fareCalculatedAt ?? null,
          updated_at: now,
        })
        .eq("id", rideId);
      if (error) throw error;
      return true;
    },
    async revertAcceptedToWaiting({ rideId, driverId, updatedAt }) {
      const { data, error } = await supabase
        .from("rides")
        .update({
          status: "waiting",
          driver_id: null,
          driver_name: null,
          driver_phone: null,
          vehicle_info: null,
          driver_to_pickup_meters: null,
          pickup_to_destination_meters: null,
          total_meters: null,
          route_base_fare_naira: null,
          driver_pickup_surcharge_naira: null,
          fare_naira: null,
          fare_message: null,
          fare_calculated_at: null,
          updated_at: updatedAt,
        })
        .eq("id", rideId)
        .eq("status", "accepted")
        .eq("driver_id", driverId)
        .select("id");
      if (error) throw error;
      return Array.isArray(data) && data.length > 0;
    },
  };

  const pickupPoints = {
    async insertPickupPoint(point) {
      const { error } = await supabase.from("pickup_points").insert([pickupPointToDb(point)]);
      if (error) throw error;
      return true;
    },
    async listPickupPoints({ sinceMs }) {
      const base = supabase
        .from("pickup_points")
        .select("id,name,lat,lng,created_at")
        .order("created_at", { ascending: false })
        .limit(2000);

      const query = typeof sinceMs === "number" && Number.isFinite(sinceMs)
        ? base.gt("created_at", sinceMs)
        : base;

      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []).map(pickupPointFromDb).filter(Boolean);
    },
  };

  const managedLocations = {
    async listEnabledLocations() {
      const { data, error } = await supabase
        .from("managed_locations")
        .select("id,name,lat,lng,enabled,pickup_enabled,destination_enabled,sort_order,updated_at")
        .eq("enabled", true)
        .order("sort_order", { ascending: true })
        .order("name", { ascending: true });
      if (error) throw error;
      return (data ?? []).map(managedLocationFromDb).filter(Boolean);
    },
  };

  const fcmTokens = {
    async upsertToken({ uid, token, platform, updatedAt }) {
      const { error } = await supabase
        .from("user_fcm_tokens")
        .upsert(
          [{ uid, token, platform: platform ?? null, updated_at: updatedAt }],
          { onConflict: "token" }
        );
      if (error) throw error;
      return true;
    },
    async tokensForUid(uid) {
      const { data, error } = await supabase
        .from("user_fcm_tokens")
        .select("token")
        .eq("uid", uid)
        .order("updated_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return (data ?? [])
        .map((r) => (r?.token ?? "").toString())
        .map((t) => t.trim())
        .filter(Boolean);
    },
    async deleteToken(token) {
      const { error } = await supabase.from("user_fcm_tokens").delete().eq("token", token);
      if (error) throw error;
      return true;
    },
  };

  const driverLocations = {
    async upsertLocation({ driverId, lat, lng, sampledAt, updatedAt, available }) {
      const { error } = await supabase
        .from("driver_locations")
        .upsert(
          [driverLocationToDb({ driverId, lat, lng, sampledAt, updatedAt, available })],
          { onConflict: "driver_id" }
        );
      if (error) throw error;
      return true;
    },
    async getByDriverId(driverId) {
      const id = (driverId ?? "").toString().trim();
      if (!id) return null;

      const { data, error } = await supabase
        .from("driver_locations")
        .select("driver_id,lat,lng,sampled_at,updated_at,available")
        .eq("driver_id", id)
        .maybeSingle();
      if (error) throw error;
      return driverLocationFromDb(data);
    },
    async listAll() {
      const { data, error } = await supabase
        .from("driver_locations")
        .select("driver_id,lat,lng,sampled_at,updated_at,available")
        .order("updated_at", { ascending: false })
        .order("driver_id", { ascending: true });
      if (error) throw error;
      return (data ?? []).map(driverLocationFromDb).filter(Boolean);
    },
    async deleteByDriverId(driverId) {
      const id = (driverId ?? "").toString().trim();
      if (!id) return true;

      const { error } = await supabase
        .from("driver_locations")
        .delete()
        .eq("driver_id", id);
      if (error) throw error;
      return true;
    },
    async listAvailableSinceInBounds({ sinceMs, minLat, maxLat, minLng, maxLng, limit }) {
      const safeSince = typeof sinceMs === "number" && Number.isFinite(sinceMs) ? sinceMs : 0;
      const safeLimit = typeof limit === "number" && Number.isFinite(limit) ? limit : 5000;

      const { data, error } = await supabase
        .from("driver_locations")
        .select("driver_id,lat,lng,sampled_at,updated_at,available")
        .eq("available", true)
        .gte("updated_at", safeSince)
        .gte("lat", minLat)
        .lte("lat", maxLat)
        .gte("lng", minLng)
        .lte("lng", maxLng)
        .limit(safeLimit);
      if (error) throw error;
      return (data ?? []).map(driverLocationFromDb).filter(Boolean);
    },
    async listAvailableWithinRadius({ pickupLat, pickupLng, radiusMeters, sinceMs, limit }) {
      const data = await callApiRpc("list_available_drivers_within_radius", {
        p_pickup_lat: pickupLat,
        p_pickup_lng: pickupLng,
        p_radius_meters: radiusMeters,
        p_since_ms: sinceMs,
        p_limit: limit,
      });
      return (data ?? []).map(availableDriverWithinRadiusFromRpc).filter(Boolean);
    },
  };

  const rideNotifications = {
    async listByRideId(rideId) {
      const id = asNonEmptyString(rideId);
      if (!id) return [];

      const { data, error } = await supabase
        .from("ride_notifications")
        .select("ride_id,driver_id,last_notified_step,last_notified_at")
        .eq("ride_id", id);
      if (error) throw error;
      return (data ?? []).map(rideNotificationFromDb).filter(Boolean);
    },
    async upsertMany(items) {
      const safeItems = Array.isArray(items)
        ? items.filter(
            (item) =>
              item &&
              asNonEmptyString(item.rideId) &&
              asNonEmptyString(item.driverId) &&
              asNumber(item.lastNotifiedStep) != null &&
              asNumber(item.lastNotifiedAt) != null
          )
        : [];
      if (safeItems.length === 0) return true;

      const payload = safeItems.map(rideNotificationToDb);
      const { error } = await supabase
        .from("ride_notifications")
        .upsert(payload, { onConflict: "ride_id,driver_id" });
      if (error) throw error;
      return true;
    },
  };

  const routeFares = {
    async getRouteFare({ pickupId, destinationId }) {
      const safePickupId = asNonEmptyString(pickupId);
      const safeDestinationId = asNonEmptyString(destinationId);
      if (!safePickupId || !safeDestinationId) return null;

      const { data, error } = await supabase
        .from("route_fares")
        .select("pickup_id,destination_id,base_fare_naira,active,updated_at")
        .eq("pickup_id", safePickupId)
        .eq("destination_id", safeDestinationId)
        .eq("active", true)
        .maybeSingle();
      if (error) throw error;
      return routeFareFromDb(data);
    },
    async upsertRouteFare({ pickupId, destinationId, baseFareNaira, active = true, updatedAt }) {
      const safePickupId = asNonEmptyString(pickupId);
      const safeDestinationId = asNonEmptyString(destinationId);
      if (!safePickupId || !safeDestinationId) {
        throw new Error("pickupId and destinationId are required for route fare upsert.");
      }

      const { error } = await supabase
        .from("route_fares")
        .upsert(
          [
            {
              pickup_id: safePickupId,
              destination_id: safeDestinationId,
              base_fare_naira: baseFareNaira,
              active: active === true,
              updated_at: updatedAt,
            },
          ],
          { onConflict: "pickup_id,destination_id" }
        );
      if (error) throw error;
      return this.getRouteFare({ pickupId: safePickupId, destinationId: safeDestinationId });
    },
  };

  const entitlements = {
    async getConfig(key) {
      const configKey = asNonEmptyString(key);
      if (!configKey) return null;

      const { data, error } = await supabase
        .from("app_config")
        .select("key,value_text,value_int,updated_at")
        .eq("key", configKey)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return {
        key: data.key,
        valueText: data.value_text ?? null,
        valueInt: data.value_int ?? null,
        updatedAt: data.updated_at ?? null,
      };
    },
    async getUserEntitlement(userId) {
      const id = asNonEmptyString(userId);
      if (!id) return null;

      const { data, error } = await supabase
        .from("user_entitlements")
        .select("user_id,free_completed_rides_limit,paywall_disabled,updated_at")
        .eq("user_id", id)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return {
        userId: data.user_id,
        freeCompletedRidesLimit: data.free_completed_rides_limit ?? null,
        paywallDisabled: data.paywall_disabled === true,
        updatedAt: data.updated_at ?? null,
      };
    },
  };

  const subscriptions = {
    async getByUserId(userId) {
      const id = asNonEmptyString(userId);
      if (!id) return null;

      const { data, error } = await supabase
        .from("subscriptions")
        .select("*")
        .eq("user_id", id)
        .maybeSingle();
      if (error) throw error;
      return subscriptionFromDb(data);
    },
    async getByBillingEmail(billingEmail) {
      const email = asNonEmptyString(billingEmail);
      if (!email) return null;

      const { data, error } = await supabase
        .from("subscriptions")
        .select("*")
        .eq("billing_email", email)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return subscriptionFromDb(data);
    },
    async getByTxRef(txRef) {
      const reference = asNonEmptyString(txRef);
      if (!reference) return null;

      const { data, error } = await supabase
        .from("subscriptions")
        .select("*")
        .eq("last_tx_ref", reference)
        .maybeSingle();
      if (error) throw error;
      return subscriptionFromDb(data);
    },
    async getByFlutterwaveSubscriptionId(subscriptionId) {
      const id = asNumber(subscriptionId);
      if (id == null) return null;

      const { data, error } = await supabase
        .from("subscriptions")
        .select("*")
        .eq("flutterwave_subscription_id", id)
        .maybeSingle();
      if (error) throw error;
      return subscriptionFromDb(data);
    },
    async upsert(item) {
      const { error } = await supabase
        .from("subscriptions")
        .upsert([subscriptionToDb(item)], { onConflict: "user_id" });
      if (error) throw error;
      return this.getByUserId(item.userId);
    },
    async markActive(item) {
      const { error } = await supabase
        .from("subscriptions")
        .update({
          billing_email: item.billingEmail,
          status: "active",
          payment_plan_id: item.paymentPlanId ?? null,
          flutterwave_subscription_id: item.flutterwaveSubscriptionId ?? null,
          flutterwave_customer_id: item.flutterwaveCustomerId ?? null,
          last_tx_ref: item.lastTxRef ?? null,
          started_at: item.startedAt ?? null,
          current_period_end: item.currentPeriodEnd ?? null,
          cancelled_at: null,
          updated_at: item.updatedAt,
        })
        .eq("user_id", item.userId);
      if (error) throw error;
      return this.getByUserId(item.userId);
    },
    async markCancelled({ userId, updatedAt, cancelledAt }) {
      const { error } = await supabase
        .from("subscriptions")
        .update({
          status: "cancelled",
          cancelled_at: cancelledAt ?? updatedAt,
          updated_at: updatedAt,
        })
        .eq("user_id", userId);
      if (error) throw error;
      return this.getByUserId(userId);
    },
    async markPastDue({ userId, updatedAt }) {
      const { error } = await supabase
        .from("subscriptions")
        .update({
          status: "past_due",
          updated_at: updatedAt,
        })
        .eq("user_id", userId);
      if (error) throw error;
      return this.getByUserId(userId);
    },
    async markInactive({ userId, updatedAt }) {
      const { error } = await supabase
        .from("subscriptions")
        .update({
          status: "inactive",
          current_period_end: null,
          cancelled_at: null,
          updated_at: updatedAt,
        })
        .eq("user_id", userId);
      if (error) throw error;
      return this.getByUserId(userId);
    },
  };

  const billingEvents = {
    async insertEvent(item) {
      let payloadJson = item.payloadJson;
      try {
        payloadJson = JSON.parse(item.payloadJson);
      } catch (_) {}
      const { error } = await supabase.from("billing_events").upsert(
        [
          {
            id: item.id,
            user_id: item.userId ?? null,
            subscription_user_id: item.subscriptionUserId ?? null,
            event_type: item.eventType,
            provider: item.provider,
            tx_ref: item.txRef ?? null,
            flutterwave_transaction_id: item.flutterwaveTransactionId ?? null,
            payload_json: payloadJson,
            created_at: item.createdAt,
          },
        ],
        { onConflict: "id" }
      );
      if (error) throw error;
      return true;
    },
  };

  const runtime = {
    async ping() {
      return callApiRpc("check_system_health", {});
    },
    async getOutboxMetrics({ now }) {
      return callApiRpc("get_outbox_runtime_metrics", {
        p_now: now,
      });
    },
    async listWorkerStatuses({ limit } = {}) {
      const data = await callApiRpc("list_worker_runtime_status", {
        p_limit: limit ?? 10,
      });
      return (data ?? []).map(workerRuntimeStatusFromDb).filter(Boolean);
    },
    async upsertWorkerStatus(status) {
      return callApiRpc("upsert_worker_runtime_status", {
        p_worker_id: status.workerId,
        p_release_env: status.releaseEnv,
        p_status: status.status,
        p_processing_enabled: status.processingEnabled === true,
        p_started_at: status.startedAt ?? null,
        p_last_heartbeat_at: status.lastHeartbeatAt ?? null,
        p_last_claim_at: status.lastClaimAt ?? null,
        p_last_claimed_count: status.lastClaimedCount ?? null,
        p_last_processed_event_at: status.lastProcessedEventAt ?? null,
        p_last_processed_event_id: status.lastProcessedEventId ?? null,
        p_last_processed_event_type: status.lastProcessedEventType ?? null,
        p_last_reconcile_at: status.lastReconcileAt ?? null,
        p_last_reconcile_due_count: status.lastReconcileDueCount ?? null,
        p_last_reconcile_enqueued_count: status.lastReconcileEnqueuedCount ?? null,
        p_last_error_at: status.lastErrorAt ?? null,
        p_last_error: status.lastError ?? null,
        p_stop_requested_at: status.stopRequestedAt ?? null,
        p_stopped_at: status.stoppedAt ?? null,
        p_updated_at: status.updatedAt,
      });
    },
  };

  const workflow = {
    rides: {
      async createRideRequest({
        rideId,
        pickupId,
        pickupName,
        pickupLat,
        pickupLng,
        destinationId,
        destLat,
        destLng,
        destinationName,
        studentId,
        studentName,
        studentPhone,
        scheduledTimeLabel,
        createdAt,
        updatedAt,
        stepMeters,
        maxMeters,
        stepIntervalMs,
      }) {
        return callApiRpc("create_ride_request", {
          p_ride_id: rideId,
          p_pickup_id: pickupId ?? null,
          p_pickup_name: pickupName,
          p_pickup_lat: pickupLat,
          p_pickup_lng: pickupLng,
          p_destination_id: destinationId ?? null,
          p_dest_lat: destLat,
          p_dest_lng: destLng,
          p_destination_name: destinationName,
          p_student_id: studentId ?? null,
          p_student_name: studentName ?? null,
          p_student_phone: studentPhone ?? null,
          p_scheduled_time_label: scheduledTimeLabel ?? null,
          p_created_at: createdAt,
          p_updated_at: updatedAt,
          p_step_meters: stepMeters,
          p_max_meters: maxMeters,
          p_step_interval_ms: stepIntervalMs,
        });
      },
      async claimRideAcceptance({
        rideId,
        driverId,
        driverName,
        driverPhone,
        vehicleInfo,
        updatedAt,
      }) {
        return callApiRpc("claim_ride_acceptance", {
          p_ride_id: rideId,
          p_driver_id: driverId,
          p_driver_name: driverName,
          p_driver_phone: driverPhone,
          p_vehicle_info: vehicleInfo,
          p_updated_at: updatedAt,
        });
      },
      async requeueAcceptedRide({
        rideId,
        driverId,
        updatedAt,
        stepMeters,
        maxMeters,
        stepIntervalMs,
      }) {
        return callApiRpc("requeue_accepted_ride", {
          p_ride_id: rideId,
          p_driver_id: driverId,
          p_updated_at: updatedAt,
          p_step_meters: stepMeters,
          p_max_meters: maxMeters,
          p_step_interval_ms: stepIntervalMs,
        });
      },
      async cancelWaitingOrAcceptedRide({
        rideId,
        cancelledBy,
        updatedAt,
        cancelledAt,
      }) {
        return callApiRpc("cancel_waiting_or_accepted_ride", {
          p_ride_id: rideId,
          p_cancelled_by: cancelledBy,
          p_updated_at: updatedAt,
          p_cancelled_at: cancelledAt,
        });
      },
      async completeActiveRide({ rideId, driverId, updatedAt, completedAt }) {
        return callApiRpc("complete_active_ride", {
          p_ride_id: rideId,
          p_driver_id: driverId,
          p_updated_at: updatedAt,
          p_completed_at: completedAt,
        });
      },
      async updateActiveRideProgress({ rideId, driverId, status, updatedAt }) {
        return callApiRpc("update_active_ride_progress", {
          p_ride_id: rideId,
          p_driver_id: driverId,
          p_status: status,
          p_updated_at: updatedAt,
        });
      },
    },
    outbox: {
      async enqueueEvent({
        aggregateType,
        aggregateId,
        eventType,
        payloadJson,
        dedupeKey,
        availableAt,
        createdAt,
      }) {
        return callApiRpc("enqueue_outbox_event", {
          p_aggregate_type: aggregateType,
          p_aggregate_id: aggregateId,
          p_event_type: eventType,
          p_payload_json: payloadJson ?? {},
          p_dedupe_key: dedupeKey ?? null,
          p_available_at: availableAt,
          p_created_at: createdAt,
        });
      },
      async claimBatch({ workerId, now, limit }) {
        const data = await callApiRpc("claim_outbox_batch", {
          p_worker_id: workerId,
          p_now: now,
          p_limit: limit,
        });
        return (data ?? []).map(outboxEventFromDb).filter(Boolean);
      },
      async completeEvent({ eventId, workerId, processedAt }) {
        return callApiRpc("complete_outbox_event", {
          p_event_id: eventId,
          p_worker_id: workerId,
          p_processed_at: processedAt,
        });
      },
      async failEvent({ eventId, workerId, availableAt, lastError }) {
        return callApiRpc("fail_outbox_event", {
          p_event_id: eventId,
          p_worker_id: workerId,
          p_available_at: availableAt,
          p_last_error: lastError,
        });
      },
    },
    driverOffers: {
      async listByRideId(rideId) {
        const data = await callApiRpc("list_driver_offers_for_ride", {
          p_ride_id: rideId,
        });
        return (data ?? []).map(driverOfferFromDb).filter(Boolean);
      },
      async listPendingByDriverId({ driverId, limit }) {
        const data = await callApiRpc("list_pending_driver_offers", {
          p_driver_id: driverId,
          p_limit: limit,
        });
        return (data ?? []).map(driverOfferFromDb).filter(Boolean);
      },
    },
    rideSearchState: {
      async getByRideId(rideId) {
        const data = await callApiRpc("get_ride_search_state", {
          p_ride_id: rideId,
        });
        if (Array.isArray(data)) {
          return rideSearchStateFromDb(data[0] ?? null);
        }
        return rideSearchStateFromDb(data);
      },
      async listDue({ now, limit }) {
        const data = await callApiRpc("list_due_ride_search_states", {
          p_now: now,
          p_limit: limit,
        });
        return (data ?? []).map(rideSearchStateFromDb).filter(Boolean);
      },
      async applyDispatch({
        rideId,
        searchStatus = "searching",
        currentStep,
        currentRadiusMeters,
        nextExpansionAt,
        updatedAt,
        lastExpandedAt = null,
        notificationStep = null,
        notificationAt = null,
        offers = [],
      }) {
        const result = await callApiRpc("apply_search_dispatch", {
          p_ride_id: rideId,
          p_search_status: searchStatus,
          p_current_step: currentStep,
          p_current_radius_meters: currentRadiusMeters,
          p_next_expansion_at: nextExpansionAt ?? null,
          p_updated_at: updatedAt,
          p_last_expanded_at: lastExpandedAt,
          p_notification_step: notificationStep,
          p_notification_at: notificationAt,
          p_offers: Array.isArray(offers) ? offers.map(driverOfferDraftToRpcJson) : [],
        });
        return {
          ok: result?.ok === true,
          rideId: result?.rideId ?? rideId,
          insertedCount: Number(result?.insertedCount ?? 0),
          insertedOffers: Array.isArray(result?.insertedOffers)
            ? result.insertedOffers.map((item) => ({
                id: item.id,
                rideId: item.rideId,
                driverId: item.driverId,
                status: item.status,
                searchStep: item.searchStep,
                distanceMeters: item.distanceMeters,
                pickupName: item.pickupName,
                pickupLat: item.pickupLat,
                pickupLng: item.pickupLng,
                destinationName: item.destinationName,
                destLat: item.destLat,
                destLng: item.destLng,
                scheduledTimeLabel: item.scheduledTimeLabel ?? null,
                farePreviewNaira: item.farePreviewNaira ?? null,
                farePreviewMessage: item.farePreviewMessage ?? null,
                createdAt: item.createdAt,
                updatedAt: item.updatedAt,
              }))
            : [],
          searchState: result?.searchState ?? null,
        };
      },
    },
  };

  logger?.info?.({ event: "storage_ready", mode: "supabase" });

  return {
    rides,
    pickupPoints,
    managedLocations,
    fcmTokens,
    entitlements,
    subscriptions,
    billingEvents,
    routeFares,
    driverLocations,
    rideNotifications,
    runtime,
    workflow,
    // Keeping signature consistent with sqliteStores.
    close: () => {},
  };
}

module.exports = {
  createSupabaseStores,
  isUniqueViolation,
  asNonEmptyString,
  availableDriverWithinRadiusFromRpc,
  driverLocationGeographyEwkt,
  driverLocationToDb,
  driverOfferDraftToRpcJson,
  ridePickupGeographyEwkt,
  rideToDb,
};
