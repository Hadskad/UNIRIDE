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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildConfig() {
  const runId = process.env.RUN_ID?.trim() || defaultRunId();
  return {
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL),
    runId,
    count: positiveInteger(process.env.COUNT, 4),
    seatCount: 1,
    seatCapacity: positiveInteger(process.env.SEAT_CAPACITY, 5),
    requestStaggerMs: positiveInteger(process.env.REQUEST_STAGGER_MS, 75),
    timeoutMs: positiveInteger(process.env.REQUEST_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    expectedExistingRideId: process.env.EXISTING_RIDE_ID?.trim() || null,
    route: routeConfigFromEnv(),
  };
}

async function findExpectedExistingPool(config) {
  const verification = await querySharedGroups({
    route: config.route,
    status: "waiting_for_match",
  });
  if (!verification) {
    console.warn(
      "No DB verification credentials provided; cannot pre-check the existing manual pool."
    );
    return null;
  }

  const compatible = verification.groups.filter(
    (group) =>
      group.seatCapacity === config.seatCapacity &&
      group.seatCount === 1 &&
      group.passengerCount === 1
  );
  if (config.expectedExistingRideId) {
    const expected = compatible.find((group) => group.id === config.expectedExistingRideId);
    if (!expected) {
      throw new Error(
        `EXISTING_RIDE_ID=${config.expectedExistingRideId} is not an open 1-seat shared pool on this route. Open pools: ${JSON.stringify(
          verification.groups,
          null,
          2
        )}`
      );
    }
    return expected;
  }

  if (compatible.length !== 1) {
    throw new Error(
      `Expected exactly one open 1-seat shared pool before filling. Found ${compatible.length}. Open pools: ${JSON.stringify(
        verification.groups,
        null,
        2
      )}`
    );
  }
  return compatible[0];
}

function assertResponses(responses, expectedRideId) {
  const failures = responses.filter((response) => !response.ok);
  if (failures.length > 0) {
    throw new Error(`Fill requests failed: ${JSON.stringify(failures, null, 2)}`);
  }

  const responseRideIds = [
    ...new Set(responses.map((response) => response.body?.rideId || response.body?.id)),
  ].filter(Boolean);
  if (expectedRideId && (responseRideIds.length !== 1 || responseRideIds[0] !== expectedRideId)) {
    throw new Error(
      `Expected all joiners to attach to ${expectedRideId}, got ${JSON.stringify(
        responseRideIds
      )}`
    );
  }

  const lastStatus = responses[responses.length - 1]?.body?.status;
  if (lastStatus !== "waiting") {
    throw new Error(
      `Expected final response status waiting after filling the pool, got ${lastStatus}.`
    );
  }
}

function assertDatabaseState(verification, expectedRideId, config) {
  if (!verification) {
    console.warn("No DB verification credentials provided; API responses were checked only.");
    return;
  }
  const group = verification.groups.find((item) => item.id === expectedRideId);
  if (!group) {
    throw new Error(`Expected filled ride ${expectedRideId} was not found in DB verification.`);
  }
  if (
    group.status !== "waiting" ||
    group.seatCount !== config.seatCapacity ||
    group.passengerCount !== config.seatCapacity ||
    group.passengers.length !== config.seatCapacity ||
    group.passengers.some((passenger) => passenger.status !== "active")
  ) {
    throw new Error(
      `Filled pool DB state is wrong: ${JSON.stringify(group, null, 2)}`
    );
  }
}

async function main() {
  const config = buildConfig();
  const existingPool = await findExpectedExistingPool(config);
  const tokens = await loadStudentTokens({
    count: config.count,
    runId: config.runId,
    prefixLabel: "fill_existing_student",
  });
  const responses = [];

  for (let index = 0; index < config.count; index += 1) {
    if (index > 0 && config.requestStaggerMs > 0) {
      await sleep(config.requestStaggerMs);
    }
    const payload = buildRidePayload({
      runId: config.runId,
      route: config.route,
      index,
      seatCount: config.seatCount,
      idPrefix: "fill_existing_one_seat",
      namePrefix: "Fill Existing Student",
    });
    responses.push(
      await postRideRequest({
        apiBaseUrl: config.apiBaseUrl,
        timeoutMs: config.timeoutMs,
        token: tokens[index].idToken,
        payload,
      })
    );
  }

  const expectedRideId =
    existingPool?.id ||
    responses[responses.length - 1]?.body?.rideId ||
    responses[responses.length - 1]?.body?.id;
  assertResponses(responses, expectedRideId);

  const verification = expectedRideId
    ? await querySharedGroups({ route: config.route, rideIds: [expectedRideId] })
    : null;
  assertDatabaseState(verification, expectedRideId, config);

  console.log(
    JSON.stringify(
      {
        ok: true,
        scenario: "shared_fill_existing_one_seat_pool",
        apiBaseUrl: config.apiBaseUrl,
        runId: config.runId,
        expectedDriverVisibleRequestsAfterFill: 1,
        route: {
          pickupId: config.route.pickup.id,
          pickupName: config.route.pickup.name,
          destinationId: config.route.destination.id,
          destinationName: config.route.destination.name,
        },
        existingPool,
        responses,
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
