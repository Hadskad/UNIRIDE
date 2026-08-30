'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, LogOut, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { AuthGate } from '@/components/auth-gate';
import { DriverAccountRequestsTable } from '@/components/driver-account-requests-table';
import { DriverAreaHeader } from '@/components/driver-area-header';
import { Sidebar } from '@/components/sidebar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  approveDriverAccountCreationRequest,
  listDriverAccountCreationRequests,
} from '@/lib/driver-account-requests-api';
import { useAuth } from '@/lib/auth-context';
import {
  AdminDriverAccountCreationRequest,
  DriverAccountRequestFilter,
} from '@/types/driver-account-requests';

const PAGE_SIZE = 50;
const FILTERS: Array<{ value: DriverAccountRequestFilter; label: string }> = [
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'all', label: 'All statuses' },
];

function valueOrDash(value: string | null) {
  return value?.trim() || '—';
}

function requestErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  if (error.message.trim().length === 0) return fallback;
  return error.message.replace(/^FirebaseError:\s*/i, '');
}

function DriverAccountRequestsDashboard() {
  const { user, signOut } = useAuth();
  const [requests, setRequests] = useState<
    AdminDriverAccountCreationRequest[]
  >([]);
  const [filter, setFilter] =
    useState<DriverAccountRequestFilter>('pending');
  const [pageIndex, setPageIndex] = useState(0);
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(false);
  const [confirmRequest, setConfirmRequest] =
    useState<AdminDriverAccountCreationRequest | null>(null);
  const [approvingRequestId, setApprovingRequestId] = useState<string | null>(
    null
  );
  const requestSequence = useRef(0);
  const currentCursor = cursorStack[pageIndex] ?? null;

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    const syncSidebar = () => setIsSidebarExpanded(mediaQuery.matches);
    syncSidebar();
    mediaQuery.addEventListener('change', syncSidebar);
    return () => mediaQuery.removeEventListener('change', syncSidebar);
  }, []);

  const loadRequests = useCallback(async () => {
    if (!user) return;
    const activeRequest = ++requestSequence.current;
    setLoading(true);
    setError(null);
    try {
      const response = await listDriverAccountCreationRequests(user, {
        status: filter,
        limit: PAGE_SIZE,
        cursor: currentCursor,
      });
      if (activeRequest !== requestSequence.current) return;
      setRequests(response.requests);
      setHasMore(response.pageInfo.hasMore);
      if (response.pageInfo.nextCursor) {
        setCursorStack((current) => {
          const next = current.slice(0, pageIndex + 1);
          next[pageIndex + 1] = response.pageInfo.nextCursor;
          return next;
        });
      }
    } catch (loadError) {
      if (activeRequest !== requestSequence.current) return;
      setRequests([]);
      setHasMore(false);
      setError(
        requestErrorMessage(
          loadError,
          'Unable to load Driver account creation requests.'
        )
      );
    } finally {
      if (activeRequest === requestSequence.current) setLoading(false);
    }
  }, [currentCursor, filter, pageIndex, user]);

  useEffect(() => {
    const task = window.setTimeout(() => void loadRequests(), 0);
    return () => window.clearTimeout(task);
  }, [loadRequests]);

  function applyFilter(value: DriverAccountRequestFilter) {
    requestSequence.current += 1;
    setFilter(value);
    setPageIndex(0);
    setCursorStack([null]);
    setHasMore(false);
    setRequests([]);
    setError(null);
  }

  async function confirmApproval() {
    if (!user || !confirmRequest || approvingRequestId) return;
    const requestId = confirmRequest.requestId;
    setApprovingRequestId(requestId);
    try {
      const response = await approveDriverAccountCreationRequest(
        user,
        requestId
      );
      setRequests((current) =>
        current.map((request) =>
          request.requestId === requestId ? response.request : request
        )
      );
      setConfirmRequest(null);
      if (response.idempotent) {
        toast.info('This Driver account was already approved.');
      } else {
        toast.success('Driver account approved and role claims written.');
      }
      await loadRequests();
    } catch (approvalError) {
      const message = requestErrorMessage(
        approvalError,
        'Unable to approve the Driver account.'
      );
      toast.error(message);
      setError(message);
      setConfirmRequest(null);
      await loadRequests();
    } finally {
      setApprovingRequestId(null);
    }
  }

  const approving =
    confirmRequest != null &&
    approvingRequestId === confirmRequest.requestId;

  return (
    <div className="flex min-h-screen bg-slate-100 text-slate-800">
      <Sidebar
        activeItem="drivers"
        expanded={isSidebarExpanded}
        onExpandedChange={setIsSidebarExpanded}
      />
      <div className="flex min-w-0 flex-1 flex-col overflow-x-hidden">
        <DriverAreaHeader
          activeView="accountRequests"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={filter}
                onValueChange={(value) => {
                  if (value) applyFilter(value as DriverAccountRequestFilter);
                }}
              >
                <SelectTrigger
                  aria-label="Filter account creation requests by status"
                  className="h-9 min-w-40 bg-white"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end" className="min-w-44">
                  {FILTERS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Refresh account creation requests"
                title="Refresh"
                disabled={loading}
                onClick={() => void loadRequests()}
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
          <DriverAccountRequestsTable
            requests={requests}
            loading={loading}
            error={error}
            pageIndex={pageIndex}
            hasMore={hasMore}
            approvingRequestId={approvingRequestId}
            onApprove={setConfirmRequest}
            onPreviousPage={() =>
              setPageIndex((current) => Math.max(0, current - 1))
            }
            onNextPage={() => {
              if (hasMore) setPageIndex((current) => current + 1);
            }}
          />
        </main>
      </div>

      <Dialog
        open={confirmRequest != null}
        onOpenChange={(open) => {
          if (!open && !approving) setConfirmRequest(null);
        }}
      >
        <DialogContent showCloseButton={!approving}>
          <DialogHeader>
            <DialogTitle>Approve this Driver account?</DialogTitle>
            <DialogDescription>
              This creates the Driver profile and permanently grants the rider
              role. Confirm the applicant details before continuing.
            </DialogDescription>
          </DialogHeader>

          {confirmRequest ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <dt className="text-slate-500">Name</dt>
              <dd className="text-right font-medium text-slate-900">
                {valueOrDash(confirmRequest.name)}
              </dd>
              <dt className="text-slate-500">Email</dt>
              <dd className="break-all text-right text-slate-900">
                {valueOrDash(confirmRequest.email)}
              </dd>
              <dt className="text-slate-500">Phone</dt>
              <dd className="text-right text-slate-900">
                {valueOrDash(confirmRequest.phone)}
              </dd>
              <dt className="text-slate-500">Plate number</dt>
              <dd className="text-right font-medium text-slate-900">
                {valueOrDash(confirmRequest.plateNumber)}
              </dd>
            </dl>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={approving}
              onClick={() => setConfirmRequest(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={approving}
              onClick={() => void confirmApproval()}
            >
              {approving ? (
                <Loader2 className="animate-spin" />
              ) : (
                <CheckCircle2 />
              )}
              {approving ? 'Approving…' : 'Confirm approval'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function DriverAccountRequestsPage() {
  return (
    <AuthGate>
      <DriverAccountRequestsDashboard />
    </AuthGate>
  );
}
