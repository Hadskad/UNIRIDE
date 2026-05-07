const test = require("node:test");
const assert = require("node:assert/strict");

const { driverOfferDraftToRpcJson } = require("../storage/supabaseStores");

test("driverOfferDraftToRpcJson maps worker offer drafts to apply_search_dispatch payload", () => {
  const payload = driverOfferDraftToRpcJson({
    driverId: "driver-1",
    searchStep: 2,
    distanceMeters: 345.6,
    pickupName: "Pickup",
    pickupLat: 6.1,
    pickupLng: 3.1,
    destinationName: "Destination",
    destLat: 6.2,
    destLng: 3.2,
    scheduledTimeLabel: "Now",
    farePreviewNaira: 1200,
    farePreviewMessage: "Estimated fare",
  });

  assert.deepEqual(payload, {
    driver_id: "driver-1",
    search_step: 2,
    distance_meters: 345.6,
    pickup_name: "Pickup",
    pickup_lat: 6.1,
    pickup_lng: 3.1,
    destination_name: "Destination",
    dest_lat: 6.2,
    dest_lng: 3.2,
    scheduled_time_label: "Now",
    fare_preview_naira: 1200,
    fare_preview_message: "Estimated fare",
  });
});

