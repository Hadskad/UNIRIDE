function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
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
  return {
    id: ride.id,
    pickup_name: ride.pickupName,
    pickup_lat: ride.pickupLat,
    pickup_lng: ride.pickupLng,
    dest_lat: ride.destLat,
    dest_lng: ride.destLng,
    destination_name: ride.destinationName,
    status: ride.status,
    student_id: ride.studentId ?? null,
    student_name: ride.studentName ?? null,
    student_phone: ride.studentPhone ?? null,
    driver_id: ride.driverId ?? null,
    driver_name: ride.driverName ?? null,
    driver_phone: ride.driverPhone ?? null,
    vehicle_info: ride.vehicleInfo ?? null,
    driver_to_pickup_meters: ride.driverToPickupMeters ?? null,
    pickup_to_destination_meters: ride.pickupToDestinationMeters ?? null,
    total_meters: ride.totalMeters ?? null,
    fare_naira: ride.fareNaira ?? null,
    fare_calculated_at: ride.fareCalculatedAt ?? null,
    created_at: ride.createdAt,
    updated_at: ride.updatedAt,
  };
}

function rideFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    pickupName: row.pickup_name,
    pickupLat: row.pickup_lat,
    pickupLng: row.pickup_lng,
    destLat: row.dest_lat,
    destLng: row.dest_lng,
    destinationName: row.destination_name,
    status: row.status,
    studentId: row.student_id ?? null,
    studentName: row.student_name ?? null,
    studentPhone: row.student_phone ?? null,
    driverId: row.driver_id ?? null,
    driverName: row.driver_name ?? null,
    driverPhone: row.driver_phone ?? null,
    vehicleInfo: row.vehicle_info ?? null,
    driverToPickupMeters: row.driver_to_pickup_meters ?? null,
    pickupToDestinationMeters: row.pickup_to_destination_meters ?? null,
    totalMeters: row.total_meters ?? null,
    fareNaira: row.fare_naira ?? null,
    fareCalculatedAt: row.fare_calculated_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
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

function driverLocationToDb(item) {
  return {
    driver_id: item.driverId,
    lat: item.lat,
    lng: item.lng,
    updated_at: item.updatedAt,
    available: toBool(item.available, true),
  };
}

function driverLocationFromDb(row) {
  if (!row) return null;
  return {
    driverId: row.driver_id,
    lat: row.lat,
    lng: row.lng,
    updatedAt: row.updated_at,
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
        .select("id,pickup_name,pickup_lat,pickup_lng,dest_lat,dest_lng,destination_name,status,created_at")
        .eq("status", "waiting");
      if (error) throw error;
      return (data ?? []).map(rideFromDb).filter(Boolean);
    },
    async acceptRide({ rideId, driverId, driverName, driverPhone, vehicleInfo, updatedAt }) {
      const { data, error } = await supabase
        .from("rides")
        .update({
          status: "accepted",
          driver_id: driverId,
          driver_name: driverName,
          driver_phone: driverPhone,
          vehicle_info: vehicleInfo,
          updated_at: updatedAt,
        })
        .eq("id", rideId)
        .eq("status", "waiting")
        .select("*");
      if (error) throw error;
      return Array.isArray(data) && data.length > 0 ? rideFromDb(data[0]) : null;
    },
    async updateRideStatus({ rideId, status, updatedAt }) {
      const { error } = await supabase
        .from("rides")
        .update({ status, updated_at: updatedAt })
        .eq("id", rideId);
      if (error) throw error;
      return true;
    },
    async setFareDetails({
      rideId,
      driverToPickupMeters,
      pickupToDestinationMeters,
      totalMeters,
      fareNaira,
      fareCalculatedAt,
    }) {
      const now = Date.now();
      const { error } = await supabase
        .from("rides")
        .update({
          driver_to_pickup_meters: driverToPickupMeters ?? null,
          pickup_to_destination_meters: pickupToDestinationMeters ?? null,
          total_meters: totalMeters ?? null,
          fare_naira: fareNaira ?? null,
          fare_calculated_at: fareCalculatedAt ?? null,
          updated_at: now,
        })
        .eq("id", rideId);
      if (error) throw error;
      return true;
    },
    async revertAcceptedToWaiting({ rideId, driverId, updatedAt }) {
      const { data, error } = await supabase
        .from("rides")
        .update({
          status: "waiting",
          driver_id: null,
          driver_name: null,
          driver_phone: null,
          vehicle_info: null,
          driver_to_pickup_meters: null,
          pickup_to_destination_meters: null,
          total_meters: null,
          fare_naira: null,
          fare_calculated_at: null,
          updated_at: updatedAt,
        })
        .eq("id", rideId)
        .eq("status", "accepted")
        .eq("driver_id", driverId)
        .select("id");
      if (error) throw error;
      return Array.isArray(data) && data.length > 0;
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

  const fcmTokens = {
    async upsertToken({ uid, token, platform, updatedAt }) {
      const { error } = await supabase
        .from("user_fcm_tokens")
        .upsert(
          [{ uid, token, platform: platform ?? null, updated_at: updatedAt }],
          { onConflict: "token" }
        );
      if (error) throw error;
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
      return (data ?? [])
        .map((r) => (r?.token ?? "").toString())
        .map((t) => t.trim())
        .filter(Boolean);
    },
    async deleteToken(token) {
      const { error } = await supabase.from("user_fcm_tokens").delete().eq("token", token);
      if (error) throw error;
      return true;
    },
  };

  const driverLocations = {
    async upsertLocation({ driverId, lat, lng, updatedAt, available }) {
      const { error } = await supabase
        .from("driver_locations")
        .upsert(
          [driverLocationToDb({ driverId, lat, lng, updatedAt, available })],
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
        .select("driver_id,lat,lng,updated_at")
        .eq("driver_id", id)
        .maybeSingle();
      if (error) throw error;
      return driverLocationFromDb(data);
    },
    async listAvailableSinceInBounds({ sinceMs, minLat, maxLat, minLng, maxLng, limit }) {
      const safeSince = typeof sinceMs === "number" && Number.isFinite(sinceMs) ? sinceMs : 0;
      const safeLimit = typeof limit === "number" && Number.isFinite(limit) ? limit : 5000;

      const { data, error } = await supabase
        .from("driver_locations")
        .select("driver_id,lat,lng,updated_at")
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
  };

  logger?.info?.({ event: "storage_ready", mode: "supabase" });

  return {
    rides,
    pickupPoints,
    fcmTokens,
    driverLocations,
    // Keeping signature consistent with sqliteStores.
    close: () => {},
  };
}

module.exports = {
  createSupabaseStores,
  isUniqueViolation,
  asNonEmptyString,
};
