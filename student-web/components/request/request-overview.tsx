"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import {
  type ManagedLocation,
  type PickupPoint,
  type RideEntitlement,
  createRideRequest,
  getCurrentRide,
  getManagedLocations,
  getPickupPoints,
  getRideEntitlement,
} from "@/lib/api/student-api";
import { ApiError } from "@/lib/api/client";
import {
  clearCachedActiveRide,
  readCachedActiveRide,
  writeCachedActiveRide,
} from "@/lib/active-ride";
import {
  CAMPUS_HUBS,
  type CampusHub,
  mergeCampusHubs,
} from "@/lib/data/campus-hubs";
import { buildScheduleTimeOptions } from "@/lib/data/schedule-options";
import { formatNaira } from "@/lib/formatters";

type FormLocation = {
  id: string;
  backendId: string;
  name: string;
  lat: number;
  lng: number;
  source: "hub" | "remote";
};

const SCHEDULE_OPTIONS = buildScheduleTimeOptions();

export function RequestOverview() {
  const router = useRouter();
  const { user, userDoc } = useAuth();
  const [entitlement, setEntitlement] = useState<RideEntitlement | null>(null);
  const [pickupPoints, setPickupPoints] = useState<PickupPoint[]>([]);
  const [managedLocations, setManagedLocations] = useState<ManagedLocation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMessage, setLoadingMessage] = useState("Loading request data...");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [pickupQuery, setPickupQuery] = useState("");
  const [pickupId, setPickupId] = useState("");
  const [destinationId, setDestinationId] = useState("");
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleTime, setScheduleTime] = useState("");

  useEffect(() => {
    let active = true;

    async function load() {
      setLoading(true);
      const cachedRide = user ? readCachedActiveRide(user.uid) : null;
      setLoadingMessage(
        cachedRide
          ? "Checking whether your last ride is still active..."
          : "Loading entitlement, pickup metadata, and active ride state...",
      );
      setError(null);

      try {
        const [nextEntitlement, nextPickups, nextManagedLocations, currentRide] =
          await Promise.all([
          getRideEntitlement(),
          getPickupPoints(),
          getManagedLocations().catch(() => null),
          getCurrentRide(),
        ]);

        if (!active) return;

        const ride = currentRide.ride;
        const rideId = ride?.rideId ?? ride?.id ?? null;
        if (ride && rideId && user) {
          writeCachedActiveRide({
            uid: user.uid,
            rideId,
            status: ride.status,
          });
          router.replace(`/ride/${rideId}`);
          return;
        }

        if (user) {
          clearCachedActiveRide(user.uid);
        }

        setEntitlement(nextEntitlement);
        setPickupPoints(nextPickups);
        setManagedLocations(nextManagedLocations ?? []);
      } catch (nextError) {
        if (!active) return;
        setError(
          nextError instanceof Error
            ? nextError.message
            : "Could not reach the backend from the request dashboard.",
        );
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void load();

    return () => {
      active = false;
    };
  }, [router, user]);

  const effectiveHubs = useMemo<CampusHub[]>(
    () => mergeCampusHubs(CAMPUS_HUBS, managedLocations),
    [managedLocations],
  );

  const pickupHubOptions = useMemo(
    () => effectiveHubs.filter((hub) => hub.enabled && hub.pickupEnabled),
    [effectiveHubs],
  );

  const destinationOptions = useMemo(
    () => effectiveHubs.filter((hub) => hub.enabled && hub.destinationEnabled),
    [effectiveHubs],
  );

  const pickupOptions = useMemo<FormLocation[]>(() => {
    const remotePickups = pickupPoints
      .filter((item) => item.id.trim().length > 0 && item.name.trim().length > 0)
      .map<FormLocation>((item) => ({
        id: `remote_${item.id}`,
        backendId: item.id,
        name: item.name,
        lat: item.lat,
        lng: item.lng,
        source: "remote",
      }));

    const hubPickups = pickupHubOptions.map<FormLocation>((hub) => ({
      id: `hub_${hub.id}`,
      backendId: hub.id,
      name: hub.name,
      lat: hub.lat,
      lng: hub.lng,
      source: "hub",
    }));

    return [...remotePickups, ...hubPickups];
  }, [pickupHubOptions, pickupPoints]);

  const filteredPickupOptions = useMemo(() => {
    const query = pickupQuery.trim().toLowerCase();
    if (!query) {
      return pickupOptions;
    }
    return pickupOptions.filter((item) => item.name.toLowerCase().includes(query));
  }, [pickupOptions, pickupQuery]);

  const selectedPickup = pickupOptions.find((item) => item.id === pickupId) ?? null;
  const selectedDestination =
    destinationOptions.find((item) => item.id === destinationId) ?? null;
  const isBlocked = entitlement?.blocked === true;

  useEffect(() => {
    if (loading || error != null) return;
    if (!isBlocked) return;
    router.replace("/subscription?reason=ride_limit");
  }, [error, isBlocked, loading, router]);

  return (
    <div className="grid gap-5 xl:grid-cols-[1.08fr_0.92fr]">
      <Panel
        eyebrow=""
        title="Request a ride"
        description=""
      >
        {loading ? (
          <p className="text-sm text-white/70">{loadingMessage}</p>
        ) : error ? (
          <ErrorBanner message={error} />
        ) : isBlocked ? (
          <p className="text-sm text-white/70">
            Redirecting you to subscription so you can restore ride access.
          </p>
        ) : (
          <form
            className="space-y-6"
            onSubmit={async (event) => {
              event.preventDefault();
              setError(null);

              if (selectedPickup == null) {
                setError("Choose a pickup location before requesting a ride.");
                return;
              }
              if (selectedDestination == null) {
                setError("Choose a destination before requesting a ride.");
                return;
              }
              if (scheduleEnabled && scheduleTime.trim().length === 0) {
                setError("Select a schedule time or switch back to an immediate ride.");
                return;
              }

              setSubmitting(true);
              try {
                const created = await createRideRequest({
                  id: `${Date.now()}`,
                  pickupId: selectedPickup.backendId,
                  pickupLat: selectedPickup.lat,
                  pickupLng: selectedPickup.lng,
                  pickupName: selectedPickup.name,
                  destinationId: selectedDestination.id,
                  destLat: selectedDestination.lat,
                  destLng: selectedDestination.lng,
                  destinationName: selectedDestination.name,
                  studentName: userDoc?.name,
                  studentPhone: userDoc?.phone,
                  ...(scheduleEnabled ? { scheduledTimeLabel: scheduleTime.trim() } : {}),
                });

                const rideId = created.id ?? created.rideId;
                if (!rideId) {
                  throw new Error("Ride was created but the backend did not return an ID.");
                }

                if (user) {
                  writeCachedActiveRide({
                    uid: user.uid,
                    rideId,
                    status: created.status,
                  });
                }
                router.push(`/ride/${rideId}`);
              } catch (nextError) {
                if (
                  nextError instanceof ApiError &&
                  nextError.payload?.code === "ACTIVE_RIDE_EXISTS"
                ) {
                  const existingRide = nextError.payload.ride;
                  const existingRideId =
                    typeof existingRide === "object" && existingRide != null
                      ? (
                          ("rideId" in existingRide ? existingRide.rideId : null) ??
                          ("id" in existingRide ? existingRide.id : null)
                        )
                      : null;
                  const existingStatus =
                    typeof existingRide === "object" &&
                    existingRide != null &&
                    "status" in existingRide &&
                    typeof existingRide.status === "string"
                      ? existingRide.status
                      : "waiting";
                  if (typeof existingRideId === "string" && existingRideId.trim().length > 0) {
                    if (user) {
                      writeCachedActiveRide({
                        uid: user.uid,
                        rideId: existingRideId,
                        status: existingStatus,
                      });
                    }
                    router.push(`/ride/${existingRideId}`);
                    return;
                  }
                }
                setError(
                  nextError instanceof Error
                    ? nextError.message
                    : "Could not create the ride request right now.",
                );
              } finally {
                setSubmitting(false);
              }
            }}
          >
            {error ? <ErrorBanner message={error} /> : null}

            <section className="grid gap-4">
              <div className="space-y-2">
                <label className="block text-sm font-medium text-white" htmlFor="pickup-search">
                  Pickup search
                </label>
                <Input
                  id="pickup-search"
                  placeholder="Search hostel, park, mosque..."
                  value={pickupQuery}
                  onChange={(event) => setPickupQuery(event.target.value)}
                />
              </div>

              <div className="space-y-2">
                <label className="block text-sm font-medium text-white" htmlFor="pickup-select">
                  Pickup location
                </label>
                <Select
                  id="pickup-select"
                  value={pickupId}
                  onChange={(event) => setPickupId(event.target.value)}
                >
                  <option value="">Select pickup</option>
                  {filteredPickupOptions.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                      {item.source === "remote" ? " (shared pickup)" : ""}
                    </option>
                  ))}
                </Select>
              </div>

              <div className="space-y-2">
                <label className="block text-sm font-medium text-white" htmlFor="destination-select">
                  Destination
                </label>
                <Select
                  id="destination-select"
                  value={destinationId}
                  onChange={(event) => setDestinationId(event.target.value)}
                >
                  <option value="">Select destination</option>
                  {destinationOptions.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </Select>
              </div>
            </section>

            <section className="rounded-[1.4rem] border border-white/10 bg-white/[0.04] p-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-sm font-semibold text-white">Schedule ride</p>
                  <p className="mt-1 text-sm leading-6 text-white/70">
                    Leave this off to request a ride immediately.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-sm font-medium text-white">
                  <input
                    checked={scheduleEnabled}
                    className="h-4 w-4 accent-[var(--accent)]"
                    type="checkbox"
                    onChange={(event) => {
                      setScheduleEnabled(event.target.checked);
                      if (!event.target.checked) {
                        setScheduleTime("");
                      } else if (!scheduleTime) {
                        setScheduleTime(SCHEDULE_OPTIONS[0] ?? "");
                      }
                    }}
                  />
                  Enable
                </label>
              </div>

              {scheduleEnabled ? (
                <div className="mt-4 space-y-2">
                  <label className="block text-sm font-medium text-white" htmlFor="schedule-time">
                    Schedule time
                  </label>
                  <Select
                    id="schedule-time"
                    value={scheduleTime}
                    onChange={(event) => setScheduleTime(event.target.value)}
                  >
                    <option value="">Select time</option>
                    {SCHEDULE_OPTIONS.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </Select>
                </div>
              ) : null}
            </section>

            <div className="flex flex-wrap gap-3">
              <Button disabled={submitting} type="submit">
                {submitting ? "Requesting ride..." : "Request ride"}
              </Button>
              <Button
                disabled={submitting}
                type="button"
                variant="ghost"
                onClick={() => {
                  setPickupQuery("");
                  setPickupId("");
                  setDestinationId("");
                  setScheduleEnabled(false);
                  setScheduleTime("");
                  setError(null);
                }}
              >
                Reset form
              </Button>
            </div>
          </form>
        )}
      </Panel>

      <div className="space-y-5">
        <Panel
          eyebrow=""
          title="Selected request"
          description=""
        >
          <dl className="grid gap-4">
            <SummaryRow label="Student" value={userDoc?.name ?? "Unknown"} />
            <SummaryRow label="Phone" value={userDoc?.phone ?? "Unknown"} />
            <SummaryRow label="Pickup" value={selectedPickup?.name ?? "Not selected"} />
            <SummaryRow
              label="Destination"
              value={selectedDestination?.name ?? "Not selected"}
            />
            <SummaryRow
              label="Schedule"
              value={scheduleEnabled ? scheduleTime || "Not selected" : "Immediate ride"}
            />
          </dl>
        </Panel>

        <Panel
          eyebrow="Entitlement"
          title="Ride access"
          description=""
        >
          {loading ? (
            <p className="text-sm text-white/70">Loading entitlement...</p>
          ) : entitlement ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <StatTile label="Completed rides" value={`${entitlement.completedRides}`} />
              <StatTile
                label="Remaining free rides"
                value={`${entitlement.remainingFreeRides}`}
              />
              <StatTile
                label="Subscription access"
                value={entitlement.hasActiveSubscription ? "Active" : "Inactive"}
              />
              <StatTile
                label="Monthly plan"
                value={formatNaira(entitlement.billingMonthlyAmountNaira)}
              />
            </div>
          ) : (
            <p className="text-sm text-white/70">Entitlement data is not available.</p>
          )}
        </Panel>

        <Panel
          eyebrow="Tracking"
          title="After submission"
          description="Successful requests transition straight into the ride tracking route, which polls the backend and supports manual refresh."
        >
          <Link
            className="inline-flex rounded-full border border-white/[0.12] bg-white/[0.06] px-4 py-2 font-medium text-white transition hover:bg-white/10"
            href="/subscription"
          >
            Open subscription page
          </Link>
        </Panel>
      </div>
    </div>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <p className="rounded-2xl border border-[rgba(255,107,99,0.24)] bg-[rgba(255,107,99,0.08)] px-4 py-3 text-sm text-white">
      {message}
    </p>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[1.25rem] border border-white/10 bg-white/[0.04] p-4">
      <dt className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
        {label}
      </dt>
      <dd className="mt-2 text-base font-medium text-white">{value}</dd>
    </div>
  );
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[1.4rem] border border-white/10 bg-white/[0.04] p-5">
      <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
        {label}
      </p>
      <p className="mt-3 text-3xl font-semibold tracking-[-0.04em] text-white">{value}</p>
    </div>
  );
}
