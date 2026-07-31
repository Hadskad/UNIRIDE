'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import { AuthGate } from '@/components/auth-gate';
import { SharedScheduledMetricCards } from '@/components/shared-scheduled-metric-cards';
import { SharedScheduledDemandTables } from '@/components/shared-scheduled-demand-tables';
import { Sidebar } from '@/components/sidebar';
import { Button } from '@/components/ui/button';
import { getAdminSharedScheduledMetrics } from '@/lib/admin-api';
import { useAuth } from '@/lib/auth-context';
import {
  AdminSharedScheduledMetricsResponse,
  SharedScheduledDemandByRouteRow,
  SharedScheduledDemandByTimeRow,
  SharedScheduledMetricsSummary,
  SharedScheduledRoutePage,
} from '@/types/shared-scheduled-metrics';

const DAY_MS = 24 * 60 * 60 * 1000;
const AUTO_REFRESH_INTERVAL_MS = 10_000;
const MIN_BACKGROUND_REFRESH_GAP_MS = 1_000;
const ROUTE_PAGE_SIZE = 50;

type RangePreset = 'today' | '7d' | '30d' | 'custom';
type LiveRangePreset = Exclude<RangePreset, 'custom'>;

interface ResolvedDateRange {
  from: number;
  to: number;
  preset: RangePreset;
}

type DateFilter =
  | { preset: LiveRangePreset }
  | { preset: 'custom'; from: number; to: number };

function lagosDateString(timestamp: number) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function addDays(date: string, days: number) {
  const timestamp = Date.parse(`${date}T00:00:00Z`) + days * DAY_MS;
  return new Date(timestamp).toISOString().slice(0, 10);
}

function lagosDayStart(date: string) {
  return Date.parse(`${date}T00:00:00+01:00`);
}

function presetRange(
  preset: LiveRangePreset,
  now: number
): ResolvedDateRange {
  const today = lagosDateString(now);
  const days = preset === 'today' ? 1 : preset === '7d' ? 7 : 30;
  return {
    from: lagosDayStart(addDays(today, -(days - 1))),
    to: now,
    preset,
  };
}

function resolveRange(filter: DateFilter, now: number): ResolvedDateRange {
  return filter.preset === 'custom'
    ? { ...filter, preset: 'custom' }
    : presetRange(filter.preset, now);
}

function isAbortError(error: unknown) {
  return error instanceof Error && error.name === 'AbortError';
}

function formatTimestamp(timestamp: number) {
  return new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(timestamp));
}

function validResponse(response: AdminSharedScheduledMetricsResponse) {
  const summary = response?.summary;
  const range = response?.range;
  const routePage = response?.routePage;
  if (
    !summary ||
    !range ||
    !routePage ||
    !Array.isArray(response.demandByRoute) ||
    !Array.isArray(response.demandByTime)
  ) return false;
  const integerValues = [
    range.from,
    range.to,
    range.effectiveFrom,
    summary.totalRideRequests,
    summary.served,
    summary.grouped,
    summary.groupingFailures,
    summary.batchFullErrors,
    summary.notGrouped,
    summary.trackingCompleteFrom,
    summary.calculatedAt,
    response.unattributedRequestCount,
    routePage.offset,
    routePage.limit,
    routePage.totalRows,
  ];
  const validDimension = (row: { weekday: number; slotMinutes: number }) =>
    Number.isSafeInteger(row.weekday) &&
    row.weekday >= 1 &&
    row.weekday <= 7 &&
    Number.isSafeInteger(row.slotMinutes) &&
    row.slotMinutes >= 0 &&
    row.slotMinutes < 24 * 60 &&
    row.slotMinutes % 20 === 0;
  const timeTotals = response.demandByTime.reduce(
    (totals, row) => ({
      requested: totals.requested + row.requested,
      served: totals.served + row.served,
      batchFull: totals.batchFull + row.batchFull,
    }),
    { requested: 0, served: 0, batchFull: 0 }
  );
  return (
    range.cohort === 'attempted_at' &&
    integerValues.every((value) => Number.isSafeInteger(value) && value >= 0) &&
    range.to > range.from &&
    range.effectiveFrom === Math.max(range.from, summary.trackingCompleteFrom) &&
    summary.coverageComplete ===
      (range.from >= summary.trackingCompleteFrom) &&
    summary.notGrouped === summary.totalRideRequests - summary.grouped &&
    summary.grouped <= summary.totalRideRequests &&
    summary.served <= summary.grouped &&
    summary.groupingFailures <= summary.notGrouped &&
    summary.batchFullErrors <= summary.notGrouped &&
    response.unattributedRequestCount <= summary.totalRideRequests &&
    routePage.limit === ROUTE_PAGE_SIZE &&
    response.demandByRoute.length <= routePage.limit &&
    routePage.hasPrevious === (routePage.offset > 0) &&
    routePage.hasNext ===
      (routePage.offset + response.demandByRoute.length < routePage.totalRows) &&
    response.demandByRoute.every(
      (row) =>
        validDimension(row) &&
        Boolean(row.pickupName) &&
        Boolean(row.destinationName) &&
        [
          row.requested,
          row.grouped,
          row.assigningDriver,
          row.driverAssigned,
          row.notGrouped,
        ].every(
          (value) => Number.isSafeInteger(value) && value >= 0
        ) &&
        row.notGrouped === row.requested - row.grouped &&
        row.assigningDriver <= row.grouped &&
        row.driverAssigned <= row.grouped &&
        row.assigningDriver + row.driverAssigned <= row.grouped
    ) &&
    response.demandByTime.every(
      (row) =>
        validDimension(row) &&
        [row.requested, row.served, row.batchFull].every(
          (value) => Number.isSafeInteger(value) && value >= 0
        ) &&
        row.served <= row.requested &&
        row.batchFull <= row.requested
    ) &&
    timeTotals.requested === summary.totalRideRequests &&
    timeTotals.served === summary.served &&
    timeTotals.batchFull === summary.batchFullErrors
  );
}

function DashboardContent() {
  const { user, signOut } = useAuth();
  const [filter, setFilter] = useState<DateFilter>({ preset: '30d' });
  const [customFrom, setCustomFrom] = useState(() =>
    lagosDateString(Date.now() - 29 * DAY_MS)
  );
  const [customTo, setCustomTo] = useState(() => lagosDateString(Date.now()));
  const [summary, setSummary] =
    useState<SharedScheduledMetricsSummary | null>(null);
  const [demandByRoute, setDemandByRoute] = useState<
    SharedScheduledDemandByRouteRow[]
  >([]);
  const [demandByTime, setDemandByTime] = useState<
    SharedScheduledDemandByTimeRow[]
  >([]);
  const [routePage, setRoutePage] = useState<SharedScheduledRoutePage | null>(null);
  const [routeOffset, setRouteOffset] = useState(0);
  const [unattributedRequestCount, setUnattributedRequestCount] = useState(0);
  const [effectiveFrom, setEffectiveFrom] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(false);
  const requestId = useRef(0);
  const requestAbortController = useRef<AbortController | null>(null);
  const lastRequestStartedAt = useRef(0);
  const requestInFlight = useRef(false);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    const syncSidebar = () => setIsSidebarExpanded(mediaQuery.matches);
    syncSidebar();
    mediaQuery.addEventListener('change', syncSidebar);
    return () => mediaQuery.removeEventListener('change', syncSidebar);
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => {
      const query = new URLSearchParams(window.location.search);
      const preset = query.get('range');
      if (preset === 'today' || preset === '7d' || preset === '30d') {
        setFilter({ preset });
      } else {
        const from = Number(query.get('from'));
        const to = Number(query.get('to'));
        if (
          Number.isSafeInteger(from) &&
          Number.isSafeInteger(to) &&
          from >= 0 &&
          to > from &&
          to - from <= 366 * DAY_MS
        ) {
          setFilter({ preset: 'custom', from, to });
          setCustomFrom(lagosDateString(from));
          setCustomTo(lagosDateString(Math.max(from, to - 1)));
        }
      }
      setInitialized(true);
    }, 0);
    return () => window.clearTimeout(task);
  }, []);

  const loadMetrics = useCallback(
    async ({ background = false }: { background?: boolean } = {}) => {
      if (!user || !initialized) return;
      const requestedRange = resolveRange(filter, Date.now());
      const activeRequest = ++requestId.current;
      requestAbortController.current?.abort();
      const abortController = new AbortController();
      requestAbortController.current = abortController;
      lastRequestStartedAt.current = Date.now();
      requestInFlight.current = true;
      if (!background) {
        setLoading(true);
        setError(null);
      }

      try {
        const response = await getAdminSharedScheduledMetrics(
          user,
          {
            from: requestedRange.from,
            to: requestedRange.to,
            routeOffset,
            routeLimit: ROUTE_PAGE_SIZE,
          },
          abortController.signal
        );
        if (activeRequest !== requestId.current) return;
        if (
          !validResponse(response) ||
          response.range.from !== requestedRange.from ||
          response.range.to !== requestedRange.to
        ) {
          throw new Error(
            'The shared-scheduled metrics response failed integrity validation.'
          );
        }
        setSummary(response.summary);
        setDemandByRoute(response.demandByRoute);
        setDemandByTime(response.demandByTime);
        setRoutePage(response.routePage);
        setUnattributedRequestCount(response.unattributedRequestCount);
        setEffectiveFrom(response.range.effectiveFrom);
        setError(null);
      } catch (loadError) {
        if (activeRequest !== requestId.current || isAbortError(loadError)) return;
        setError(
          loadError instanceof Error
            ? loadError.message
            : 'Unable to load shared-scheduled metrics.'
        );
      } finally {
        if (activeRequest === requestId.current) {
          requestInFlight.current = false;
          setLoading(false);
        }
      }
    },
    [filter, initialized, routeOffset, user]
  );

  useEffect(() => {
    const task = window.setTimeout(() => void loadMetrics(), 0);
    return () => window.clearTimeout(task);
  }, [loadMetrics]);

  useEffect(() => {
    if (!initialized || !user) return;

    const refreshIfVisible = () => {
      const now = Date.now();
      if (
        document.visibilityState !== 'visible' ||
        requestInFlight.current ||
        now - lastRequestStartedAt.current < MIN_BACKGROUND_REFRESH_GAP_MS
      ) {
        return;
      }
      void loadMetrics({ background: true });
    };

    const interval = window.setInterval(
      refreshIfVisible,
      AUTO_REFRESH_INTERVAL_MS
    );
    document.addEventListener('visibilitychange', refreshIfVisible);
    window.addEventListener('focus', refreshIfVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshIfVisible);
      window.removeEventListener('focus', refreshIfVisible);
    };
  }, [initialized, loadMetrics, user]);

  useEffect(
    () => () => {
      requestId.current += 1;
      requestAbortController.current?.abort();
      requestInFlight.current = false;
    },
    []
  );

  function applyFilter(nextFilter: DateFilter) {
    requestId.current += 1;
    requestAbortController.current?.abort();
    requestInFlight.current = false;
    setError(null);
    setSummary(null);
    setDemandByRoute([]);
    setDemandByTime([]);
    setRoutePage(null);
    setRouteOffset(0);
    setUnattributedRequestCount(0);
    setEffectiveFrom(null);
    setFilter(nextFilter);
    const url = new URL(window.location.href);
    url.searchParams.set('range', nextFilter.preset);
    if (nextFilter.preset === 'custom') {
      url.searchParams.set('from', String(nextFilter.from));
      url.searchParams.set('to', String(nextFilter.to));
    } else {
      url.searchParams.delete('from');
      url.searchParams.delete('to');
    }
    window.history.replaceState({}, '', url);
  }

  function applyCustomRange() {
    const from = lagosDayStart(customFrom);
    const to = lagosDayStart(addDays(customTo, 1));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
      setError('Choose a valid custom date range.');
      return;
    }
    if (to - from > 366 * DAY_MS) {
      setError('The selected time range cannot exceed 366 days.');
      return;
    }
    applyFilter({ from, to, preset: 'custom' });
  }

  return (
    <div className="flex min-h-screen bg-slate-100 text-slate-800">
      <Sidebar
        activeItem="dashboard"
        expanded={isSidebarExpanded}
        onExpandedChange={setIsSidebarExpanded}
      />
      <div className="flex min-w-0 flex-1 flex-col overflow-x-hidden">
        <header className="border-b border-slate-200 bg-white px-4 py-4 sm:px-6 xl:px-8">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
            <div className="min-w-0">
              <h1 className="text-xl font-semibold text-slate-900">
                Shared Scheduled Rides
              </h1>
              <p className="mt-1 text-sm text-slate-500">
                Booking demand, grouping outcomes, and completed service.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-1">
                {(['today', '7d', '30d'] as const).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => applyFilter({ preset })}
                    className={`h-8 px-3 text-xs font-medium ${
                      filter.preset === preset
                        ? 'rounded-md bg-white text-slate-900 shadow-sm'
                        : 'text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    {preset === 'today'
                      ? 'Today'
                      : preset === '7d'
                        ? '7 days'
                        : '30 days'}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white p-1">
                <CalendarDays className="ml-1 h-4 w-4 text-slate-400" />
                <input
                  type="date"
                  aria-label="Custom range start"
                  value={customFrom}
                  max={customTo}
                  onChange={(event) => setCustomFrom(event.target.value)}
                  className="h-8 min-w-32 bg-transparent px-1 text-xs text-slate-700 outline-none"
                />
                <span className="text-xs text-slate-400">to</span>
                <input
                  type="date"
                  aria-label="Custom range end"
                  value={customTo}
                  min={customFrom}
                  onChange={(event) => setCustomTo(event.target.value)}
                  className="h-8 min-w-32 bg-transparent px-1 text-xs text-slate-700 outline-none"
                />
                <Button type="button" variant="outline" onClick={applyCustomRange}>
                  Apply
                </Button>
              </div>

              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Refresh shared-scheduled metrics"
                title="Refresh"
                disabled={loading}
                onClick={() => void loadMetrics()}
              >
                <RefreshCw className={loading ? 'animate-spin' : ''} />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={`Sign out${user?.email ? ` ${user.email}` : ''}`}
                title="Sign out"
                onClick={() => void signOut()}
              >
                <LogOut />
              </Button>
            </div>
          </div>
        </header>

        <main className="flex-1 px-4 py-4 pb-8 sm:px-6 xl:px-8">
          <div className="space-y-4">
            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p>
                  {error}
                  {summary && ' The previous verified snapshot remains visible below.'}
                </p>
              </div>
            )}

            {summary && !summary.coverageComplete && effectiveFrom != null && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p>
                  Complete tracking begins {formatTimestamp(effectiveFrom)}.
                  Totals exclude the earlier part of this range.
                </p>
              </div>
            )}

            <SharedScheduledMetricCards summary={summary} loading={loading} />

            <SharedScheduledDemandTables
              demandByRoute={demandByRoute}
              demandByTime={demandByTime}
              routePage={routePage}
              unattributedRequestCount={unattributedRequestCount}
              loading={loading}
              onRoutePageChange={setRouteOffset}
            />

            <p className="text-xs text-slate-500">
              {summary
                ? `Booking-time cohort calculated ${formatTimestamp(summary.calculatedAt)}.`
                : loading
                  ? 'Calculating shared-scheduled metrics...'
                  : 'No verified metrics snapshot is available.'}
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  return (
    <AuthGate>
      <DashboardContent />
    </AuthGate>
  );
}
