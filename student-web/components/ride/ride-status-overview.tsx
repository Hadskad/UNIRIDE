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

  return (
    <div className="grid gap-5 xl:grid-cols-[1.1fr_0.9fr]">
      <Panel
        eyebrow="Searching"
        title={rideStatusTitle(status)}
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
                {rideStatusTitle(status)}
              </h3>
              <p className="mt-3 max-w-2xl text-sm leading-7 text-white/70">
                {rideStatusMessage(status)}
              </p>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <Metric label="Request ID" value={rideId} />
              <Metric
                label="Last checked"
                value={lastCheckedAt ? lastCheckedAt.toLocaleTimeString("en-NG") : "Just now"}
              />
              <Metric
                label="Scheduled time"
                value={ride.scheduledTimeLabel ?? "Immediate ride"}
              />
              <Metric
                label="Pickup"
                value={ride.pickupName ?? "Not available"}
              />
              <Metric
                label="Destination"
                value={ride.destinationName ?? "Not available"}
              />
              <Metric
                label="Fare"
                value={
                  fareAvailable
                    ? formatNaira(ride.fareNaira ?? 0)
                    : fareMessage ?? "Not available yet"
                }
              />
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
