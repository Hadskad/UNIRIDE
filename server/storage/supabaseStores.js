const { apiObservability } = require("../services/apiObservability");
const { getRequestContext } = require("../requestContext");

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

function asScheduleType(value) {
  return value === "scheduled" ? "scheduled" : "on_demand";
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
    ride_type: ride.rideType ?? "private",
    seat_count: ride.seatCount ?? 1,
    seat_capacity: ride.seatCapacity ?? 1,
    passenger_count: ride.passengerCount ?? 1,
    schedule_type: asScheduleType(ride.scheduleType),
    scheduled_date: ride.scheduledDate ?? null,
    scheduled_departure_at: ride.scheduledDepartureAt ?? null,
    latest_arrival_at: ride.latestArrivalAt ?? null,
    dispatch_at: ride.dispatchAt ?? null,
    schedule_group_key: ride.scheduleGroupKey ?? null,
    student_status_detail: ride.studentStatusDetail ?? null,
    grace_window_ends_at: ride.graceWindowEndsAt ?? null,
    keep_waiting_until: ride.keepWaitingUntil ?? null,
    driver_assignment_failure_started_at:
      ride.driverAssignmentFailureStartedAt ?? null,
    keep_waiting_closed_at: ride.keepWaitingClosedAt ?? null,
    suggested_alternatives: Array.isArray(ride.suggestedAlternatives)
      ? ride.suggestedAlternatives
      : [],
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
    rideType: row.ride_type ?? "private",
    seatCount: row.seat_count ?? 1,
    seatCapacity: row.seat_capacity ?? 1,
    passengerCount: row.passenger_count ?? 1,
    scheduleType: asScheduleType(row.schedule_type),
    scheduledDate: row.scheduled_date ?? null,
    scheduledDepartureAt: row.scheduled_departure_at ?? null,
    latestArrivalAt: row.latest_arrival_at ?? null,
    dispatchAt: row.dispatch_at ?? null,
    scheduleGroupKey: row.schedule_group_key ?? null,
    studentStatusDetail: row.student_status_detail ?? null,
    graceWindowEndsAt: row.grace_window_ends_at ?? null,
    keepWaitingUntil: row.keep_waiting_until ?? null,
    driverAssignmentFailureStartedAt:
      row.driver_assignment_failure_started_at ?? null,
    keepWaitingClosedAt: row.keep_waiting_closed_at ?? null,
    suggestedAlternatives: Array.isArray(row.suggested_alternatives)
      ? row.suggested_alternatives
      : [],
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
    stateVersion: row.ride_state_version ?? row.state_version ?? 0,
    passengerId: row.passenger_id ?? null,
    passengerStatus: row.passenger_status ?? null,
    passengerSeatCount: row.passenger_seat_count ?? null,
    passengerPaymentStatus: row.passenger_payment_status ?? null,
    passengerPayableAmountNaira: row.passenger_payable_amount_naira ?? null,
    passengerNoShowGraceStartedAt: row.passenger_no_show_grace_started_at ?? null,
    passengerNoShowGraceEndsAt: row.passenger_no_show_grace_ends_at ?? null,
    passengerStudentName: row.passenger_student_name ?? null,
    passengerStudentPhone: row.passenger_student_phone ?? null,
    passengerCreatedAt: row.passenger_created_at ?? null,
    passengerUpdatedAt: row.passenger_updated_at ?? null,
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
    lockToken: row.lock_token ?? null,
    lastError: row.last_error ?? null,
    createdAt: row.created_at,
    processedAt: row.processed_at ?? null,
  };
}

function notificationAttemptFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    recipientId: row.recipient_id,
    notificationType: row.notification_type,
    rideId: row.ride_id ?? null,
    eventType: row.event_type ?? null,
    dedupeKey: row.dedupe_key,
    notification: row.notification_json ?? {},
    data: row.data_json ?? {},
    android: row.android_json ?? null,
    apns: row.apns_json ?? null,
    targetTokens: Array.isArray(row.target_tokens_json) ? row.target_tokens_json : [],
    status: row.status,
    attemptCount: row.attempt_count ?? 0,
    maxAttempts: row.max_attempts ?? 5,
    availableAt: row.available_at,
    lockedAt: row.locked_at ?? null,
    lockedBy: row.locked_by ?? null,
    lockToken: row.lock_token ?? null,
    lastError: row.last_error ?? null,
    lastErrorCode: row.last_error_code ?? null,
    lastAttemptAt: row.last_attempt_at ?? null,
    sentAt: row.sent_at ?? null,
    expiresAt: row.expires_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function campaignNotificationRunFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    campaignKey: row.campaign_key,
    slot: row.slot,
    localDate: row.local_date,
    status: row.status,
    dueAt: row.due_at,
    expiresAt: row.expires_at ?? null,
    lockedAt: row.locked_at ?? null,
    lockedBy: row.locked_by ?? null,
    scannedCount: Number(row.scanned_count ?? 0),
    sentCount: Number(row.sent_count ?? 0),
    failedCount: Number(row.failed_count ?? 0),
    lastError: row.last_error ?? null,
    completedAt: row.completed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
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
    rideType: row.ride_type ?? "private",
    seatCount: row.seat_count ?? 1,
    passengerCount: row.passenger_count ?? 1,
    seatCapacity: row.seat_capacity ?? 1,
    scheduleType: asScheduleType(row.schedule_type),
    scheduledDate: row.scheduled_date ?? null,
    scheduledDepartureAt: row.scheduled_departure_at ?? null,
    latestArrivalAt: row.latest_arrival_at ?? null,
    dispatchAt: row.dispatch_at ?? null,
    scheduleGroupKey: row.schedule_group_key ?? null,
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

function ridePassengerFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    rideId: row.ride_id,
    studentId: row.student_id ?? null,
    studentName: row.student_name ?? null,
    studentPhone: row.student_phone ?? null,
    seatCount: row.seat_count ?? 1,
    paymentStatus: row.payment_status ?? null,
    payableAmountNaira: row.payable_amount_naira ?? null,
    status: row.status,
    noShowGraceStartedAt: row.no_show_grace_started_at ?? null,
    noShowGraceEndsAt: row.no_show_grace_ends_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isSharedScheduledRideRecord(ride) {
  return (
    !!ride &&
    (ride.rideType ?? "private") === "shared" &&
    (ride.scheduleType ?? "on_demand") === "scheduled"
  );
}

function mergeRidePassengerScope(ride, passenger) {
  if (!isSharedScheduledRideRecord(ride) || !passenger) {
    return ride;
  }
  return {
    ...ride,
    passengerId: passenger.id ?? ride.passengerId ?? null,
    passengerStatus: passenger.status ?? ride.passengerStatus ?? null,
    passengerSeatCount: passenger.seatCount ?? ride.passengerSeatCount ?? null,
    passengerPaymentStatus:
      passenger.paymentStatus ?? ride.passengerPaymentStatus ?? null,
    passengerPayableAmountNaira:
      passenger.payableAmountNaira ?? ride.passengerPayableAmountNaira ?? null,
    passengerStudentName:
      passenger.studentName ?? ride.passengerStudentName ?? ride.studentName ?? null,
    passengerStudentPhone:
      passenger.studentPhone ?? ride.passengerStudentPhone ?? ride.studentPhone ?? null,
    passengerNoShowGraceStartedAt:
      passenger.noShowGraceStartedAt ?? ride.passengerNoShowGraceStartedAt ?? null,
    passengerNoShowGraceEndsAt:
      passenger.noShowGraceEndsAt ?? ride.passengerNoShowGraceEndsAt ?? null,
    passengerCreatedAt: passenger.createdAt ?? ride.passengerCreatedAt ?? null,
    passengerUpdatedAt: passenger.updatedAt ?? ride.passengerUpdatedAt ?? null,
  };
}

async function loadPassengerScopeForRide({ supabase, rideId, studentId, activeOnly = false }) {
  const safeRideId = asNonEmptyString(rideId);
  const safeStudentId = asNonEmptyString(studentId);
  if (!safeRideId || !safeStudentId) return null;

  let query = supabase
    .from("ride_passengers")
    .select(
      [
        "id",
        "ride_id",
        "student_id",
        "student_name",
        "student_phone",
        "seat_count",
        "payment_status",
        "payable_amount_naira",
        "status",
        "no_show_grace_started_at",
        "no_show_grace_ends_at",
        "created_at",
        "updated_at",
      ].join(",")
    )
    .eq("ride_id", safeRideId)
    .eq("student_id", safeStudentId)
    .order("created_at", { ascending: false })
    .limit(1);
  if (activeOnly) {
    query = query.eq("status", "active");
  }

  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return ridePassengerFromDb(data);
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
    ride_type: offer.rideType ?? "private",
    seat_count: offer.seatCount ?? 1,
    passenger_count: offer.passengerCount ?? 1,
    seat_capacity: offer.seatCapacity ?? 1,
    schedule_type: asScheduleType(offer.scheduleType),
    scheduled_date: offer.scheduledDate ?? null,
    scheduled_departure_at: offer.scheduledDepartureAt ?? null,
    latest_arrival_at: offer.latestArrivalAt ?? null,
    dispatch_at: offer.dispatchAt ?? null,
    schedule_group_key: offer.scheduleGroupKey ?? null,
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
    const startedAt = Date.now();
    try {
      const { data, error } = await supabase.schema("api").rpc(name, args);
      if (error) throw error;

      const durationMs = Math.max(0, Date.now() - startedAt);
      apiObservability.recordRpcResult({
        rpcName: name,
        ok: true,
        durationMs,
      });
      logger?.info?.({
        event: "supabase_rpc_completed",
        requestId: getRequestContext()?.requestId ?? null,
        rpcName: name,
        ok: true,
        durationMs,
      });
      return data ?? null;
    } catch (error) {
      const durationMs = Math.max(0, Date.now() - startedAt);
      const errorCode = error?.code ?? error?.name ?? "unknown";
      apiObservability.recordRpcResult({
        rpcName: name,
        ok: false,
        durationMs,
        errorCode,
      });
      logger?.warn?.({
        event: "supabase_rpc_completed",
        requestId: getRequestContext()?.requestId ?? null,
        rpcName: name,
        ok: false,
        durationMs,
        errorCode,
      });
      throw error;
    }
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
        .select(
          [
            "id",
            "pickup_id",
            "pickup_name",
            "pickup_lat",
            "pickup_lng",
            "destination_id",
            "dest_lat",
            "dest_lng",
            "destination_name",
            "status",
            "ride_type",
            "seat_count",
            "seat_capacity",
            "passenger_count",
            "scheduled_time_label",
            "schedule_type",
            "scheduled_date",
            "scheduled_departure_at",
            "latest_arrival_at",
            "dispatch_at",
            "schedule_group_key",
            "created_at",
            "updated_at",
          ].join(",")
        )
        .eq("status", "waiting");
      if (error) throw error;
      return (data ?? []).map(rideFromDb).filter(Boolean);
    },
    async acceptRide({ rideId, driverId, driverName, driverPhone, vehicleInfo, updatedAt }) {
      const result = await callApiRpc("legacy_accept_ride", {
        p_ride_id: rideId,
        p_driver_id: driverId,
        p_driver_name: driverName,
        p_driver_phone: driverPhone,
        p_vehicle_info: vehicleInfo,
        p_updated_at: updatedAt,
      });
      if (result?.ok !== true) return null;
      return rides.getRideById(rideId);
    },
    async updateRideStatus({ rideId, status, updatedAt, completedAt, cancelledAt }) {
      const result = await callApiRpc("legacy_update_ride_status", {
        p_ride_id: rideId,
        p_status: status,
        p_updated_at: updatedAt,
        p_completed_at: completedAt ?? null,
        p_cancelled_at: cancelledAt ?? null,
      });
      return result?.ok === true;
    },
    async markStudentNoShow({
      rideId,
      driverId,
      updatedAt,
      graceWindowEndsAt,
    }) {
      const result = await callApiRpc("mark_student_no_show", {
        p_ride_id: rideId,
        p_driver_id: driverId,
        p_updated_at: updatedAt,
        p_grace_window_ends_at: graceWindowEndsAt,
      });
      return result?.ok === true;
    },
    async adminPatchScheduledAuditFields({
      rideId,
      status,
      studentStatusDetail,
      graceWindowEndsAt,
      keepWaitingUntil,
      driverAssignmentFailureStartedAt,
      suggestedAlternatives,
      scheduledDate,
      scheduledDepartureAt,
      latestArrivalAt,
      dispatchAt,
      scheduleGroupKey,
      scheduledTimeLabel,
      updatedAt,
    }) {
      const { error } = await supabase
        .from("rides")
        .update({
          status,
          student_status_detail: studentStatusDetail ?? null,
          grace_window_ends_at: graceWindowEndsAt ?? null,
          keep_waiting_until: keepWaitingUntil ?? null,
          driver_assignment_failure_started_at:
            driverAssignmentFailureStartedAt ?? null,
          keep_waiting_closed_at: null,
          suggested_alternatives: Array.isArray(suggestedAlternatives)
            ? suggestedAlternatives
            : [],
          scheduled_date: scheduledDate ?? null,
          scheduled_departure_at: scheduledDepartureAt ?? null,
          latest_arrival_at: latestArrivalAt ?? null,
          dispatch_at: dispatchAt ?? null,
          schedule_group_key: scheduleGroupKey ?? null,
          scheduled_time_label: scheduledTimeLabel ?? null,
          completed_at: null,
          cancelled_at: null,
          updated_at: updatedAt,
        })
        .eq("id", rideId)
        .eq("schedule_type", "scheduled");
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
      const direct = rideFromDb(data);
      if (direct) {
        if (!isSharedScheduledRideRecord(direct)) return direct;
        return mergeRidePassengerScope(
          direct,
          await loadPassengerScopeForRide({
            supabase,
            rideId: direct.id,
            studentId: id,
            activeOnly: true,
          })
        );
      }

      const { data: passengerRows, error: passengerError } = await supabase
        .from("ride_passengers")
        .select(
          [
            "id",
            "ride_id",
            "status",
            "seat_count",
            "payment_status",
            "payable_amount_naira",
            "student_name",
            "student_phone",
            "no_show_grace_started_at",
            "no_show_grace_ends_at",
            "created_at",
            "updated_at",
          ].join(",")
        )
        .eq("student_id", id)
        .eq("status", "active")
        .limit(20);
      if (passengerError) throw passengerError;

      const rideIds = (passengerRows ?? [])
        .map((row) => asNonEmptyString(row?.ride_id))
        .filter(Boolean);
      if (rideIds.length === 0) return direct;
      const passengerByRideId = new Map(
        (passengerRows ?? [])
          .map((row) => [asNonEmptyString(row?.ride_id), row])
          .filter(([rideId]) => Boolean(rideId))
      );

      const { data: passengerRides, error: ridesError } = await supabase
        .from("rides")
        .select("*")
        .in("id", rideIds)
        .in("status", statuses)
        .order("updated_at", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(1);
      if (ridesError) throw ridesError;
      const passengerRide = (passengerRides ?? [])[0] ?? null;
      const mappedRide = rideFromDb(passengerRide);
      if (!mappedRide) return null;
      const passenger = passengerByRideId.get(mappedRide.id);
      if (!passenger) return mappedRide;
      return mergeRidePassengerScope(mappedRide, ridePassengerFromDb(passenger));
    },
    async getActiveRidePaymentContextByStudent(studentId, statuses) {
      const id = asNonEmptyString(studentId);
      const normalizedStatuses = Array.isArray(statuses)
        ? statuses.map(asNonEmptyString).filter(Boolean)
        : [];
      if (!id || normalizedStatuses.length === 0) {
        return { hasActiveRide: false, rideId: null, rideStatus: null };
      }

      const result = await callApiRpc("get_student_active_ride_payment_context", {
        p_student_id: id,
        p_active_statuses: normalizedStatuses,
      });
      return {
        hasActiveRide: result?.hasActiveRide === true,
        rideId: asNonEmptyString(result?.rideId),
        rideStatus: asNonEmptyString(result?.rideStatus),
      };
    },
    async getActiveRidePaymentContextByStudentAndDriver(
      studentId,
      driverId,
      statuses
    ) {
      const normalizedStudentId = asNonEmptyString(studentId);
      const normalizedDriverId = asNonEmptyString(driverId);
      const normalizedStatuses = Array.isArray(statuses)
        ? statuses.map(asNonEmptyString).filter(Boolean)
        : [];
      if (
        !normalizedStudentId ||
        !normalizedDriverId ||
        normalizedStatuses.length === 0
      ) {
        return { hasActiveRide: false, rideId: null, rideStatus: null };
      }

      const result = await callApiRpc(
        "get_student_driver_active_ride_payment_context",
        {
          p_student_id: normalizedStudentId,
          p_driver_id: normalizedDriverId,
          p_active_statuses: normalizedStatuses,
        }
      );
      return {
        hasActiveRide: result?.hasActiveRide === true,
        rideId: asNonEmptyString(result?.rideId),
        rideStatus: asNonEmptyString(result?.rideStatus),
      };
    },
    async getCurrentOrLatestScheduledRideByStudent(studentId, activeStatuses) {
      const id = asNonEmptyString(studentId);
      if (!id) return null;

      const activeRide = await this.getLatestActiveRideByStudent(id, activeStatuses);
      if (activeRide) return activeRide;

      const scheduledRide = rideFromDb(
        await callApiRpc("get_current_or_latest_scheduled_ride", {
          p_student_id: id,
        })
      );
      if (!scheduledRide) return null;
      if (!isSharedScheduledRideRecord(scheduledRide) || scheduledRide.passengerId) {
        return scheduledRide;
      }
      return mergeRidePassengerScope(
        scheduledRide,
        await loadPassengerScopeForRide({
          supabase,
          rideId: scheduledRide.id,
          studentId: id,
        })
      );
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
    async listRidesByDriver(driverId, statuses, limit) {
      const id = asNonEmptyString(driverId);
      const safeStatuses = Array.isArray(statuses)
        ? statuses
            .map((status) => asNonEmptyString(status))
            .filter(Boolean)
        : [];
      if (!id || safeStatuses.length === 0) return [];

      const safeLimit =
        typeof limit === "number" && Number.isFinite(limit)
          ? Math.max(1, Math.trunc(limit))
          : 100;

      const { data, error } = await supabase
        .from("rides")
        .select("*")
        .eq("driver_id", id)
        .in("status", safeStatuses)
        .order("updated_at", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(safeLimit);
      if (error) throw error;
      return (data ?? []).map(rideFromDb).filter(Boolean);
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
      const result = await callApiRpc("set_ride_fare_details", {
        p_ride_id: rideId,
        p_driver_to_pickup_meters: driverToPickupMeters ?? null,
        p_route_base_fare_naira: routeBaseFareNaira ?? null,
        p_driver_pickup_surcharge_naira: driverPickupSurchargeNaira ?? null,
        p_fare_naira: fareNaira ?? null,
        p_fare_message: fareMessage ?? null,
        p_fare_calculated_at: fareCalculatedAt ?? null,
        p_updated_at: now,
      });
      return result?.ok === true;
    },
    async revertAcceptedToWaiting({ rideId, driverId, updatedAt }) {
      const result = await callApiRpc("legacy_revert_accepted_to_waiting", {
        p_ride_id: rideId,
        p_driver_id: driverId,
        p_updated_at: updatedAt,
      });
      return result?.ok === true;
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

  const ridePassengers = {
    async listByRideId(rideId) {
      const id = asNonEmptyString(rideId);
      if (!id) return [];
      const { data, error } = await supabase
        .from("ride_passengers")
        .select("*")
        .eq("ride_id", id)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []).map(ridePassengerFromDb).filter(Boolean);
    },
    async listActiveByRideId(rideId) {
      const id = asNonEmptyString(rideId);
      if (!id) return [];
      const { data, error } = await supabase
        .from("ride_passengers")
        .select("*")
        .eq("ride_id", id)
        .eq("status", "active")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []).map(ridePassengerFromDb).filter(Boolean);
    },
    async getByRideAndId({ rideId, passengerId }) {
      const safeRideId = asNonEmptyString(rideId);
      const safePassengerId = asNonEmptyString(passengerId);
      if (!safeRideId || !safePassengerId) return null;
      const { data, error } = await supabase
        .from("ride_passengers")
        .select("*")
        .eq("ride_id", safeRideId)
        .eq("id", safePassengerId)
        .maybeSingle();
      if (error) throw error;
      return ridePassengerFromDb(data);
    },
    async getByRideAndStudent({ rideId, studentId }) {
      return loadPassengerScopeForRide({ supabase, rideId, studentId });
    },
    async startNoShowGrace({ rideId, passengerId, driverId, updatedAt, graceWindowEndsAt }) {
      const result = await callApiRpc("start_passenger_no_show_grace", {
        p_ride_id: rideId,
        p_passenger_id: passengerId,
        p_driver_id: driverId,
        p_updated_at: updatedAt,
        p_grace_window_ends_at: graceWindowEndsAt,
      });
      return {
        ok: result?.ok === true,
        reason: result?.reason ?? null,
        graceWindowEndsAt: result?.graceWindowEndsAt ?? null,
        alreadyStarted: result?.alreadyStarted === true,
      };
    },
    async markNoShow({ rideId, passengerId, driverId, updatedAt }) {
      const result = await callApiRpc("mark_passenger_no_show", {
        p_ride_id: rideId,
        p_passenger_id: passengerId,
        p_driver_id: driverId,
        p_updated_at: updatedAt,
      });
      return {
        ok: result?.ok === true,
        reason: result?.reason ?? null,
        terminalRide: result?.terminalRide === true,
      };
    },
  };

  const fcmTokens = {
    async upsertToken({ uid, token, platform, updatedAt, audience }) {
      const row = {
        uid,
        token,
        platform: platform ?? null,
        updated_at: updatedAt,
        audience: audience ?? null,
      };
      const { error } = await supabase
        .from("user_fcm_tokens")
        .upsert([row], { onConflict: "token" });
      if (error) {
        const missingAudienceColumn =
          error.code === "42703" || (error.message ?? "").toString().includes("audience");
        if (!missingAudienceColumn) throw error;
        const fallbackRow = { ...row };
        delete fallbackRow.audience;
        const { error: fallbackError } = await supabase
          .from("user_fcm_tokens")
          .upsert([fallbackRow], { onConflict: "token" });
        if (fallbackError) throw fallbackError;
      }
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
      return (data ?? []).map((r) => (r.token ?? "").toString()).filter((t) => t.trim().length > 0);
    },
    async listCampaignRecipients({ audience, updatedAfter, updatedBefore, limit, offset } = {}) {
      const safeAudience = asNonEmptyString(audience);
      if (!safeAudience) return [];
      const safeLimit = Math.max(1, Math.min(Number(limit) || 500, 500));
      const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
      const { data, error } = await supabase
        .from("user_fcm_tokens")
        .select("uid,token,platform,updated_at,audience")
        .eq("audience", safeAudience)
        .gte("updated_at", Number(updatedAfter) || 0)
        .lte("updated_at", Number(updatedBefore) || Date.now())
        .order("updated_at", { ascending: false })
        .range(safeOffset, safeOffset + safeLimit - 1);
      if (error) throw error;
      return (data ?? [])
        .map((row) => ({
          uid: row.uid,
          token: (row.token ?? "").toString().trim(),
          platform: row.platform ?? null,
          updatedAt: row.updated_at,
          audience: row.audience ?? null,
        }))
        .filter((row) => row.uid && row.token);
    },
    async deleteToken(token) {
      const { error } = await supabase.from("user_fcm_tokens").delete().eq("token", token);
      if (error) throw error;
      return true;
    },
    async deleteTokenForUid({ uid, token }) {
      const { error } = await supabase
        .from('user_fcm_tokens')
        .delete()
        .eq('uid', uid)
        .eq('token', token);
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
    async listAvailableForDispatch() {
      const { data, error } = await supabase
        .from("driver_locations")
        .select("driver_id,lat,lng,sampled_at,updated_at,available")
        .order("updated_at", { ascending: false })
        .order("driver_id", { ascending: true });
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


  const campaignNotifications = {
    async upsertRun({ campaignKey, slot, localDate, dueAt, expiresAt, now }) {
      const data = await callApiRpc("upsert_campaign_notification_run", {
        p_campaign_key: campaignKey,
        p_slot: slot,
        p_local_date: localDate,
        p_due_at: dueAt,
        p_expires_at: expiresAt ?? null,
        p_now: Number(now) || Date.now(),
      });
      const row = Array.isArray(data) ? data[0] : data;
      return campaignNotificationRunFromDb(row);
    },
    async claimRun({ runId, workerId, now, processingLeaseMs }) {
      const data = await callApiRpc("claim_campaign_notification_run", {
        p_run_id: runId,
        p_worker_id: workerId,
        p_now: Number(now) || Date.now(),
        p_processing_lease_ms: Math.max(10_000, Number(processingLeaseMs) || 600_000),
      });
      const row = Array.isArray(data) ? data[0] : data;
      return row ? { ok: true, run: campaignNotificationRunFromDb(row) } : { ok: false, reason: "not_claimed" };
    },
    async completeRun({ runId, workerId, now, scannedCount, sentCount, failedCount }) {
      return callApiRpc("complete_campaign_notification_run", {
        p_run_id: runId,
        p_worker_id: workerId,
        p_now: Number(now) || Date.now(),
        p_scanned_count: scannedCount ?? 0,
        p_sent_count: sentCount ?? 0,
        p_failed_count: failedCount ?? 0,
      });
    },
    async failRun({ runId, workerId, now, error }) {
      return callApiRpc("fail_campaign_notification_run", {
        p_run_id: runId,
        p_worker_id: workerId,
        p_now: Number(now) || Date.now(),
        p_error: (error ?? "").toString().slice(0, 2000),
      });
    },
    async listSentTokenHashes({ runId, tokenHashes }) {
      const hashes = Array.isArray(tokenHashes) ? tokenHashes.filter(Boolean) : [];
      if (!runId || hashes.length === 0) return [];
      const data = await callApiRpc("list_sent_campaign_delivery_token_hashes", {
        p_run_id: runId,
        p_token_hashes: hashes,
      });
      return (data ?? [])
        .map((row) => (typeof row === "string" ? row : row?.token_hash))
        .filter(Boolean);
    },
    async upsertDeliveries(rows) {
      const safeRows = Array.isArray(rows) ? rows : [];
      if (safeRows.length === 0) return { ok: true, count: 0 };
      return callApiRpc("upsert_campaign_notification_deliveries", {
        p_deliveries: safeRows.map((row) => ({
          run_id: row.runId,
          uid: row.uid,
          token_hash: row.tokenHash,
          status: row.status,
          error_code: row.errorCode ?? null,
          error_message: row.errorMessage ?? null,
          sent_at: row.sentAt ?? null,
          updated_at: row.updatedAt ?? Date.now(),
        })),
      });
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
    async getConfigs(keys) {
      const configKeys = [...new Set(Array.isArray(keys) ? keys : [])]
        .map(asNonEmptyString)
        .filter(Boolean);
      if (configKeys.length === 0) return [];

      const { data, error } = await supabase
        .from("app_config")
        .select("key,value_text,value_int,updated_at")
        .in("key", configKeys);
      if (error) throw error;
      return (data ?? []).map((row) => ({
        key: row.key,
        valueText: row.value_text ?? null,
        valueInt: row.value_int ?? null,
        updatedAt: row.updated_at ?? null,
      }));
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
    async getNotificationDeliveryMetrics({ now }) {
      return callApiRpc("get_notification_delivery_metrics", {
        p_now: now,
      });
    },
    async getWorkerHealthMetrics({ now, claimConflictWindowMs } = {}) {
      return callApiRpc("get_worker_health_metrics", {
        p_now: now,
        p_claim_conflict_window_ms: claimConflictWindowMs ?? 300_000,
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
    async upsertWorkerHealthSnapshot(snapshot) {
      return callApiRpc("upsert_worker_health_snapshot", {
        p_snapshot_key: snapshot?.snapshotKey ?? "global",
        p_last_reconcile_at: snapshot?.lastReconcileAt ?? null,
        p_last_reconcile_duration_ms: snapshot?.lastReconcileDurationMs ?? null,
        p_last_reconcile_due_count: snapshot?.lastReconcileDueCount ?? null,
        p_last_reconcile_enqueued_count: snapshot?.lastReconcileEnqueuedCount ?? null,
        p_updated_at: snapshot?.updatedAt ?? Date.now(),
      });
    },
    async recordWorkerEventTypeMetric(metric) {
      return callApiRpc("record_worker_event_type_metric", {
        p_event_type: metric?.eventType ?? "unknown",
        p_processed_delta: metric?.processedDelta ?? 0,
        p_failed_delta: metric?.failedDelta ?? 0,
        p_retried_delta: metric?.retriedDelta ?? 0,
        p_lost_claim_delta: metric?.lostClaimDelta ?? 0,
        p_last_failure_at: metric?.lastFailureAt ?? null,
        p_last_failure_message: metric?.lastFailureMessage ?? null,
        p_updated_at: metric?.updatedAt ?? Date.now(),
      });
    },
    async recordWorkerClaimConflict(conflict) {
      return callApiRpc("record_worker_claim_conflict", {
        p_worker_id: conflict?.workerId ?? null,
        p_event_type: conflict?.eventType ?? "unknown",
        p_created_at: conflict?.createdAt ?? Date.now(),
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
        rideType = "private",
        seatCount = 1,
        seatCapacity = 1,
        scheduleType = "on_demand",
        scheduledDate = null,
        scheduledDepartureAt = null,
        latestArrivalAt = null,
        dispatchAt = null,
        scheduleGroupKey = null,
        scheduledBatchCapacity = null,
        scheduledDispatchLeadMinutes = null,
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
          p_ride_type: rideType,
          p_seat_count: seatCount,
          p_seat_capacity: seatCapacity,
          p_created_at: createdAt,
          p_updated_at: updatedAt,
          p_step_meters: stepMeters,
          p_max_meters: maxMeters,
          p_step_interval_ms: stepIntervalMs,
          p_schedule_type: asScheduleType(scheduleType),
          p_scheduled_date: scheduledDate ?? null,
          p_scheduled_departure_at: scheduledDepartureAt ?? null,
          p_latest_arrival_at: latestArrivalAt ?? null,
          p_dispatch_at: dispatchAt ?? null,
          p_schedule_group_key: scheduleGroupKey ?? null,
          p_scheduled_batch_capacity: scheduledBatchCapacity ?? null,
          p_scheduled_dispatch_lead_minutes: scheduledDispatchLeadMinutes ?? null,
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
      async markStudentNoShow({
        rideId,
        driverId,
        updatedAt,
        graceWindowEndsAt,
      }) {
        return callApiRpc("mark_student_no_show", {
          p_ride_id: rideId,
          p_driver_id: driverId,
          p_updated_at: updatedAt,
          p_grace_window_ends_at: graceWindowEndsAt,
        });
      },
      async cancelSharedSeat({ rideId, studentId, updatedAt, cancelledAt }) {
        return callApiRpc("cancel_shared_seat", {
          p_ride_id: rideId,
          p_student_id: studentId,
          p_updated_at: updatedAt,
          p_cancelled_at: cancelledAt,
        });
      },
      async switchSharedSeatToPrivate({
        rideId,
        privateRideId,
        studentId,
        updatedAt,
        cancelledAt,
        stepMeters,
        maxMeters,
        stepIntervalMs,
      }) {
        return callApiRpc("switch_shared_seat_to_private", {
          p_ride_id: rideId,
          p_private_ride_id: privateRideId,
          p_student_id: studentId,
          p_updated_at: updatedAt,
          p_cancelled_at: cancelledAt,
          p_step_meters: stepMeters,
          p_max_meters: maxMeters,
          p_step_interval_ms: stepIntervalMs,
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
      async claimBatch({ workerId, now, limit, processingLeaseMs }) {
        const data = await callApiRpc("claim_outbox_batch", {
          p_worker_id: workerId,
          p_now: now,
          p_limit: limit,
          p_processing_timeout_ms: processingLeaseMs,
        });
        return (data ?? []).map(outboxEventFromDb).filter(Boolean);
      },
      async completeEvent({ eventId, workerId, lockToken, processedAt }) {
        return callApiRpc("complete_outbox_event", {
          p_event_id: eventId,
          p_worker_id: workerId,
          p_processed_at: processedAt,
          p_lock_token: lockToken ?? null,
        });
      },
      async failEvent({ eventId, workerId, lockToken, availableAt, lastError }) {
        return callApiRpc("fail_outbox_event", {
          p_event_id: eventId,
          p_worker_id: workerId,
          p_available_at: availableAt,
          p_last_error: lastError,
          p_lock_token: lockToken ?? null,
        });
      },
    },
    notificationAttempts: {
      async enqueueAttempt({
        recipientId,
        notificationType,
        rideId,
        eventType,
        dedupeKey,
        notification,
        data,
        android,
        apns,
        targetTokens,
        expiresAt,
        availableAt,
        createdAt,
        maxAttempts,
      }) {
        return callApiRpc("enqueue_notification_attempt", {
          p_recipient_id: recipientId,
          p_notification_type: notificationType,
          p_ride_id: rideId ?? null,
          p_event_type: eventType ?? null,
          p_dedupe_key: dedupeKey,
          p_notification_json: notification ?? {},
          p_data_json: data ?? {},
          p_android_json: android ?? null,
          p_apns_json: apns ?? null,
          p_target_tokens_json: Array.isArray(targetTokens) ? targetTokens : [],
          p_expires_at: expiresAt ?? null,
          p_available_at: availableAt,
          p_created_at: createdAt,
          p_max_attempts: maxAttempts ?? 5,
        });
      },
      async claimDue({ workerId, now, limit, processingLeaseMs }) {
        const data = await callApiRpc("claim_notification_attempt_batch", {
          p_worker_id: workerId,
          p_now: now,
          p_limit: limit,
          p_processing_timeout_ms: processingLeaseMs,
        });
        return (data ?? []).map(notificationAttemptFromDb).filter(Boolean);
      },
      async claimByDedupeKey({ dedupeKey, workerId, now, processingLeaseMs }) {
        const data = await callApiRpc("claim_notification_attempt_by_dedupe_key", {
          p_dedupe_key: dedupeKey,
          p_worker_id: workerId,
          p_now: now,
          p_processing_timeout_ms: processingLeaseMs,
        });
        return notificationAttemptFromDb(Array.isArray(data) ? data[0] : data);
      },
      async markSent({ attemptId, workerId, lockToken, sentAt }) {
        return callApiRpc("mark_notification_attempt_sent", {
          p_attempt_id: attemptId,
          p_worker_id: workerId,
          p_lock_token: lockToken ?? null,
          p_sent_at: sentAt,
        });
      },
      async scheduleRetry({ attemptId, workerId, lockToken, availableAt, lastError, lastErrorCode, updatedAt }) {
        return callApiRpc("schedule_notification_attempt_retry", {
          p_attempt_id: attemptId,
          p_worker_id: workerId,
          p_lock_token: lockToken ?? null,
          p_available_at: availableAt,
          p_last_error: lastError ?? null,
          p_last_error_code: lastErrorCode ?? null,
          p_updated_at: updatedAt,
        });
      },
      async markFailed({ attemptId, workerId, lockToken, lastError, lastErrorCode, updatedAt }) {
        return callApiRpc("mark_notification_attempt_failed", {
          p_attempt_id: attemptId,
          p_worker_id: workerId,
          p_lock_token: lockToken ?? null,
          p_last_error: lastError ?? null,
          p_last_error_code: lastErrorCode ?? null,
          p_updated_at: updatedAt,
        });
      },
      async markExpired({ attemptId, workerId, lockToken, expiredAt }) {
        return callApiRpc('mark_notification_attempt_expired', {
          p_attempt_id: attemptId,
          p_worker_id: workerId,
          p_lock_token: lockToken ?? null,
          p_expired_at: expiredAt,
        });
      },
      async reactivateRecipient({ recipientId, now }) {
        return callApiRpc('reactivate_notification_attempts_for_recipient', {
          p_recipient_id: recipientId,
          p_now: now,
        });
      },
      async getByDedupeKey(dedupeKey) {
        const data = await callApiRpc("get_notification_attempt_by_dedupe_key", {
          p_dedupe_key: dedupeKey,
        });
        return notificationAttemptFromDb(Array.isArray(data) ? data[0] : data);
      },
    },
    driverOffers: {
      async getById(offerId) {
        const data = await callApiRpc("get_driver_offer_by_id", {
          p_offer_id: offerId,
        });
        if (Array.isArray(data)) {
          return driverOfferFromDb(data[0] ?? null);
        }
        return driverOfferFromDb(data);
      },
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
      async enqueueMissingCreatedEvents({ now, limit } = {}) {
        return callApiRpc("enqueue_missing_driver_offer_created_events", {
          p_now: now,
          p_limit: limit ?? 500,
        });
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
          rideStateVersion: result?.rideStateVersion ?? null,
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
                rideType: item.rideType ?? "private",
                seatCount: item.seatCount ?? 1,
                passengerCount: item.passengerCount ?? 1,
                seatCapacity: item.seatCapacity ?? 1,
                scheduleType: asScheduleType(item.scheduleType),
                scheduledDate: item.scheduledDate ?? null,
                scheduledDepartureAt: item.scheduledDepartureAt ?? null,
                latestArrivalAt: item.latestArrivalAt ?? null,
                dispatchAt: item.dispatchAt ?? null,
                scheduleGroupKey: item.scheduleGroupKey ?? null,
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
    scheduledDispatch: {
      async claimDue({
        now,
        limit,
        stepMeters,
        maxMeters,
        stepIntervalMs,
      } = {}) {
        const result = await callApiRpc("dispatch_due_scheduled_rides", {
          p_now: now,
          p_limit: limit ?? 100,
          p_step_meters: stepMeters,
          p_max_meters: maxMeters,
          p_step_interval_ms: stepIntervalMs,
        });
        return {
          ok: result?.ok === true,
          claimedCount: Number(result?.claimedCount ?? 0),
          dispatchedCount: Number(result?.dispatchedCount ?? 0),
          enqueuedCount: Number(result?.enqueuedCount ?? 0),
          rideIds: Array.isArray(result?.rideIds) ? result.rideIds : [],
        };
      },
    },
    scheduledGraceWindows: {
      async claimExpired({ now, limit } = {}) {
        const result = await callApiRpc("expire_scheduled_grace_windows", {
          p_now: now,
          p_limit: limit ?? 100,
        });
        return {
          ok: result?.ok === true,
          claimedCount: Number(result?.claimedCount ?? 0),
          missedCount: Number(result?.missedCount ?? 0),
          rideIds: Array.isArray(result?.rideIds) ? result.rideIds : [],
        };
      },
    },
    scheduledRideLifecycle: {
      async scheduleReminderJobs({
        rideId,
        scheduledDepartureAt,
        now,
        pickupReminderLeadMinutes = 30,
        finalReminderLeadMinutes = 10,
      }) {
        return callApiRpc('schedule_ride_reminder_jobs', {
          p_ride_id: rideId,
          p_scheduled_departure_at: scheduledDepartureAt,
          p_now: now,
          p_pickup_reminder_lead_minutes: pickupReminderLeadMinutes,
          p_final_reminder_lead_minutes: finalReminderLeadMinutes,
        });
      },
      async processDueReminderJobs({
        workerId,
        now,
        limit,
        processingLeaseMs,
      }) {
        return callApiRpc('process_due_ride_reminder_jobs', {
          p_worker_id: workerId,
          p_now: now,
          p_limit: limit ?? 100,
          p_processing_timeout_ms: processingLeaseMs ?? 120000,
        });
      },
      async advanceDue({
        now,
        limit,
        scheduledBatchCapacity = null,
        scheduledDispatchLeadMinutes = null,
        scheduledPickupReminderLeadMinutes = null,
        scheduledFinalReminderLeadMinutes = null,
        scheduledMatchingFailureLeadMinutes = null,
        scheduledDriverAssignmentFailureLeadMinutes = null,
        scheduledKeepWaitingEndLeadMinutes = null,
      } = {}) {
        const result = await callApiRpc("advance_scheduled_ride_lifecycle", {
          p_now: now,
          p_limit: limit ?? 100,
          p_scheduled_batch_capacity: scheduledBatchCapacity ?? null,
          p_scheduled_dispatch_lead_minutes:
            scheduledDispatchLeadMinutes ?? null,
          p_pickup_reminder_lead_minutes:
            scheduledPickupReminderLeadMinutes ?? null,
          p_final_reminder_lead_minutes:
            scheduledFinalReminderLeadMinutes ?? null,
          p_matching_failure_lead_minutes:
            scheduledMatchingFailureLeadMinutes ?? null,
          p_driver_assignment_failure_lead_minutes:
            scheduledDriverAssignmentFailureLeadMinutes ?? null,
          p_keep_waiting_end_lead_minutes:
            scheduledKeepWaitingEndLeadMinutes ?? null,
        });
        return {
          ok: result?.ok === true,
          claimedCount: Number(result?.claimedCount ?? 0),
          enqueuedCount: Number(result?.enqueuedCount ?? 0),
          duplicateCount: Number(result?.duplicateCount ?? 0),
          pickupApproaching20mCount: Number(result?.pickupApproaching20mCount ?? 0),
          pickupApproaching10mCount: Number(result?.pickupApproaching10mCount ?? 0),
          matchingFailedCount: Number(result?.matchingFailedCount ?? 0),
          driverAssignmentFailedCount: Number(result?.driverAssignmentFailedCount ?? 0),
          keepWaitingClosedCount: Number(result?.keepWaitingClosedCount ?? 0),
          rideIds: Array.isArray(result?.rideIds) ? result.rideIds : [],
        };
      },
    },
    rideStateBroadcasts: {
      async broadcastSnapshot({ rideId, eventType, eventId = null, actorId = null }) {
        return callApiRpc("broadcast_ride_state_snapshot", {
          p_ride_id: rideId,
          p_event_type: eventType,
          p_event_id: eventId,
          p_actor_id: actorId,
        });
      },
    },
  };

  const sharedScheduledMetrics = {
    async getSummary({ from, to, asOf }) {
      const data = await callApiRpc("get_shared_scheduled_booking_metrics", {
        p_from: from,
        p_to: to,
        p_as_of: asOf,
      });
      const row = Array.isArray(data) ? data[0] : data;
      return {
        totalRideRequests: Number(row?.total_ride_requests ?? 0),
        servedCount: Number(row?.served_count ?? 0),
        groupedCount: Number(row?.grouped_count ?? 0),
        groupingFailureCount: Number(row?.grouping_failure_count ?? 0),
        batchFullErrorCount: Number(row?.batch_full_error_count ?? 0),
        notGroupedCount: Number(row?.not_grouped_count ?? 0),
        trackingCompleteFrom: Number(row?.tracking_complete_from),
        effectiveFrom: Number(row?.effective_from),
        coverageComplete: row?.coverage_complete === true,
        calculatedAt: Number(row?.calculated_at),
      };
    },
    async getDashboard({ from, to, asOf, routeOffset, routeLimit }) {
      const row = await callApiRpc("get_shared_scheduled_demand_metrics", {
        p_from: from,
        p_to: to,
        p_as_of: asOf,
        p_route_offset: routeOffset,
        p_route_limit: routeLimit,
      });
      return {
        totalRideRequests: Number(row?.totalRideRequests ?? 0),
        servedCount: Number(row?.servedCount ?? 0),
        groupedCount: Number(row?.groupedCount ?? 0),
        groupingFailureCount: Number(row?.groupingFailureCount ?? 0),
        batchFullErrorCount: Number(row?.batchFullErrorCount ?? 0),
        notGroupedCount: Number(row?.notGroupedCount ?? 0),
        trackingCompleteFrom: Number(row?.trackingCompleteFrom),
        effectiveFrom: Number(row?.effectiveFrom),
        coverageComplete: row?.coverageComplete === true,
        calculatedAt: Number(row?.calculatedAt),
        unattributedRequestCount: Number(row?.unattributedRequestCount ?? 0),
        routeTotalRows: Number(row?.routeTotalRows ?? 0),
        demandByRoute: Array.isArray(row?.demandByRoute)
          ? row.demandByRoute
          : [],
        demandByTime: Array.isArray(row?.demandByTime)
          ? row.demandByTime
          : [],
      };
    },
  };
  const driverEfficiency = {
    async getSummary({ from, to }) {
      const data = await callApiRpc("get_driver_efficiency_summary", {
        p_from: from,
        p_to: to,
      });
      const row = Array.isArray(data) ? data[0] : data;
      return {
        acceptedCount: Number(row?.accepted_count ?? 0),
        completedCount: Number(row?.completed_count ?? 0),
        driverCancellationCount: Number(
          row?.driver_cancellation_count ?? 0
        ),
        trackingCompleteFrom:
          row?.tracking_complete_from == null
            ? null
            : Number(row.tracking_complete_from),
      };
    },
    async getMetricsForDriverIds({ driverIds, from, to }) {
      const normalizedIds = Array.isArray(driverIds)
        ? Array.from(
            new Set(
              driverIds
                .map((value) => (value ?? "").toString().trim())
                .filter(Boolean)
            )
          )
        : [];
      if (normalizedIds.length === 0) return [];

      const data = await callApiRpc("list_driver_efficiency_metrics", {
        p_driver_ids: normalizedIds,
        p_from: from,
        p_to: to,
      });
      return (Array.isArray(data) ? data : []).map((row) => ({
        driverId: row.driver_id,
        acceptedCount: Number(row.accepted_count ?? 0),
        completedCount: Number(row.completed_count ?? 0),
        driverCancellationCount: Number(
          row.driver_cancellation_count ?? 0
        ),
      }));
    },
  };

  logger?.info?.({ event: "storage_ready", mode: "supabase" });

  return {
    rides,
    ridePassengers,
    pickupPoints,
    managedLocations,
    fcmTokens,
    campaignNotifications,
    entitlements,
    subscriptions,
    billingEvents,
    routeFares,
    driverLocations,
    rideNotifications,
    runtime,
    workflow,
    driverEfficiency,
    sharedScheduledMetrics,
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



