const {
  DEFAULT_TIMEOUT_MS,
  buildRidePayload,
  defaultRunId,
  loadStudentTokens,
  normalizeBaseUrl,
  positiveInteger,
  postRideRequest,
  querySharedGroups,
  routeConfigFromEnv,
} = require("./shared-ride-api-test-utils");

function buildConfig() {
  const runId = process.env.RUN_ID?.trim() || defaultRunId();
  return {
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL),
    runId,
    seatCount: 1,
    seatCapacity: positiveInteger(process.env.SEAT_CAPACITY, 5),
    timeoutMs: positiveInteger(process.env.REQUEST_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    route: routeConfigFromEnv(),
  };
}

function assertResponse(response) {
  if (!response.ok) {
    throw new Error(`One-seat shared request failed: ${JSON.stringify(response, null, 2)}`);
  }
  const status = response.body?.status;
  if (status !== "waiting_for_match") {
    throw new Error(
      `Expected API response status waiting_for_match, got ${status}: ${JSON.stringify(
        response.body,
        null,
        2
      )}`
    );
  }
  if (response.body?.seatCount !== 1 || response.body?.passengerCount !== 1) {
    throw new Error(
      `Expected one passenger and one seat: ${JSON.stringify(response.body, null, 2)}`
    );
  }
}

function assertDatabaseState(verification, rideId) {
  if (!verification) {
    console.warn("No DB verification credentials provided; API response was checked only.");
    return;
  }
  const group = verification.groups.find((item) => item.id === rideId);
  if (!group) {
    throw new Error(`Created ride ${rideId} was not found during DB verification.`);
  }
  if (
    group.status !== "waiting_for_match" ||
    group.seatCount !== 1 ||
    group.seatCapacity !== 5 ||
    group.passengerCount !== 1 ||
    group.passengers.length !== 1 ||
    group.passengers[0]?.status !== "active"
  ) {
    throw new Error(
      `DB state does not match incomplete shared pool expectation: ${JSON.stringify(
        group,
        null,
        2
      )}`
    );
  }
}

async function main() {
  const config = buildConfig();
  const [token] = await loadStudentTokens({
    count: 1,
    runId: config.runId,
    prefixLabel: "not_full_student",
  });
  const payload = buildRidePayload({
    runId: config.runId,
    route: config.route,
    index: 0,
    seatCount: config.seatCount,
    idPrefix: "not_full_one_seat",
    namePrefix: "Not Full Student",
  });

  const response = await postRideRequest({
    apiBaseUrl: config.apiBaseUrl,
    timeoutMs: config.timeoutMs,
    token: token.idToken,
    payload,
  });
  assertResponse(response);

  const rideId = response.body?.rideId || response.body?.id;
  const verification = rideId
    ? await querySharedGroups({ route: config.route, rideIds: [rideId] })
    : null;
  assertDatabaseState(verification, rideId);

  console.log(
    JSON.stringify(
      {
        ok: true,
        scenario: "shared_not_full_one_seat",
        apiBaseUrl: config.apiBaseUrl,
        runId: config.runId,
        expectedDriverVisibleRequests: 0,
        route: {
          pickupId: config.route.pickup.id,
          pickupName: config.route.pickup.name,
          destinationId: config.route.destination.id,
          destinationName: config.route.destination.name,
        },
        response,
        verification,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
