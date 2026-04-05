import { RIDE_STATUS } from "@/lib/ride-status";

const ACTIVE_RIDE_CACHE_KEY_PREFIX = "uniride:student-web:active-ride:v1:";
const ACTIVE_RIDE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export const RESUMABLE_RIDE_STATUSES = new Set<string>([
  RIDE_STATUS.waiting,
  RIDE_STATUS.accepted,
  RIDE_STATUS.pickedUp,
  RIDE_STATUS.inProgress,
]);

type CachedActiveRide = {
  rideId: string;
  status: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value != null;
}

function buildActiveRideCacheKey(uid: string) {
  return `${ACTIVE_RIDE_CACHE_KEY_PREFIX}${uid}`;
}

export function isResumableRideStatus(status: string | null | undefined) {
  return status != null && RESUMABLE_RIDE_STATUSES.has(status);
}

export function readCachedActiveRide(uid: string): CachedActiveRide | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(buildActiveRideCacheKey(uid));
    if (!raw) return null;

    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return null;

    const updatedAtMs =
      typeof parsed.updatedAtMs === "number" && Number.isFinite(parsed.updatedAtMs)
        ? parsed.updatedAtMs
        : null;
    if (updatedAtMs == null || Date.now() - updatedAtMs > ACTIVE_RIDE_CACHE_MAX_AGE_MS) {
      clearCachedActiveRide(uid);
      return null;
    }

    const rideId =
      "rideId" in parsed && typeof parsed.rideId === "string" ? parsed.rideId.trim() : "";
    const status =
      "status" in parsed && typeof parsed.status === "string" ? parsed.status.trim() : "";
    if (!rideId || !isResumableRideStatus(status)) {
      clearCachedActiveRide(uid);
      return null;
    }

    return {
      rideId,
      status,
    };
  } catch {
    return null;
  }
}

export function writeCachedActiveRide({
  uid,
  rideId,
  status,
}: {
  uid: string;
  rideId: string;
  status: string;
}) {
  if (typeof window === "undefined") return;
  if (!uid || !rideId || !isResumableRideStatus(status)) return;

  try {
    window.localStorage.setItem(
      buildActiveRideCacheKey(uid),
      JSON.stringify({
        rideId,
        status,
        updatedAtMs: Date.now(),
      }),
    );
  } catch {}
}

export function clearCachedActiveRide(uid: string) {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.removeItem(buildActiveRideCacheKey(uid));
  } catch {}
}
