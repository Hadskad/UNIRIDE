"use client";

import type { Dispatch, SetStateAction } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type {
  AdminDriver,
  AdminDriverListResponse,
  AdminRide,
  AdminRideBucket,
  AdminRideListResponse,
} from "@/lib/admin/types";
import { formatNaira, formatTimestamp } from "@/lib/formatters";

const POLLING_INTERVAL_MS = 5_000;
const BUCKETS: AdminRideBucket[] = ["waiting", "active", "completed"];

type DashboardState = Record<AdminRideBucket, AdminRide[]>;
type AdminRideAction = "cancelled" | "completed";

export function AdminDashboard() {
  const mountedRef = useRef(true);
  const [ridesByBucket, setRidesByBucket] = useState<DashboardState>({
    waiting: [],
    active: [],
    completed: [],
  });
  const [drivers, setDrivers] = useState<AdminDriver[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [rideActionState, setRideActionState] = useState<Record<string, AdminRideAction | null>>(
    {},
  );

  const refreshDashboard = useCallback(async (mode: "initial" | "refresh") => {
      if (mode === "initial") {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setError(null);

      try {
        const [ridesResult, driversResult] = await Promise.allSettled([
          loadRideBuckets(),
          loadDrivers(),
        ]);

        let nextError: string | null = null;
        let didRefreshData = false;

        if (!mountedRef.current) return;

        if (ridesResult.status === "fulfilled") {
          setRidesByBucket(ridesResult.value);
          didRefreshData = true;
        } else {
          nextError = toErrorMessage(ridesResult.reason, "Could not load admin rides right now.");
        }

        if (driversResult.status === "fulfilled") {
          setDrivers(driversResult.value);
          didRefreshData = true;
        } else if (nextError == null) {
          nextError = toErrorMessage(
            driversResult.reason,
            "Could not load admin drivers right now.",
          );
        }

        if (didRefreshData) {
          setLastUpdatedAt(Date.now());
        }

        setError(nextError);
      } catch (nextError) {
        if (!mountedRef.current) return;
        setError(
          nextError instanceof Error
            ? nextError.message
            : "Could not load admin rides right now.",
        );
      } finally {
        if (!mountedRef.current) return;
        setLoading(false);
        setRefreshing(false);
      }
    }, []);

  useEffect(() => {
    mountedRef.current = true;

    void refreshDashboard("initial");
    const timer = window.setInterval(() => {
      void refreshDashboard("refresh");
    }, POLLING_INTERVAL_MS);

    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
    };
  }, [refreshDashboard]);

  const counts = useMemo(
    () => ({
      waiting: ridesByBucket.waiting.length,
      active: ridesByBucket.active.length,
      completed: ridesByBucket.completed.length,
      driversOnline: drivers.filter((driver) => driver.status === "online").length,
    }),
    [drivers, ridesByBucket],
  );

  return (
    <main className="px-4 py-5 md:px-6 md:py-6">
      <div className="page-shell">
        <header className="glass-panel mesh-glow rounded-[1.75rem] px-5 py-4 md:px-6">
          <div className="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.32em] text-[var(--accent)]">
                Uniride Admin
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <h1 className="text-2xl font-semibold tracking-[-0.04em] text-white">
                  Live ride operations
                </h1>
                <span className="rounded-full border border-white/10 bg-white/[0.06] px-3 py-1 font-mono text-[11px] uppercase tracking-[0.2em] text-white/60">
                  limited actions
                </span>
              </div>
              <p className="mt-3 text-sm leading-6 text-white/70">
                Auto-refreshing every 5 seconds so you can spot new waiting rides quickly, call drivers when needed, and intervene on ride state when necessary.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                disabled={refreshing}
                variant="secondary"
                onClick={() => void refreshDashboard("refresh")}
              >
                {refreshing ? "Refreshing..." : "Refresh now"}
              </Button>
              <Button
                variant="ghost"
                onClick={async () => {
                  await fetch("/api/admin/session", { method: "DELETE" });
                  window.location.reload();
                }}
              >
                Sign out
              </Button>
            </div>
          </div>
        </header>

        <section className="pt-5 md:pt-6">
          <div className="grid gap-5 md:grid-cols-4">
            <CountCard label="Waiting requests" value={`${counts.waiting}`} />
            <CountCard label="Accepted / active" value={`${counts.active}`} />
            <CountCard label="Completed rides" value={`${counts.completed}`} />
            <CountCard label="Drivers online" value={`${counts.driversOnline}`} />
          </div>

          {error ? (
            <p className="mt-5 rounded-2xl border border-[rgba(255,107,99,0.24)] bg-[rgba(255,107,99,0.08)] px-4 py-3 text-sm text-white">
              {error}
            </p>
          ) : null}

          <div className="mt-5 grid gap-5 xl:grid-cols-3">
            <RideBucketPanel
              bucket="waiting"
              description="New requests appear here as soon as students create them."
              emptyState={loading ? "Loading waiting rides..." : "No waiting ride requests right now."}
              lastUpdatedAt={lastUpdatedAt}
              onRideAction={async (rideId, action) => {
                await handleRideAction({
                  action,
                  rideId,
                  setError,
                  setRideActionState,
                  refreshDashboard,
                });
              }}
              rideActionState={rideActionState}
              rides={ridesByBucket.waiting}
              title="Waiting requests"
            />
            <RideBucketPanel
              bucket="active"
              description="Accepted, picked up, and in-progress rides stay here with driver details."
              emptyState={loading ? "Loading active rides..." : "No active rides right now."}
              lastUpdatedAt={lastUpdatedAt}
              onRideAction={async (rideId, action) => {
                await handleRideAction({
                  action,
                  rideId,
                  setError,
                  setRideActionState,
                  refreshDashboard,
                });
              }}
              rideActionState={rideActionState}
              rides={ridesByBucket.active}
              title="Accepted and active"
            />
            <RideBucketPanel
              bucket="completed"
              description="Completed rides stay visible here for quick operational review."
              emptyState={loading ? "Loading completed rides..." : "No completed rides yet."}
              lastUpdatedAt={lastUpdatedAt}
              onRideAction={async (rideId, action) => {
                await handleRideAction({
                  action,
                  rideId,
                  setError,
                  setRideActionState,
                  refreshDashboard,
                });
              }}
              rideActionState={rideActionState}
              rides={ridesByBucket.completed}
              title="Completed rides"
            />
          </div>

          <div className="mt-5">
            <DriversPanel
              drivers={drivers}
              emptyState={loading ? "Loading drivers..." : "No registered drivers found."}
              lastUpdatedAt={lastUpdatedAt}
            />
          </div>
        </section>
      </div>
    </main>
  );
}

async function loadRideBuckets() {
  const results = await Promise.all(
    BUCKETS.map(async (bucket) => {
      const response = await fetch(`/api/admin/rides?bucket=${bucket}`, {
        method: "GET",
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as
        | AdminRideListResponse
        | { error?: string }
        | null;
      if (!response.ok) {
        throw new Error(
          payload && "error" in payload && payload.error
            ? payload.error
            : `Failed to load ${bucket} rides.`,
        );
      }
      return payload as AdminRideListResponse;
    }),
  );

  return {
    waiting: results.find((item) => item.bucket === "waiting")?.rides ?? [],
    active: results.find((item) => item.bucket === "active")?.rides ?? [],
    completed: results.find((item) => item.bucket === "completed")?.rides ?? [],
  } satisfies DashboardState;
}

async function loadDrivers() {
  const response = await fetch("/api/admin/drivers", {
    method: "GET",
    cache: "no-store",
  });
  const payload = (await response.json().catch(() => null)) as
    | AdminDriverListResponse
    | { error?: string }
    | null;
  if (!response.ok) {
    throw new Error(
      payload && "error" in payload && payload.error
        ? payload.error
        : "Failed to load admin drivers.",
    );
  }

  return payload && "drivers" in payload && Array.isArray(payload.drivers)
    ? payload.drivers
    : [];
}

function toErrorMessage(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

function CountCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="glass-panel mesh-glow rounded-[1.5rem] p-5">
      <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
        {label}
      </p>
      <p className="mt-3 text-4xl font-semibold tracking-[-0.04em] text-white">{value}</p>
    </div>
  );
}

function DriversPanel({
  drivers,
  emptyState,
  lastUpdatedAt,
}: {
  drivers: AdminDriver[];
  emptyState: string;
  lastUpdatedAt: number | null;
}) {
  return (
    <Panel
      eyebrow="DRIVERS"
      title="Driver availability"
      description="All registered drivers with live online and offline status based on the last 90-second location heartbeat."
    >
      <div className="mb-4 text-xs text-white/50">
        Last refresh: {formatTimestamp(lastUpdatedAt)}
      </div>
      <div className="space-y-4">
        {drivers.length === 0 ? (
          <p className="text-sm text-white/70">{emptyState}</p>
        ) : (
          drivers.map((driver) => (
            <DriverCard key={driver.driverId} driver={driver} />
          ))
        )}
      </div>
    </Panel>
  );
}

function RideBucketPanel({
  bucket,
  title,
  description,
  rides,
  emptyState,
  lastUpdatedAt,
  rideActionState,
  onRideAction,
}: {
  bucket: AdminRideBucket;
  title: string;
  description: string;
  rides: AdminRide[];
  emptyState: string;
  lastUpdatedAt: number | null;
  rideActionState: Record<string, AdminRideAction | null>;
  onRideAction: (rideId: string, action: AdminRideAction) => Promise<void>;
}) {
  return (
    <Panel
      eyebrow={bucket.toUpperCase()}
      title={title}
      description={description}
    >
      <div className="mb-4 text-xs text-white/50">
        Last refresh: {formatTimestamp(lastUpdatedAt)}
      </div>
      <div className="space-y-4">
        {rides.length === 0 ? (
          <p className="text-sm text-white/70">{emptyState}</p>
        ) : (
          rides.map((ride) => (
            <RideCard
              bucket={bucket}
              key={ride.id}
              onAdminAction={onRideAction}
              pendingAction={rideActionState[ride.id] ?? null}
              referenceTime={lastUpdatedAt}
              ride={ride}
            />
          ))
        )}
      </div>
    </Panel>
  );
}

function DriverCard({ driver }: { driver: AdminDriver }) {
  const isOnline = driver.status === "online";

  return (
    <article className="rounded-[1.4rem] border border-white/10 bg-white/[0.04] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
            Driver
          </p>
          <h3 className="mt-2 text-lg font-semibold text-white">
            {driver.name ?? "Unnamed driver"}
          </h3>
        </div>
        <span
          className={[
            "rounded-full border px-3 py-1 font-mono text-[11px] uppercase tracking-[0.2em]",
            isOnline
              ? "border-[rgba(65,179,73,0.32)] bg-[rgba(65,179,73,0.14)] text-[#8CFFA1]"
              : "border-white/10 bg-white/[0.06] text-white/65",
          ].join(" ")}
        >
          {isOnline ? "Online" : "Offline"}
        </span>
      </div>

      <dl className="mt-4 grid gap-3 md:grid-cols-2">
        <AdminField label="Phone" value={driver.phone ?? "Not available"} />
        <AdminField label="Plate number" value={driver.plateNumber ?? "Not available"} />
        <AdminField label="Driver ID" value={driver.driverId} />
        <AdminField label="Last seen" value={formatLastSeen(driver.lastSeenAt)} />
      </dl>
    </article>
  );
}

function RideCard({
  bucket,
  onAdminAction,
  pendingAction,
  ride,
  referenceTime,
}: {
  bucket: AdminRideBucket;
  onAdminAction: (rideId: string, action: AdminRideAction) => Promise<void>;
  pendingAction: AdminRideAction | null;
  ride: AdminRide;
  referenceTime: number | null;
}) {
  const isNewWaitingRide =
    bucket === "waiting" &&
    typeof referenceTime === "number" &&
    typeof ride.createdAt === "number" &&
    referenceTime - ride.createdAt <= 60_000;
  const actions = getRideAdminActions(ride.status);

  return (
    <article
      className={[
        "rounded-[1.4rem] border p-4",
        isNewWaitingRide
          ? "border-[rgba(243,195,84,0.35)] bg-[rgba(243,195,84,0.10)]"
          : "border-white/10 bg-white/[0.04]",
      ].join(" ")}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
            Ride ID
          </p>
          <h3 className="mt-2 text-lg font-semibold text-white">{ride.id}</h3>
        </div>
        <span className="rounded-full border border-white/10 bg-white/[0.06] px-3 py-1 font-mono text-[11px] uppercase tracking-[0.2em] text-white/70">
          {ride.status.replaceAll("_", " ")}
        </span>
      </div>

      <dl className="mt-4 grid gap-3">
        <AdminField label="Student" value={ride.studentName ?? "Not available"} />
        <AdminField label="Phone" value={ride.studentPhone ?? "Not available"} />
        <AdminField label="Pickup" value={ride.pickupName ?? "Not available"} />
        <AdminField label="Destination" value={ride.destinationName ?? "Not available"} />
        <AdminField label="Scheduled time" value={ride.scheduledTimeLabel ?? "Immediate ride"} />
        <AdminField label="Driver" value={ride.driverName ?? "Not assigned"} />
        <AdminField label="Driver phone" value={ride.driverPhone ?? "Not assigned"} />
        <AdminField label="Vehicle" value={ride.vehicleInfo ?? "Not assigned"} />
        <AdminField
          label="Fare"
          value={ride.fareNaira == null ? "Not available" : formatNaira(ride.fareNaira)}
        />
        <AdminField label="Created" value={formatTimestamp(ride.createdAt)} />
        <AdminField label="Updated" value={formatTimestamp(ride.updatedAt)} />
        {bucket === "completed" ? (
          <AdminField label="Completed" value={formatTimestamp(ride.completedAt)} />
        ) : null}
      </dl>

      {actions.length > 0 ? (
        <div className="mt-4 flex flex-col gap-3">
          {actions.includes("cancelled") ? (
            <Button
              className="bg-[#D84F4F] text-white hover:brightness-105"
              disabled={pendingAction != null}
              onClick={() => void onAdminAction(ride.id, "cancelled")}
            >
              {pendingAction === "cancelled" ? "Cancelling..." : "Cancel request"}
            </Button>
          ) : null}
          {actions.includes("completed") ? (
            <Button
              disabled={pendingAction != null}
              onClick={() => void onAdminAction(ride.id, "completed")}
            >
              {pendingAction === "completed" ? "Completing..." : "Complete ride"}
            </Button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function formatLastSeen(lastSeenAt: number | null) {
  if (lastSeenAt == null) return "No heartbeat yet";

  const diffMs = Date.now() - lastSeenAt;
  if (!Number.isFinite(diffMs) || diffMs < 0) {
    return formatTimestamp(lastSeenAt);
  }

  if (diffMs < 10_000) return "Just now";

  const seconds = Math.floor(diffMs / 1_000);
  if (seconds < 60) {
    return `${seconds}s ago`;
  }

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }

  return formatTimestamp(lastSeenAt);
}

function AdminField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="font-mono text-[11px] uppercase tracking-[0.2em] text-white/50">
        {label}
      </dt>
      <dd className="mt-1 text-sm leading-6 text-white">{value}</dd>
    </div>
  );
}

function getRideAdminActions(status: string): AdminRideAction[] {
  const normalized = status.trim().toLowerCase();
  switch (normalized) {
    case "waiting":
      return ["cancelled"];
    case "accepted":
      return ["cancelled", "completed"];
    case "picked_up":
    case "in_progress":
      return ["completed"];
    default:
      return [];
  }
}

async function handleRideAction({
  action,
  rideId,
  setError,
  setRideActionState,
  refreshDashboard,
}: {
  action: AdminRideAction;
  rideId: string;
  setError: (value: string | null) => void;
  setRideActionState: Dispatch<SetStateAction<Record<string, AdminRideAction | null>>>;
  refreshDashboard: (mode: "initial" | "refresh") => Promise<void>;
}) {
  setRideActionState((current) => ({ ...current, [rideId]: action }));
  setError(null);

  try {
    const response = await fetch(`/api/admin/rides/${encodeURIComponent(rideId)}/status`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: action }),
    });

    const payload = (await response.json().catch(() => null)) as { error?: string } | null;
    if (!response.ok) {
      throw new Error(payload?.error || "Failed to update ride status.");
    }

    await refreshDashboard("refresh");
  } catch (nextError) {
    setError(
      nextError instanceof Error
        ? nextError.message
        : "Failed to update ride status.",
    );
  } finally {
    setRideActionState((current) => ({ ...current, [rideId]: null }));
  }
}
