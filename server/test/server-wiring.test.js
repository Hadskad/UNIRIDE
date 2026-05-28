const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

function extractCallOptionsBlock(source, marker) {
  const markerIndex = source.indexOf(marker);
  assert.notEqual(markerIndex, -1, `Missing marker ${marker}`);

  const openIndex = source.indexOf("{", markerIndex);
  assert.notEqual(openIndex, -1, `Missing options object for ${marker}`);

  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    const char = source[i];
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex, i + 1);
    }
  }

  throw new Error(`Unclosed options object for ${marker}`);
}

function extractRouteRegistration(source, marker) {
  let markerIndex = source.indexOf(marker);

  while (markerIndex !== -1) {
    const routeStart = source.lastIndexOf("app.post(", markerIndex);
    if (routeStart !== -1) {
      const previousRoute = source.lastIndexOf("\n  app.", markerIndex);
      if (previousRoute <= routeStart) {
        const nextRoute = source.indexOf("\n  app.", markerIndex + marker.length);
        return source.slice(routeStart, nextRoute === -1 ? source.length : nextRoute);
      }
    }

    markerIndex = source.indexOf(marker, markerIndex + marker.length);
  }

  throw new Error(`Missing route registration for ${marker}`);
}

test("server wires realtimePublisher to driver-location, not acceptRide", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  const driverLocationOptions = extractCallOptionsBlock(
    source,
    "driverController.postDriverLocation"
  );
  const acceptRideOptions = extractCallOptionsBlock(
    source,
    "rideController.acceptRide"
  );

  assert.match(driverLocationOptions, /\brealtimePublisher\b/);
  assert.doesNotMatch(acceptRideOptions, /\brealtimePublisher\b/);
});

test("wallet Flutterwave webhook bypasses generic public write limiter", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  const walletWebhookRoute = extractRouteRegistration(
    source,
    '"/webhooks/flutterwave"'
  );
  const billingWebhookRoute = extractRouteRegistration(
    source,
    '"/billing/flutterwave-webhook"'
  );

  assert.doesNotMatch(walletWebhookRoute, /\bpublicWriteLimiter\b/);
  assert.match(
    walletWebhookRoute,
    /walletController\.handleFlutterwaveDepositWebhook/
  );
  assert.match(billingWebhookRoute, /\bpublicWriteLimiter\b/);
});
