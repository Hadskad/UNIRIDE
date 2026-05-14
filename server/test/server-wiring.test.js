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
