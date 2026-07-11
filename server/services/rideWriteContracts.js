const CREATE_RIDE_RESULT_CODES = Object.freeze({
  RIDE_CREATED: "ride_created",
  DUPLICATE_RIDE_ID_EXISTING_RETURNED: "duplicate_ride_id_existing_returned",
  ACTIVE_RIDE_EXISTING_RETURNED: "active_ride_existing_returned",
  INVALID_PAYLOAD: "invalid_payload",
  INVALID_SCHEDULED_TIME_LABEL: "invalid_scheduled_time_label",
  INVALID_SCHEDULED_PRIVATE_RIDE: "invalid_scheduled_private_ride",
  SCHEDULED_RIDE_DISABLED: "scheduled_ride_disabled",
  INVALID_SCHEDULED_RIDE: "invalid_scheduled_ride",
  INVALID_SCHEDULED_RIDE_POLICY: "invalid_scheduled_ride_policy",
  SCHEDULED_CUTOFF_PASSED: "scheduled_cutoff_passed",
  SHARED_ROUTE_IDS_REQUIRED: "shared_route_ids_required",
  INVALID_SHARED_SEAT_COUNT: "invalid_shared_seat_count",
  SCHEDULED_RIDE_WORKFLOW_UNAVAILABLE: "scheduled_ride_workflow_unavailable",
  DUPLICATE_RIDE_ID: "duplicate_ride_id",
  ACTIVE_RIDE_EXISTS: "active_ride_exists",
  SHARED_ROUTE_BUSY: "shared_route_busy",
  SCHEDULED_BATCH_FULL: "scheduled_batch_full",
  INTERNAL_ERROR: "internal_error",
});

const ACCEPT_RIDE_RESULT_CODES = Object.freeze({
  RIDE_ACCEPTED: "ride_accepted",
  INVALID_PAYLOAD: "invalid_payload",
  DRIVER_AUTH_MISMATCH: "driver_auth_mismatch",
  RIDE_NOT_FOUND: "ride_not_found",
  RIDE_UNAVAILABLE: "ride_unavailable",
  INTERNAL_ERROR: "internal_error",
});

function buildCreateRideResult({
  code,
  ride = null,
  seatCapacity = null,
  requestedSeats = null,
  activeRide = null,
  batchCapacity = null,
  bookedSeats = null,
  alternatives = [],
  scheduledCutoffMessage = null,
  scheduledPolicyErrorMessage = null,
} = {}) {
  switch (code) {
    case CREATE_RIDE_RESULT_CODES.RIDE_CREATED:
      return {
        code,
        outcome: "success",
        reason: code,
        httpStatus: 201,
        payload: ride,
      };
    case CREATE_RIDE_RESULT_CODES.DUPLICATE_RIDE_ID_EXISTING_RETURNED:
    case CREATE_RIDE_RESULT_CODES.ACTIVE_RIDE_EXISTING_RETURNED:
      return {
        code,
        outcome: "success",
        reason: code,
        httpStatus: 200,
        payload: ride,
      };
    case CREATE_RIDE_RESULT_CODES.INVALID_PAYLOAD:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 400,
        payload: {
          error:
            "Invalid ride request payload. Expected pickupLat, pickupLng, pickupName, destinationName.",
          code: "INVALID_PAYLOAD",
        },
      };
    case CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_TIME_LABEL:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 400,
        payload: {
          error: "Invalid scheduledTimeLabel. Expected values like 8:30 AM.",
          code: "INVALID_SCHEDULED_TIME_LABEL",
        },
      };
    case CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_PRIVATE_RIDE:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 400,
        payload: {
          error: "Scheduled rides are currently supported only for shared rides.",
          code: "INVALID_SCHEDULED_PRIVATE_RIDE",
        },
      };
    case CREATE_RIDE_RESULT_CODES.SCHEDULED_RIDE_DISABLED:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 503,
        payload: {
          error: "Scheduled shared rides are temporarily unavailable.",
          code: "SCHEDULED_RIDE_DISABLED",
        },
      };
    case CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_RIDE:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 400,
        payload: {
          error: "Scheduled rides require an available scheduledDate and scheduledTimeLabel.",
          code: "INVALID_SCHEDULED_RIDE",
        },
      };
    case CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_RIDE_POLICY:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 400,
        payload: {
          error:
            scheduledPolicyErrorMessage ??
            "Scheduled ride timestamps do not match server policy.",
          code: "INVALID_SCHEDULED_RIDE_POLICY",
        },
      };
    case CREATE_RIDE_RESULT_CODES.SCHEDULED_CUTOFF_PASSED:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 400,
        payload: {
          error: scheduledCutoffMessage ?? "Scheduled shared ride booking cutoff has passed.",
          code: "SCHEDULED_CUTOFF_PASSED",
        },
      };
    case CREATE_RIDE_RESULT_CODES.SHARED_ROUTE_IDS_REQUIRED:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 400,
        payload: {
          error: "Shared ride requires fixed pickupId and destinationId.",
          code: "SHARED_ROUTE_IDS_REQUIRED",
        },
      };
    case CREATE_RIDE_RESULT_CODES.INVALID_SHARED_SEAT_COUNT:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 400,
        payload: {
          error: `Shared ride seatCount must be between 1 and ${seatCapacity}.`,
          code: "INVALID_SHARED_SEAT_COUNT",
          seatCapacity,
          requestedSeats,
        },
      };
    case CREATE_RIDE_RESULT_CODES.SCHEDULED_RIDE_WORKFLOW_UNAVAILABLE:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 503,
        payload: {
          error: "Scheduled ride creation is temporarily unavailable.",
          code: "SCHEDULED_RIDE_WORKFLOW_UNAVAILABLE",
        },
      };
    case CREATE_RIDE_RESULT_CODES.DUPLICATE_RIDE_ID:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 409,
        payload: {
          error: "Ride already exists.",
          code: "DUPLICATE_RIDE_ID",
        },
      };
    case CREATE_RIDE_RESULT_CODES.ACTIVE_RIDE_EXISTS:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 409,
        payload: {
          error: "You already have an active ride.",
          code: "ACTIVE_RIDE_EXISTS",
          ride: activeRide ?? null,
        },
      };
    case CREATE_RIDE_RESULT_CODES.SHARED_ROUTE_BUSY:
      return {
        code,
        outcome: "retryable_conflict",
        reason: code,
        httpStatus: 503,
        payload: {
          error: "Shared ride matching is busy for this route. Please retry shortly.",
          code: "SHARED_ROUTE_BUSY",
        },
      };
    case CREATE_RIDE_RESULT_CODES.SCHEDULED_BATCH_FULL:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 409,
        payload: {
          error: "This time batch is full, pick another time before your lecture schedule.",
          code: "SCHEDULED_BATCH_FULL",
          batchCapacity,
          bookedSeats,
          requestedSeats,
          alternatives,
        },
      };
    case CREATE_RIDE_RESULT_CODES.INTERNAL_ERROR:
    default:
      return {
        code: CREATE_RIDE_RESULT_CODES.INTERNAL_ERROR,
        outcome: "server_error",
        reason: CREATE_RIDE_RESULT_CODES.INTERNAL_ERROR,
        httpStatus: 500,
        payload: {
          error: "Failed to create ride.",
          code: "INTERNAL_ERROR",
        },
      };
  }
}

function buildAcceptRideResult({
  code,
  ride = null,
  rideStatus = null,
  activeRideCount = null,
  maxActiveRideCount = null,
} = {}) {
  switch (code) {
    case ACCEPT_RIDE_RESULT_CODES.RIDE_ACCEPTED:
      return {
        code,
        outcome: "success",
        reason: code,
        httpStatus: 200,
        payload: ride,
      };
    case ACCEPT_RIDE_RESULT_CODES.INVALID_PAYLOAD:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 400,
        payload: {
          error: "Expected rideId, driverId, driverName, driverPhone.",
          code: "INVALID_PAYLOAD",
        },
      };
    case ACCEPT_RIDE_RESULT_CODES.DRIVER_AUTH_MISMATCH:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 403,
        payload: {
          error: "driverId must match your auth user.",
          code: "DRIVER_AUTH_MISMATCH",
        },
      };
    case ACCEPT_RIDE_RESULT_CODES.RIDE_NOT_FOUND:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 404,
        payload: {
          error: "Ride not found.",
          code: "RIDE_NOT_FOUND",
        },
      };
case ACCEPT_RIDE_RESULT_CODES.DRIVER_ACTIVE_RIDE_LIMIT_REACHED:
      return {
        code,
        outcome: "business_reject",
        reason: code,
        httpStatus: 409,
        payload: {
          error:
            typeof maxActiveRideCount === "number" && Number.isFinite(maxActiveRideCount)
              ? `You can only have ${maxActiveRideCount} active rides at a time.`
              : "You have reached the active ride limit.",
          code: "DRIVER_ACTIVE_RIDE_LIMIT_REACHED",
          activeRideCount,
          maxActiveRideCount,
        },
      };
    case ACCEPT_RIDE_RESULT_CODES.RIDE_UNAVAILABLE:
      return {
        code,
        outcome: "retryable_conflict",
        reason: code,
        httpStatus: 409,
        payload: {
          error: "Ride already accepted or no longer available.",
          code: "RIDE_UNAVAILABLE",
          status: rideStatus,
        },
      };
    case ACCEPT_RIDE_RESULT_CODES.INTERNAL_ERROR:
    default:
      return {
        code: ACCEPT_RIDE_RESULT_CODES.INTERNAL_ERROR,
        outcome: "server_error",
        reason: ACCEPT_RIDE_RESULT_CODES.INTERNAL_ERROR,
        httpStatus: 500,
        payload: {
          error: "Failed to accept ride.",
          code: "INTERNAL_ERROR",
        },
      };
  }
}

function resolveCreateWorkflowFailureCode(reason) {
  switch (reason) {
    case "duplicate_ride_id":
      return CREATE_RIDE_RESULT_CODES.DUPLICATE_RIDE_ID;
    case "active_ride_exists":
      return CREATE_RIDE_RESULT_CODES.ACTIVE_RIDE_EXISTS;
    case "shared_route_busy":
      return CREATE_RIDE_RESULT_CODES.SHARED_ROUTE_BUSY;
    case "invalid_shared_request":
      return CREATE_RIDE_RESULT_CODES.INVALID_SHARED_SEAT_COUNT;
    case "invalid_scheduled_private_ride":
      return CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_PRIVATE_RIDE;
    case "scheduled_policy_disabled":
      return CREATE_RIDE_RESULT_CODES.SCHEDULED_RIDE_DISABLED;
    case "invalid_scheduled_policy":
    case "invalid_scheduled_request":
      return CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_RIDE_POLICY;
    case "scheduled_dispatch_window_closed":
      return CREATE_RIDE_RESULT_CODES.SCHEDULED_CUTOFF_PASSED;
    case "scheduled_batch_full":
      return CREATE_RIDE_RESULT_CODES.SCHEDULED_BATCH_FULL;
    default:
      return CREATE_RIDE_RESULT_CODES.INTERNAL_ERROR;
  }
}

module.exports = {
  ACCEPT_RIDE_RESULT_CODES,
  CREATE_RIDE_RESULT_CODES,
  buildAcceptRideResult,
  buildCreateRideResult,
  resolveCreateWorkflowFailureCode,
};
