'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { LogOut, RefreshCw } from 'lucide-react';
import { AuthGate } from '@/components/auth-gate';
import { DriverAreaHeader } from '@/components/driver-area-header';
import { PayoutsTable } from '@/components/payouts-table';
import { PayoutDetailDrawer } from '@/components/payout-detail-drawer';
import { ManualPayoutDialog } from '@/components/manual-payout-dialog';
import { Sidebar } from '@/components/sidebar';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { listAdminPayouts } from '@/lib/admin-api';
import { useAuth } from '@/lib/auth-context';
import { AdminPayout } from '@/types/payouts';

const PAYOUT_FILTERS = [
  { value: 'all', label: 'All statuses' },
  { value: 'processing', label: 'Processing' },
  { value: 'review_required', label: 'Review required' },
  { value: 'successful', label: 'Successful' },
  { value: 'failed', label: 'Failed' },
  { value: 'reversed', label: 'Reversed' },
] as const;

function PayoutsDashboard() {
  const { user, signOut } = useAuth();
  const [payouts, setPayouts] = useState<AdminPayout[]>([]);
  const [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(false);
  const [selectedWithdrawalId, setSelectedWithdrawalId] = useState<string | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    const syncSidebar = () => setIsSidebarExpanded(mediaQuery.matches);
    syncSidebar();
    mediaQuery.addEventListener('change', syncSidebar);
    return () => mediaQuery.removeEventListener('change', syncSidebar);
  }, []);

  const loadPayouts = useCallback(async () => {
    if (!user) return;
    const activeRequest = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const response = await listAdminPayouts(user, {
        limit: 100,
        status: status === 'all' ? null : status,
      });
      if (activeRequest !== requestId.current) return;
      setPayouts(response.withdrawals);
    } catch (loadError) {
      if (activeRequest !== requestId.current) return;
      setPayouts([]);
      setError(
        loadError instanceof Error
          ? loadError.message
          : 'Unable to load payouts.'
      );
    } finally {
      if (activeRequest === requestId.current) setLoading(false);
    }
  }, [status, user]);

  useEffect(() => {
    const task = window.setTimeout(() => void loadPayouts(), 0);
    return () => window.clearTimeout(task);
  }, [loadPayouts]);

  return (
    <div className="flex min-h-screen bg-slate-100 text-slate-800">
      <Sidebar
        activeItem="drivers"
        expanded={isSidebarExpanded}
        onExpandedChange={setIsSidebarExpanded}
      />
      <div className="flex min-w-0 flex-1 flex-col overflow-x-hidden">
        <DriverAreaHeader
          activeView="payouts"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {user && (
                <ManualPayoutDialog user={user} onCompleted={() => void loadPayouts()} />
              )}
              <Select
                value={status}
                onValueChange={(value) => {
                  if (value) setStatus(value);
                }}
              >
                <SelectTrigger
                  aria-label="Filter payouts by status"
                  className="h-9 min-w-44 bg-white"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end" className="min-w-48">
                  {PAYOUT_FILTERS.map((filter) => (
                    <SelectItem key={filter.value} value={filter.value}>
                      {filter.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Refresh payouts"
                title="Refresh"
                disabled={loading}
                onClick={() => void loadPayouts()}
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

        <main className="flex-1 px-4 py-4 pb-8 sm:px-6 xl:px-8">
          <PayoutsTable
            payouts={payouts}
            loading={loading}
            error={error}
            filtered={status !== 'all'}
            onSelectPayout={(payout) => setSelectedWithdrawalId(payout.withdrawalId)}
          />
          <PayoutDetailDrawer
            user={user}
            withdrawalId={selectedWithdrawalId}
            open={selectedWithdrawalId != null}
            onOpenChange={(open) => {
              if (!open) setSelectedWithdrawalId(null);
            }}
            onReturned={() => void loadPayouts()}
          />
        </main>
      </div>
    </div>
  );
}

export default function PayoutsPage() {
  return (
    <AuthGate>
      <PayoutsDashboard />
    </AuthGate>
  );
}
