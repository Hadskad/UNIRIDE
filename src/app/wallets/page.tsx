'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, LogOut, RefreshCw } from 'lucide-react';
import { AuthGate } from '@/components/auth-gate';
import { Sidebar } from '@/components/sidebar';
import { Button } from '@/components/ui/button';
import { WalletSummaryCards } from '@/components/wallet-summary-cards';
import { getAdminWalletFinancialSummary } from '@/lib/admin-api';
import { useAuth } from '@/lib/auth-context';
import { AdminWalletFinancialSummary } from '@/types/wallets';

function formatSnapshotTime(timestamp: number) {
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

function validSummary(summary: AdminWalletFinancialSummary) {
  const integerFields = [
    summary.userWalletBalance,
    summary.driverWalletBalance,
    summary.totalLiability,
    summary.userWalletCount,
    summary.driverWalletCount,
    summary.excludedWalletCount,
    summary.calculatedAt,
  ];
  return (
    summary.currency === 'NGN' &&
    integerFields.every((value) => Number.isSafeInteger(value) && value >= 0) &&
    summary.totalLiability ===
      summary.userWalletBalance + summary.driverWalletBalance &&
    summary.complete === (summary.excludedWalletCount === 0)
  );
}

function WalletsDashboard() {
  const { user, signOut } = useAuth();
  const [summary, setSummary] =
    useState<AdminWalletFinancialSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    const syncSidebar = () => setIsSidebarExpanded(mediaQuery.matches);
    syncSidebar();
    mediaQuery.addEventListener('change', syncSidebar);
    return () => mediaQuery.removeEventListener('change', syncSidebar);
  }, []);

  const loadSummary = useCallback(async () => {
    if (!user) return;
    const activeRequest = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const response = await getAdminWalletFinancialSummary(user);
      if (activeRequest !== requestId.current) return;
      if (!validSummary(response.summary)) {
        throw new Error('The wallet summary response failed integrity validation.');
      }
      setSummary(response.summary);
    } catch (loadError) {
      if (activeRequest !== requestId.current) return;
      setError(
        loadError instanceof Error
          ? loadError.message
          : 'Unable to load wallet summary.'
      );
    } finally {
      if (activeRequest === requestId.current) setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    const task = window.setTimeout(() => void loadSummary(), 0);
    return () => window.clearTimeout(task);
  }, [loadSummary]);

  return (
    <div className="flex min-h-screen bg-slate-100 text-slate-800">
      <Sidebar
        activeItem="wallets"
        expanded={isSidebarExpanded}
        onExpandedChange={setIsSidebarExpanded}
      />
      <div className="flex min-w-0 flex-1 flex-col overflow-x-hidden">
        <header className="border-b border-slate-200 bg-white px-4 py-4 sm:px-6 xl:px-8">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h1 className="text-xl font-semibold text-slate-900">Wallets</h1>
              <p className="mt-1 text-sm text-slate-500">
                Point-in-time available wallet balances and total liability.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Refresh wallet summary"
                title="Refresh"
                disabled={loading}
                onClick={() => void loadSummary()}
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

            {summary && !summary.complete && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p>
                  Partial totals: {summary.excludedWalletCount.toLocaleString()}{' '}
                  wallet records were excluded because their financial data is invalid or unsupported.
                </p>
              </div>
            )}

            <WalletSummaryCards summary={summary} loading={loading} />

            <p className="text-xs text-slate-500">
              {summary
                ? `Snapshot calculated ${formatSnapshotTime(summary.calculatedAt)}.`
                : loading
                  ? 'Calculating wallet snapshot...'
                  : 'No verified wallet snapshot is available.'}
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}

export default function WalletsPage() {
  return (
    <AuthGate>
      <WalletsDashboard />
    </AuthGate>
  );
}