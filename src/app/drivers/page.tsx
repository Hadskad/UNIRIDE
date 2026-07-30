'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarDays, LogOut, RefreshCw } from 'lucide-react';
import { AuthGate } from '@/components/auth-gate';
import { DriverAreaHeader } from '@/components/driver-area-header';
import { DriverEfficiencyCards } from '@/components/driver-efficiency-cards';
import { DriverEfficiencyTable } from '@/components/driver-efficiency-table';
import { Sidebar } from '@/components/sidebar';
import { Button } from '@/components/ui/button';
import { listAdminDriverEfficiency } from '@/lib/admin-api';
import { useAuth } from '@/lib/auth-context';
import {
  AdminDriverEfficiencyRow,
  AdminDriverEfficiencySummary,
} from '@/types/drivers';

const PAGE_SIZE = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

type RangePreset = 'today' | '7d' | '30d' | 'custom';

interface DateRange {
  from: number;
  to: number;
  preset: RangePreset;
}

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

function presetRange(preset: Exclude<RangePreset, 'custom'>): DateRange {
  const now = Date.now();
  const today = lagosDateString(now);
  const days = preset === 'today' ? 1 : preset === '7d' ? 7 : 30;
  return {
    from: lagosDayStart(addDays(today, -(days - 1))),
    to: now,
    preset,
  };
}

function formatCoverageDate(timestamp: number) {
  return new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(timestamp));
}

function DriversDashboard() {
  const { user, signOut } = useAuth();
  const [range, setRange] = useState<DateRange>(() => presetRange('30d'));
  const [customFrom, setCustomFrom] = useState(() =>
    lagosDateString(Date.now() - 29 * DAY_MS)
  );
  const [customTo, setCustomTo] = useState(() => lagosDateString(Date.now()));
  const [drivers, setDrivers] = useState<AdminDriverEfficiencyRow[]>([]);
  const [summary, setSummary] =
    useState<AdminDriverEfficiencySummary | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(false);
  const requestId = useRef(0);
  const currentCursor = cursorStack[pageIndex] ?? null;

  const resetPagination = useCallback(() => {
    setPageIndex(0);
    setCursorStack([null]);
    setHasMore(false);
  }, []);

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
      const from = Number(query.get('from'));
      const to = Number(query.get('to'));
      const preset = query.get('range');
      if (
        Number.isFinite(from) &&
        Number.isFinite(to) &&
        to > from &&
        to - from <= 366 * DAY_MS
      ) {
        setRange({
          from,
          to,
          preset:
            preset === 'today' || preset === '7d' || preset === '30d'
              ? preset
              : 'custom',
        });
        setCustomFrom(lagosDateString(from));
        setCustomTo(lagosDateString(Math.max(from, to - 1)));
      }
      setInitialized(true);
    }, 0);
    return () => window.clearTimeout(task);
  }, []);

  const loadDrivers = useCallback(async () => {
    if (!user || !initialized) return;
    const activeRequest = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const response = await listAdminDriverEfficiency(user, {
        from: range.from,
        to: range.to,
        limit: PAGE_SIZE,
        cursor: currentCursor,
      });
      if (activeRequest !== requestId.current) return;
      setDrivers(response.drivers);
      setSummary(response.summary);
      setHasMore(response.pageInfo.hasMore);
      if (response.pageInfo.nextCursor) {
        setCursorStack((current) => {
          const next = current.slice(0, pageIndex + 1);
          next[pageIndex + 1] = response.pageInfo.nextCursor;
          return next;
        });
      }
    } catch (loadError) {
      if (activeRequest !== requestId.current) return;
      setDrivers([]);
      setSummary(null);
      setHasMore(false);
      setError(
        loadError instanceof Error
          ? loadError.message
          : 'Unable to load driver efficiency.'
      );
    } finally {
      if (activeRequest === requestId.current) setLoading(false);
    }
  }, [currentCursor, initialized, pageIndex, range, user]);

  useEffect(() => {
    const task = window.setTimeout(() => void loadDrivers(), 0);
    return () => window.clearTimeout(task);
  }, [loadDrivers]);

  function applyRange(nextRange: DateRange) {
    requestId.current += 1;
    setDrivers([]);
    setSummary(null);
    setError(null);
    setRange(nextRange);
    resetPagination();
    const url = new URL(window.location.href);
    url.searchParams.set('from', String(nextRange.from));
    url.searchParams.set('to', String(nextRange.to));
    url.searchParams.set('range', nextRange.preset);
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
    applyRange({ from, to, preset: 'custom' });
  }

  const coverageIncomplete =
    summary?.trackingCompleteFrom != null &&
    range.from < summary.trackingCompleteFrom;

  return (
    <div className="flex min-h-screen bg-slate-100 text-slate-800">
      <Sidebar
        activeItem="drivers"
        expanded={isSidebarExpanded}
        onExpandedChange={setIsSidebarExpanded}
      />
      <div className="flex min-w-0 flex-1 flex-col overflow-x-hidden">
        <DriverAreaHeader
          activeView="drivers"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-1">
                {(['today', '7d', '30d'] as const).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => applyRange(presetRange(preset))}
                    className={`h-8 px-3 text-xs font-medium ${
                      range.preset === preset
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
                <Button
                  type="button"
                  variant="outline"
                  onClick={applyCustomRange}
                >
                  Apply
                </Button>
              </div>

              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Refresh driver metrics"
                title="Refresh"
                disabled={loading}
                onClick={() => void loadDrivers()}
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
          }
        />

        <main className="flex-1 space-y-4 py-4">
          <DriverEfficiencyCards summary={summary} loading={loading} />

          {coverageIncomplete && summary?.trackingCompleteFrom != null && (
            <div className="mx-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800 sm:mx-6 xl:mx-8">
              Driver cancellation tracking is complete from{' '}
              {formatCoverageDate(summary.trackingCompleteFrom)}. Earlier
              cancellations appear only where historical evidence remains.
            </div>
          )}

          <div className="px-4 pb-8 sm:px-6 xl:px-8">
            <DriverEfficiencyTable
              drivers={drivers}
              loading={loading}
              error={error}
              pageIndex={pageIndex}
              hasMore={hasMore}
              onPreviousPage={() =>
                setPageIndex((current) => Math.max(0, current - 1))
              }
              onNextPage={() => {
                if (hasMore) setPageIndex((current) => current + 1);
              }}
            />
          </div>
        </main>
      </div>
    </div>
  );
}

export default function DriversPage() {
  return (
    <AuthGate>
      <DriversDashboard />
    </AuthGate>
  );
}
