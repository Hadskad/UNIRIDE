const test = require("node:test");
const assert = require("node:assert/strict");

const {
  availableDriverWithinRadiusFromRpc,
  driverLocationGeographyEwkt,
  driverLocationToDb,
  driverOfferDraftToRpcJson,
  ridePickupGeographyEwkt,
  rideToDb,
} = require("../storage/supabaseStores");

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
    ride_type: "private",
    seat_count: 1,
    passenger_count: 1,
    seat_capacity: 1,
    fare_preview_naira: 1200,
    fare_preview_message: "Estimated fare",
  });
});

test("driverLocationToDb writes a PostGIS geography point from lng/lat", () => {
  const payload = driverLocationToDb({
    driverId: "driver-1",
    lat: 11.855,
    lng: 13.152,
    sampledAt: 123,
    updatedAt: 456,
    available: true,
  });

  assert.deepEqual(payload, {
    driver_id: "driver-1",
    lat: 11.855,
    lng: 13.152,
    location_geog: "SRID=4326;POINT(13.152 11.855)",
    sampled_at: 123,
    updated_at: 456,
    available: true,
  });
  assert.equal(
    driverLocationGeographyEwkt({ lat: 11.855, lng: 13.152 }),
    "SRID=4326;POINT(13.152 11.855)"
  );
});

test("driverLocationToDb rejects invalid coordinates before persistence", () => {
  assert.throws(
    () =>
      driverLocationToDb({
        driverId: "driver-1",
        lat: 91,
        lng: 13.152,
        updatedAt: 456,
        available: true,
      }),
    /Invalid driver location coordinates/
  );
});

test("availableDriverWithinRadiusFromRpc maps PostGIS RPC rows", () => {
  assert.deepEqual(
    availableDriverWithinRadiusFromRpc({
      driver_id: "driver-1",
      distance_meters: 123.45,
    }),
    {
      driverId: "driver-1",
      distanceMeters: 123.45,
    }
  );

  assert.equal(
    availableDriverWithinRadiusFromRpc({
      driver_id: "",
      distance_meters: 123.45,
    }),
    null
  );
  assert.equal(
    availableDriverWithinRadiusFromRpc({
      driver_id: "driver-1",
      distance_meters: -1,
    }),
    null
  );
});

test("rideToDb writes a PostGIS pickup geography point from lng/lat", () => {
  const payload = rideToDb({
    id: "ride-1",
    pickupId: "female_hostel",
    pickupName: "Female Hostel",
    pickupLat: 11.855,
    pickupLng: 13.152,
    destinationId: "library",
    destLat: 11.86,
    destLng: 13.16,
    destinationName: "Library",
    status: "waiting",
    studentId: "student-1",
    studentName: "Ada",
    studentPhone: "+2348000000000",
    scheduledTimeLabel: null,
    driverId: null,
    driverName: null,
    driverPhone: null,
    vehicleInfo: null,
    createdAt: 123,
    updatedAt: 456,
  });

  assert.equal(payload.pickup_lat, 11.855);
  assert.equal(payload.pickup_lng, 13.152);
  assert.equal(payload.pickup_geog, "SRID=4326;POINT(13.152 11.855)");
  assert.equal(
    ridePickupGeographyEwkt({ pickupLat: 11.855, pickupLng: 13.152 }),
    "SRID=4326;POINT(13.152 11.855)"
  );
});

test("rideToDb rejects invalid pickup coordinates before persistence", () => {
  assert.throws(
    () =>
      rideToDb({
        id: "ride-1",
        pickupName: "Female Hostel",
        pickupLat: 11.855,
        pickupLng: 181,
        destLat: 11.86,
        destLng: 13.16,
        destinationName: "Library",
        status: "waiting",
        createdAt: 123,
        updatedAt: 456,
      }),
    /Invalid ride pickup coordinates/
  );
});
