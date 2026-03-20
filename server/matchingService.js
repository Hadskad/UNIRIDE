const EARTH_RADIUS_METERS = 6371000;

function toRadians(degrees) {
  return (degrees * Math.PI) / 180;
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

function findNearbyRides({
  driverLat,
  driverLng,
  rides,
  radiusMeters = 1000,
}) {
  const matches = [];
  for (const ride of rides) {
    if (!ride || ride.status !== "waiting") continue;
    const distance = haversineMeters(
      driverLat,
      driverLng,
      ride.pickupLat,
      ride.pickupLng
    );
    if (distance <= radiusMeters) {
      matches.push({ ride, distanceMeters: distance });
    }
  }

  matches.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return matches.map((m) => m.ride);
}

function radiusForRideAgeMs({
  rideAgeMs,
  stepMeters = 1000,
  maxMeters = 5000,
  stepIntervalMs = 30000,
}) {
  const safeStep = Number.isFinite(stepMeters) && stepMeters > 0 ? stepMeters : 1000;
  const safeMax = Number.isFinite(maxMeters) && maxMeters > 0 ? maxMeters : 5000;
  const safeInterval =
    Number.isFinite(stepIntervalMs) && stepIntervalMs > 0 ? stepIntervalMs : 30000;

  const age = Number.isFinite(rideAgeMs) && rideAgeMs > 0 ? rideAgeMs : 0;
  const steps = 1 + Math.floor(age / safeInterval);
  const radius = safeStep * steps;
  return Math.min(safeMax, radius);
}

function findNearbyRidesExpanding({
  driverLat,
  driverLng,
  rides,
  nowMs,
  stepMeters = 1000,
  maxMeters = 5000,
  stepIntervalMs = 30000,
}) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();

  const matches = [];
  for (const ride of rides) {
    if (!ride || ride.status !== "waiting") continue;

    const ageMs = now - (Number.isFinite(ride.createdAt) ? ride.createdAt : now);
    const radiusMeters = radiusForRideAgeMs({
      rideAgeMs: ageMs,
      stepMeters,
      maxMeters,
      stepIntervalMs,
    });

    const distance = haversineMeters(
      driverLat,
      driverLng,
      ride.pickupLat,
      ride.pickupLng
    );
    if (distance <= radiusMeters) {
      matches.push({ ride, distanceMeters: distance });
    }
  }

  matches.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return matches.map((m) => m.ride);
}

module.exports = {
  haversineMeters,
  findNearbyRides,
  radiusForRideAgeMs,
  findNearbyRidesExpanding,
};
