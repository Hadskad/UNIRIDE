const test = require("node:test");
const assert = require("node:assert/strict");

const {
  ACCEPT_RIDE_RESULT_CODES,
  CREATE_RIDE_RESULT_CODES,
  buildAcceptRideResult,
  buildCreateRideResult,
  resolveCreateWorkflowFailureCode,
} = require("../services/rideWriteContracts");

test("resolveCreateWorkflowFailureCode maps known workflow reasons exhaustively", () => {
  assert.equal(
    resolveCreateWorkflowFailureCode("duplicate_ride_id"),
    CREATE_RIDE_RESULT_CODES.DUPLICATE_RIDE_ID
  );
  assert.equal(
    resolveCreateWorkflowFailureCode("active_ride_exists"),
    CREATE_RIDE_RESULT_CODES.ACTIVE_RIDE_EXISTS
  );
  assert.equal(
    resolveCreateWorkflowFailureCode("shared_route_busy"),
    CREATE_RIDE_RESULT_CODES.SHARED_ROUTE_BUSY
  );
  assert.equal(
    resolveCreateWorkflowFailureCode("invalid_shared_request"),
    CREATE_RIDE_RESULT_CODES.INVALID_SHARED_SEAT_COUNT
  );
  assert.equal(
    resolveCreateWorkflowFailureCode("scheduled_batch_full"),
    CREATE_RIDE_RESULT_CODES.SCHEDULED_BATCH_FULL
  );
  assert.equal(
    resolveCreateWorkflowFailureCode("unknown_reason"),
    CREATE_RIDE_RESULT_CODES.INTERNAL_ERROR
  );
});

test("buildCreateRideResult returns stable payloads for retryable and business outcomes", () => {
  const busy = buildCreateRideResult({
    code: CREATE_RIDE_RESULT_CODES.SHARED_ROUTE_BUSY,
  });
  assert.equal(busy.outcome, "retryable_conflict");
  assert.equal(busy.httpStatus, 503);
  assert.equal(busy.payload?.code, "SHARED_ROUTE_BUSY");

  const activeRide = { id: "ride_1" };
  const activeRideExists = buildCreateRideResult({
    code: CREATE_RIDE_RESULT_CODES.ACTIVE_RIDE_EXISTS,
    activeRide,
  });
  assert.equal(activeRideExists.outcome, "business_reject");
  assert.equal(activeRideExists.httpStatus, 409);
  assert.deepEqual(activeRideExists.payload?.ride, activeRide);

  const invalidScheduledPolicy = buildCreateRideResult({
    code: CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_RIDE_POLICY,
    scheduledPolicyErrorMessage:
      "This scheduled time is no longer available under current policy.",
  });
  assert.equal(
    invalidScheduledPolicy.payload?.error,
    "This scheduled time is no longer available under current policy."
  );
});

test("buildAcceptRideResult returns stable payloads for conflict and success outcomes", () => {
  const unavailable = buildAcceptRideResult({
    code: ACCEPT_RIDE_RESULT_CODES.RIDE_UNAVAILABLE,
    rideStatus: "accepted",
  });
  assert.equal(unavailable.outcome, "retryable_conflict");
  assert.equal(unavailable.httpStatus, 409);
  assert.equal(unavailable.payload?.code, "RIDE_UNAVAILABLE");
  assert.equal(unavailable.payload?.status, "accepted");

  const successRide = { rideId: "ride_2", status: "accepted" };
  const accepted = buildAcceptRideResult({
    code: ACCEPT_RIDE_RESULT_CODES.RIDE_ACCEPTED,
    ride: successRide,
  });
  assert.equal(accepted.outcome, "success");
  assert.equal(accepted.httpStatus, 200);
  assert.deepEqual(accepted.payload, successRide);
});

test("buildCreateRideResult preserves scheduled batch-full payload details", () => {
  const result = buildCreateRideResult({
    code: CREATE_RIDE_RESULT_CODES.SCHEDULED_BATCH_FULL,
    batchCapacity: 20,
    bookedSeats: 20,
    requestedSeats: 1,
    alternatives: [{ scheduledDepartureAt: 1780000000000 }],
  });

  assert.equal(result.outcome, "business_reject");
  assert.equal(result.httpStatus, 409);
  assert.equal(result.payload?.code, "SCHEDULED_BATCH_FULL");
  assert.equal(result.payload?.batchCapacity, 20);
  assert.equal(result.payload?.bookedSeats, 20);
  assert.equal(result.payload?.requestedSeats, 1);
  assert.deepEqual(result.payload?.alternatives, [{ scheduledDepartureAt: 1780000000000 }]);
});

test("buildAcceptRideResult normalizes ride-unavailable payload shape", () => {
  const result = buildAcceptRideResult({
    code: ACCEPT_RIDE_RESULT_CODES.RIDE_UNAVAILABLE,
    rideStatus: "accepted",
  });

  assert.equal(result.outcome, "retryable_conflict");
  assert.equal(result.httpStatus, 409);
  assert.equal(result.payload?.code, "RIDE_UNAVAILABLE");
  assert.equal(result.payload?.status, "accepted");
  assert.equal(typeof result.payload?.error, "string");
});
