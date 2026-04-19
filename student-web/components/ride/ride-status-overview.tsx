"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import {
  type RideStatusSnapshot,
  getRideStatus,
  updateRideStatus,
} from "@/lib/api/student-api";
import {
  clearCachedActiveRide,
  isResumableRideStatus,
  writeCachedActiveRide,
} from "@/lib/active-ride";
import {
  formatDistanceMeters,
  formatNaira,
  formatTimestamp,
} from "@/lib/formatters";
import { RIDE_STATUS, rideStatusMessage, rideStatusTitle, rideStatusTone } from "@/lib/ride-status";

const POLLING_INTERVAL_MS = 10_000;

export function RideStatusOverview({ rideId }: { rideId: string }) {
  const { user } = useAuth();
  const [ride, setRide] = useState<RideStatusSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<Date | null>(null);

  useEffect(() => {
    let active = true;

    async function load(showRefreshState: boolean) {
      if (showRefreshState) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const nextRide = await getRideStatus(rideId);
        if (!active) return;
        setRide(nextRide);
        setLastCheckedAt(new Date());
      } catch (nextError) {
        if (!active) return;
        setError(
          nextError instanceof Error
            ? nextError.message
            : "Could not load the ride status from the backend.",
        );
      } finally {
        if (!active) return;
        setLoading(false);
        setRefreshing(false);
      }
    }

    void load(false);

    const timer = window.setInterval(() => {
      void load(true);
    }, POLLING_INTERVAL_MS);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [rideId]);

  useEffect(() => {
    if (!user || !ride) return;

    if (isResumableRideStatus(ride.status)) {
      writeCachedActiveRide({
        uid: user.uid,
        rideId,
        status: ride.status,
      });
      return;
    }

    clearCachedActiveRide(user.uid);
  }, [ride, rideId, user]);

  const status = ride?.status ?? "unknown";
  const canCancel =
    status === RIDE_STATUS.waiting || status === RIDE_STATUS.accepted;
  const fareAvailable = ride?.fareNaira != null;
  const fareMessage = ride?.fareMessage?.trim() || null;
  const waitingSearch = status === RIDE_STATUS.waiting ? ride?.searchProgress ?? null : null;
  const statusHeading =
    status === RIDE_STATUS.waiting ? "Finding your Keke" : rideStatusTitle(status);
  const statusBody =
    status === RIDE_STATUS.waiting
      ? buildWaitingStatusMessage({
          ride,
          waitingSearch,
        })
      : rideStatusMessage(status);

  return (
    <div className="grid gap-5 xl:grid-cols-[1.1fr_0.9fr]">
      <Panel
        eyebrow="Searching"
        title={statusHeading}
        description=""
      >
        {loading ? (
          <p className="text-sm text-white/70">Loading ride status...</p>
        ) : error ? (
          <ErrorBanner message={error} />
        ) : ride ? (
          <div className="space-y-5">
            <div className="rounded-[1.5rem] border border-white/10 bg-white/[0.04] p-5">
              <p className={`text-sm font-semibold uppercase tracking-[0.24em] ${rideStatusTone(status)}`}>
                {status.replaceAll("_", " ")}
              </p>
              <h3 className="mt-3 text-2xl font-semibold tracking-[-0.04em] text-white">
                {statusHeading}
              </h3>
              <p className="mt-3 max-w-2xl text-sm leading-7 text-white/70">
                {statusBody}
              </p>
            </div>

            {status === RIDE_STATUS.waiting ? (
              <WaitingSearchPanel
                lastCheckedAt={lastCheckedAt}
                ride={ride}
              />
            ) : null}

            <div className="grid gap-4 md:grid-cols-2">
              <Metric
                label="Last checked"
                value={lastCheckedAt ? lastCheckedAt.toLocaleTimeString("en-NG") : "Just now"}
              />
              <Metric
                label="Requested"
                value={formatTimestamp(ride.createdAt)}
              />
              <Metric
                label="Scheduled time"
                value={ride.scheduledTimeLabel ?? "Immediate ride"}
              />
              <Metric
                label="Fare"
                value={
                  fareAvailable
                    ? formatNaira(ride.fareNaira ?? 0)
                    : fareMessage ?? "Not available yet"
                }
              />
              <Metric label="Request ID" value={rideId} />
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <Metric
                label="Pickup"
                value={ride.pickupName ?? "Not available"}
              />
              <Metric
                label="Destination"
                value={ride.destinationName ?? "Not available"}
              />
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <Metric
                label="Route fare"
                value={
                  ride?.routeBaseFareNaira != null
                    ? formatNaira(ride.routeBaseFareNaira)
                    : "Not available"
                }
              />
              <Metric
                label="Pickup charge"
                value={
                  ride?.driverPickupSurchargeNaira != null
                    ? formatNaira(ride.driverPickupSurchargeNaira)
                    : "Not available"
                }
              />
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <Metric label="Driver name" value={ride.driverName ?? "Not assigned"} />
              <Metric label="Driver phone" value={ride.driverPhone ?? "Not assigned"} />
              <Metric label="Vehicle" value={ride.vehicleInfo ?? "Not available"} />
              <Metric
                label="Driver to pickup"
                value={formatDistanceMeters(ride.driverToPickupMeters)}
              />
              <Metric
                label="Pickup to destination"
                value={formatDistanceMeters(ride.pickupToDestinationMeters)}
              />
              <Metric label="Total distance" value={formatDistanceMeters(ride.totalMeters)} />
            </div>

            {fareMessage ? (
              <div className="rounded-[1.25rem] border border-[rgba(242,193,78,0.24)] bg-[rgba(242,193,78,0.08)] p-4">
                <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
                  Pricing note
                </p>
                <p className="mt-2 text-sm font-medium text-white">{fareMessage}</p>
              </div>
            ) : null}

            <div className="flex flex-wrap gap-3">
              <Button
                disabled={refreshing}
                onClick={async () => {
                  setRefreshing(true);
                  setError(null);
                  try {
                    const nextRide = await getRideStatus(rideId);
                    setRide(nextRide);
                    setLastCheckedAt(new Date());
                  } catch (nextError) {
                    setError(
                      nextError instanceof Error
                        ? nextError.message
                        : "Could not refresh ride status right now.",
                    );
                  } finally {
                    setRefreshing(false);
                  }
                }}
                variant="secondary"
              >
                {refreshing ? "Refreshing..." : "Refresh now"}
              </Button>

              {canCancel ? (
                <Button
                  disabled={cancelling}
                  onClick={async () => {
                    setCancelling(true);
                    setError(null);
                    try {
                      await updateRideStatus({
                        rideId,
                        status: RIDE_STATUS.cancelled,
                      });
                      const nextRide = await getRideStatus(rideId);
                      setRide(nextRide);
                      setLastCheckedAt(new Date());
                    } catch (nextError) {
                      setError(
                        nextError instanceof Error
                          ? nextError.message
                          : "Could not cancel this ride right now.",
                      );
                    } finally {
                      setCancelling(false);
                    }
                  }}
                >
                  {cancelling ? "Cancelling..." : "Cancel ride"}
                </Button>
              ) : null}

              <Link
                className="inline-flex items-center justify-center rounded-full px-5 py-3 text-sm font-semibold text-[var(--muted)] transition hover:bg-white/[0.08] hover:text-white"
                href="/request"
              >
                Back to request page
              </Link>
            </div>
          </div>
        ) : (
          <p className="text-sm text-white/70">Ride data is not available.</p>
        )}
      </Panel>

      <div className="space-y-5">
        <Panel
          eyebrow="Status guide"
          title="What each state means"
          description="These are the same core states already used by the mobile app and backend."
        >
          <div className="space-y-3">
            <GuideItem label="waiting" body="The request exists but no driver has accepted it yet." />
            <GuideItem label="accepted" body="A driver accepted the request and pricing details should be available." />
            <GuideItem label="picked_up" body="Pickup has happened and the ride is underway." />
            <GuideItem label="in_progress" body="The trip is still in motion." />
            <GuideItem label="completed" body="The ride finished successfully." />
            <GuideItem label="cancelled" body="The student cancelled the request before completion." />
          </div>
        </Panel>

        <Panel
          eyebrow="Fare metadata"
          title="Fare visibility"
          description="The backend only exposes pricing details after the request moves beyond the waiting state."
        >
          <dl className="grid gap-4">
            <Metric
              label="Fare calculated at"
              value={formatTimestamp(ride?.fareCalculatedAt)}
            />
            <Metric
              label="Current availability"
              value={fareAvailable || fareMessage ? "Visible" : "Hidden until acceptance"}
            />
          </dl>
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

function WaitingSearchPanel({
  ride,
  lastCheckedAt,
}: {
  ride: RideStatusSnapshot;
  lastCheckedAt: Date | null;
}) {
  const search = ride.searchProgress ?? null;
  const notifiedDriversCount = search?.notifiedDriversCount ?? null;
  const currentStep = search?.currentStep ?? null;
  const maxStep = search?.maxStep ?? null;
  const currentRadiusMeters = search?.currentRadiusMeters ?? null;
  const maxRadiusMeters = search?.maxRadiusMeters ?? null;
  const lastNotifiedAt = search?.lastNotifiedAt ?? null;
  const progressValue =
    currentRadiusMeters != null &&
    maxRadiusMeters != null &&
    maxRadiusMeters > 0
      ? Math.min(1, Math.max(0, currentRadiusMeters / maxRadiusMeters))
      : null;

  return (
    <div className="rounded-[1.5rem] border border-white/10 bg-white/[0.04] p-5">
      <div className="flex items-center gap-3">
        <span className="h-3 w-3 rounded-full bg-[var(--accent)]" />
        <h4 className="text-lg font-semibold text-white">Live search activity</h4>
      </div>

      <p className="mt-3 text-sm leading-7 text-white/70">
        {buildWaitingActivityCopy({
          ride,
          search,
        })}
      </p>

      {currentStep != null || currentRadiusMeters != null ? (
        <p className="mt-4 font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
          {buildSearchPhaseLabel({
            currentStep,
            maxStep,
            currentRadiusMeters,
            maxRadiusMeters,
          })}
        </p>
      ) : null}

      {progressValue != null ? (
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/10">
          <div
            aria-hidden
            className="h-full rounded-full bg-[var(--accent)]"
            style={{ width: `${progressValue * 100}%` }}
          />
        </div>
      ) : null}

      <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Metric
          label="Request"
          value={ride.id || ride.rideId ? "Sent" : "Checking"}
        />
        <Metric
          label="Drivers notified"
          value={
            notifiedDriversCount == null ? "Checking" : `${notifiedDriversCount}`
          }
        />
        <Metric
          label="Search radius"
          value={formatSearchRadius(currentRadiusMeters)}
        />
        <Metric
          label="Last driver alert"
          value={formatRelativeTimestamp(lastNotifiedAt)}
        />
        <Metric
          label="Last checked"
          value={lastCheckedAt ? lastCheckedAt.toLocaleTimeString("en-NG") : "Waiting"}
        />
      </div>

      <p className="mt-4 text-xs font-medium text-white/55">
        This page refreshes every 10 seconds while it remains open.
      </p>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[1.35rem] border border-white/10 bg-white/[0.04] p-4">
      <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
        {label}
      </p>
      <p className="mt-2 text-lg font-medium text-white">{value}</p>
    </div>
  );
}

function GuideItem({ label, body }: { label: string; body: string }) {
  return (
    <div className="rounded-[1.25rem] border border-white/10 bg-white/[0.04] p-4">
      <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
        {label}
      </p>
      <p className="mt-2 text-sm leading-6 text-white/70">{body}</p>
    </div>
  );
}

function buildWaitingStatusMessage({
  ride,
  waitingSearch,
}: {
  ride: RideStatusSnapshot | null;
  waitingSearch: RideStatusSnapshot["searchProgress"];
}) {
  const pickupName = ride?.pickupName?.trim() || "your pickup point";
  const notifiedDriversCount = waitingSearch?.notifiedDriversCount ?? null;

  if (notifiedDriversCount != null && notifiedDriversCount > 0) {
    return `Your request is live. We are notifying available drivers near ${pickupName} and checking for updates every 10 seconds.`;
  }

  if (waitingSearch?.currentRadiusMeters != null || waitingSearch?.currentStep != null) {
    return `Your request is live. We are actively searching for available drivers near ${pickupName}.`;
  }

  return "Your request is live on the server. We are checking for updates every 10 seconds.";
}

function buildWaitingActivityCopy({
  ride,
  search,
}: {
  ride: RideStatusSnapshot;
  search: RideStatusSnapshot["searchProgress"];
}) {
  const notifiedDriversCount = search?.notifiedDriversCount ?? null;
  const pickupName = ride.pickupName?.trim() || "your pickup point";

  if (notifiedDriversCount != null && notifiedDriversCount > 0) {
    return `${notifiedDriversCount} driver${notifiedDriversCount === 1 ? "" : "s"} notified so far around ${pickupName}. We will keep expanding the search when needed.`;
  }

  if (search?.currentRadiusMeters != null || search?.currentStep != null) {
    return `The request is active and the system is searching around ${pickupName} for available drivers.`;
  }

  return "The request is active and the system is checking for available drivers.";
}

function buildSearchPhaseLabel({
  currentStep,
  maxStep,
  currentRadiusMeters,
  maxRadiusMeters,
}: {
  currentStep: number | null;
  maxStep: number | null;
  currentRadiusMeters: number | null;
  maxRadiusMeters: number | null;
}) {
  if (currentStep != null && maxStep != null) {
    const suffix =
      currentRadiusMeters != null && maxRadiusMeters != null
        ? ` within ${formatSearchRadius(currentRadiusMeters)} of ${formatSearchRadius(maxRadiusMeters)}`
        : "";
    return `Search step ${currentStep} of ${maxStep}${suffix}`;
  }

  if (currentRadiusMeters != null) {
    return `Current search area ${formatSearchRadius(currentRadiusMeters)}`;
  }

  return "Search in progress";
}

function formatSearchRadius(distanceMeters: number | null | undefined) {
  if (distanceMeters == null || !Number.isFinite(distanceMeters)) {
    return "Checking";
  }

  if (distanceMeters < 1000) {
    return `${Math.round(distanceMeters)} m`;
  }

  const kilometers = distanceMeters / 1000;
  return `${kilometers.toFixed(kilometers >= 10 ? 0 : 1)} km`;
}

function formatRelativeTimestamp(timestampMs: number | null | undefined) {
  if (timestampMs == null || !Number.isFinite(timestampMs)) {
    return "None yet";
  }

  const diffMs = Date.now() - timestampMs;
  if (diffMs < 5_000) return "Just now";

  const diffSeconds = Math.floor(diffMs / 1000);
  if (diffSeconds < 60) return `${diffSeconds}s ago`;

  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;

  const diffHours = Math.floor(diffMinutes / 60);
  return `${diffHours}h ago`;
}
