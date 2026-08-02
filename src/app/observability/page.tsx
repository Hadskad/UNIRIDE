'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, RefreshCw, XCircle } from 'lucide-react';
import { AuthGate } from '@/components/auth-gate';
import { ObservabilityDashboard } from '@/components/observability/observability-dashboard';
import { ObservabilitySkeleton } from '@/components/observability/observability-skeleton';
import { StatusBadge } from '@/components/observability/status-badge';
import { Sidebar } from '@/components/sidebar';
import { Button } from '@/components/ui/button';
import { getDeepHealth } from '@/lib/admin-api';
import { useAuth } from '@/lib/auth-context';
import { DeepHealthResponse } from '@/types/observability';

function isDeepHealthResponse(value: unknown): value is DeepHealthResponse {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<DeepHealthResponse>;
  return Boolean(
    data.summary &&
      data.keyMetrics &&
      Array.isArray(data.services) &&
      Array.isArray(data.traffic) &&
      Array.isArray(data.apiPerformance) &&
      Array.isArray(data.infrastructure) &&
      Array.isArray(data.recentEvents)
  );
}

function formatCheckedAt(value: string) {
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime())
    ? value
    : new Intl.DateTimeFormat('en-NG', {
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      }).format(timestamp);
}

function ObservabilityContent() {
  const { user } = useAuth();
  const [data, setData] = useState<DeepHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const activeRequest = useRef(0);
  const controller = useRef<AbortController | null>(null);

  const loadHealth = useCallback(async () => {
    if (!user) return;
    const requestId = ++activeRequest.current;
    controller.current?.abort();
    const nextController = new AbortController();
    controller.current = nextController;
    setLoading(true);
    setError(null);

    try {
      const response = await getDeepHealth(user, nextController.signal);
      if (requestId !== activeRequest.current) return;
      if (!isDeepHealthResponse(response)) {
        throw new Error('The health service returned an incomplete observability payload.');
      }
      setData(response);
    } catch (requestError) {
      if (requestId !== activeRequest.current || nextController.signal.aborted) return;
      setError(requestError instanceof Error ? requestError.message : 'Unable to load observability data.');
    } finally {
      if (requestId === activeRequest.current) setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    const syncSidebar = () => setExpanded(mediaQuery.matches);
    syncSidebar();
    mediaQuery.addEventListener('change', syncSidebar);
    return () => mediaQuery.removeEventListener('change', syncSidebar);
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void loadHealth(), 0);
    return () => {
      window.clearTimeout(task);
      activeRequest.current += 1;
      controller.current?.abort();
    };
  }, [loadHealth]);

  return <div className="flex min-h-screen bg-slate-50 text-slate-800">
    <Sidebar activeItem="observability" expanded={expanded} onExpandedChange={setExpanded} />
    <div className="min-w-0 flex-1 overflow-x-hidden">
      <header className="border-b border-slate-200 bg-white px-4 py-4 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0"><div className="flex items-center gap-2"><h1 className="text-xl font-semibold text-slate-900">Observability</h1>{data && <StatusBadge status={data.summary.status} />}</div><p className="mt-1 text-sm text-slate-500">System health, performance, and events across UniRide services.{data ? ` Last updated ${formatCheckedAt(data.checkedAt)}.` : ''}</p></div>
          <Button variant="outline" size="icon" aria-label="Refresh observability data" title="Refresh" onClick={() => void loadHealth()} disabled={loading}><RefreshCw className={loading ? 'animate-spin' : ''} /></Button>
        </div>
      </header>
      <main className="space-y-5 px-4 py-5 pb-10 sm:px-6 lg:px-8">
        {error && <div role="alert" className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"><XCircle className="mt-0.5 size-5 shrink-0" /><div className="min-w-0 flex-1"><p className="font-medium">Observability data could not be loaded.</p><p className="mt-1 text-rose-700">{error}{data ? ' The last verified health snapshot remains visible below.' : ''}</p></div><Button variant="outline" size="sm" onClick={() => void loadHealth()}><RefreshCw /> Retry</Button></div>}
        {!data && loading && <ObservabilitySkeleton />}
        {!data && !loading && !error && <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600"><AlertCircle className="size-5 text-slate-400" />No observability snapshot is available.</div>}
        {data && <ObservabilityDashboard data={data} />}
      </main>
    </div>
  </div>;
}

export default function ObservabilityPage() {
  return <AuthGate><ObservabilityContent /></AuthGate>;
}
