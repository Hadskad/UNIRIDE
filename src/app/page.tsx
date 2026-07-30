'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AuthGate } from '@/components/auth-gate';
import { AttemptDetails } from '@/components/attempt-details';
import { AttemptsLedger } from '@/components/attempts-ledger';
import { Header } from '@/components/header';
import {
  DEPOSIT_METRIC_CARDS,
  MetricCards,
  PAYMENT_METRIC_CARDS,
} from '@/components/metric-cards';
import { Sidebar } from '@/components/sidebar';
import { TransactionAttempt } from '@/data/mock-data';
import {
  getAdminDeposit,
  getAdminPayment,
  listAdminDeposits,
  listAdminPayments,
  reconcileAdminPayment,
  reverifyAdminDeposit,
} from '@/lib/admin-api';
import { useAuth } from '@/lib/auth-context';
import { mapDepositToAttempt } from '@/lib/deposit-mapping';
import { mapPaymentToAttempt } from '@/lib/payment-mapping';
import {
  AdminOperationSummary,
  AdminOperationPageInfo,
  OperationKey,
  OperationLabels,
} from '@/types/operations';

const OPERATION_LABELS: Record<OperationKey, OperationLabels> = {
  deposits: {
    title: 'Deposit Operations',
    description: 'Trace Flutterwave confirmation and wallet credit outcomes',
    searchPlaceholder: 'Exact tx ID, user ID, or tx_ref',
    refreshTitle: 'Refresh deposits',
    attemptsTitle: 'Deposit attempts',
    idHeader: 'Deposit ID',
    partyHeader: 'User',
    providerHeader: 'Provider',
    checkHeader: 'Deposit check',
    referenceHeader: 'tx_ref',
    emptyMessage: 'No deposits match the current filters.',
    detailTitle: 'Deposit detail',
    detailEmptyMessage: 'Select a deposit to inspect its lifecycle.',
    referenceLabel: 'tx_ref',
    actionLabel: 'Reverify',
  },
  payments: {
    title: 'Payment Operations',
    description: 'Trace student debits, driver credits, and audit records',
    searchPlaceholder: 'Exact attempt, student, driver, request, or tx ID',
    refreshTitle: 'Refresh payments',
    attemptsTitle: 'Payment attempts',
    idHeader: 'Attempt ID',
    partyHeader: 'Student',
    providerHeader: 'Attempt',
    checkHeader: 'Payment check',
    referenceHeader: 'Request ID',
    emptyMessage: 'No payments match the current filters.',
    detailTitle: 'Payment detail',
    detailEmptyMessage: 'Select a payment to inspect its lifecycle.',
    referenceLabel: 'request ID',
    actionLabel: 'Reconcile',
  },
};
const PAGE_SIZE = 50;
const INITIAL_PAGE_INFO: AdminOperationPageInfo = {
  limit: PAGE_SIZE,
  hasMore: false,
  nextCursor: null,
};

function operationFromUrl(): OperationKey {
  if (typeof window === 'undefined') return 'deposits';
  return new URLSearchParams(window.location.search).get('operation') ===
    'payments'
    ? 'payments'
    : 'deposits';
}

function Dashboard() {
  const { user, signOut } = useAuth();
  const [operation, setOperation] = useState<OperationKey>(operationFromUrl);
  const [attempts, setAttempts] = useState<TransactionAttempt[]>([]);
  const [summary, setSummary] = useState<AdminOperationSummary | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedBucket, setSelectedBucket] = useState<string | 'all'>('all');
  const [pageIndex, setPageIndex] = useState(0);
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null]);
  const [pageInfo, setPageInfo] =
    useState<AdminOperationPageInfo>(INITIAL_PAGE_INFO);
  const [selectedAttemptId, setSelectedAttemptId] = useState('');
  const [selectedDetail, setSelectedDetail] =
    useState<TransactionAttempt | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(false);
  const listRequestId = useRef(0);
  const labels = OPERATION_LABELS[operation];
  const metricCards =
    operation === 'deposits' ? DEPOSIT_METRIC_CARDS : PAYMENT_METRIC_CARDS;
  const currentCursor = cursorStack[pageIndex] ?? null;

  const resetPagination = useCallback(() => {
    setPageIndex(0);
    setCursorStack([null]);
    setPageInfo(INITIAL_PAGE_INFO);
    setSelectedAttemptId('');
    setSelectedDetail(null);
  }, []);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    const syncSidebar = () => setIsSidebarExpanded(mediaQuery.matches);
    syncSidebar();
    mediaQuery.addEventListener('change', syncSidebar);
    return () => mediaQuery.removeEventListener('change', syncSidebar);
  }, []);

  useEffect(() => {
    const syncOperation = () => {
      setOperation(operationFromUrl());
      setSearchQuery('');
      setDebouncedSearch('');
      setSelectedBucket('all');
      resetPagination();
    };
    window.addEventListener('popstate', syncOperation);
    return () => window.removeEventListener('popstate', syncOperation);
  }, [resetPagination]);

  useEffect(() => {
    const task = window.setTimeout(() => {
      const nextSearch = searchQuery.trim();
      if (nextSearch !== debouncedSearch) {
        setDebouncedSearch(nextSearch);
        resetPagination();
      }
    }, 350);
    return () => window.clearTimeout(task);
  }, [debouncedSearch, resetPagination, searchQuery]);

  const loadAttempts = useCallback(async () => {
    if (!user) return;
    const requestId = ++listRequestId.current;
    setLoading(true);
    setError(null);
    try {
      if (operation === 'deposits') {
        const response = await listAdminDeposits(user, {
          limit: PAGE_SIZE,
          cursor: currentCursor,
          bucket: selectedBucket === 'all' ? null : selectedBucket,
          search: debouncedSearch || null,
        });
        if (requestId !== listRequestId.current) return;
        const mapped = response.deposits.map(mapDepositToAttempt);
        setAttempts(mapped);
        setSummary(response.summary);
        setPageInfo(response.pageInfo ?? INITIAL_PAGE_INFO);
        setSelectedAttemptId((current) =>
          current && mapped.some((attempt) => attempt.id === current)
            ? current
            : mapped[0]?.id ?? ''
        );
      } else {
        const response = await listAdminPayments(user, {
          limit: PAGE_SIZE,
          cursor: currentCursor,
          bucket: selectedBucket === 'all' ? null : selectedBucket,
          search: debouncedSearch || null,
        });
        if (requestId !== listRequestId.current) return;
        const mapped = response.payments.map(mapPaymentToAttempt);
        setAttempts(mapped);
        setSummary(response.summary);
        setPageInfo(response.pageInfo ?? INITIAL_PAGE_INFO);
        setSelectedAttemptId((current) =>
          current && mapped.some((attempt) => attempt.id === current)
            ? current
            : mapped[0]?.id ?? ''
        );
      }
    } catch (loadError) {
      if (requestId !== listRequestId.current) return;
      setError(
        loadError instanceof Error
          ? loadError.message
          : `Unable to load ${operation}.`
      );
    } finally {
      if (requestId === listRequestId.current) setLoading(false);
    }
  }, [
    currentCursor,
    debouncedSearch,
    operation,
    selectedBucket,
    user,
  ]);

  useEffect(() => {
    const task = window.setTimeout(() => void loadAttempts(), 0);
    return () => window.clearTimeout(task);
  }, [loadAttempts]);

  useEffect(() => {
    if (!user || !selectedAttemptId) return;
    let cancelled = false;
    const task = window.setTimeout(() => {
      setDetailLoading(true);
      const request =
        operation === 'deposits'
          ? getAdminDeposit(user, selectedAttemptId).then((response) =>
              mapDepositToAttempt(response.deposit)
            )
          : getAdminPayment(user, selectedAttemptId).then((response) =>
              mapPaymentToAttempt(response.payment)
            );
      void request
        .then((detail) => {
          if (!cancelled) setSelectedDetail(detail);
        })
        .catch((detailError) => {
          if (!cancelled) {
            toast.error(
              detailError instanceof Error
                ? detailError.message
                : `Unable to load ${operation.slice(0, -1)} detail.`
            );
          }
        })
        .finally(() => {
          if (!cancelled) setDetailLoading(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(task);
    };
  }, [operation, selectedAttemptId, user]);

  const selectedAttempt =
    selectedDetail?.id === selectedAttemptId
      ? selectedDetail
      : attempts.find((attempt) => attempt.id === selectedAttemptId);

  function handleOperationChange(nextOperation: OperationKey) {
    if (nextOperation === operation) return;
    const url = new URL(window.location.href);
    url.searchParams.set('operation', nextOperation);
    window.history.pushState({}, '', url);
    setSearchQuery('');
    setDebouncedSearch('');
    setSelectedBucket('all');
    resetPagination();
    setAttempts([]);
    setSummary(null);
    setError(null);
    setOperation(nextOperation);
  }

  function handleBucketSelect(bucket: string | 'all') {
    setSelectedBucket(bucket);
    resetPagination();
  }

  function handleNextPage() {
    if (!pageInfo.nextCursor) return;
    setCursorStack((current) => [
      ...current.slice(0, pageIndex + 1),
      pageInfo.nextCursor,
    ]);
    setPageIndex((current) => current + 1);
    setSelectedAttemptId('');
    setSelectedDetail(null);
  }

  function handlePreviousPage() {
    if (pageIndex === 0) return;
    setPageIndex((current) => Math.max(0, current - 1));
    setSelectedAttemptId('');
    setSelectedDetail(null);
  }

  async function handleAction() {
    if (!user || !selectedAttemptId) return;
    setActionBusy(true);
    try {
      if (operation === 'deposits') {
        const response = await reverifyAdminDeposit(user, selectedAttemptId);
        setSelectedDetail(mapDepositToAttempt(response.deposit));
        toast.success(response.verification?.message || 'Deposit reverified.');
      } else {
        const response = await reconcileAdminPayment(user, selectedAttemptId);
        setSelectedDetail(mapPaymentToAttempt(response.payment));
        toast.success(
          response.reconciliation?.message || 'Payment reconciliation completed.'
        );
      }
      await loadAttempts();
    } catch (actionError) {
      toast.error(
        actionError instanceof Error
          ? actionError.message
          : `Unable to ${labels.actionLabel.toLowerCase()} ${operation.slice(0, -1)}.`
      );
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen bg-slate-100 text-slate-800">
      <Sidebar
        expanded={isSidebarExpanded}
        onExpandedChange={setIsSidebarExpanded}
      />
      <div className="flex-1 flex flex-col min-w-0 overflow-x-hidden">
        <Header
          operation={operation}
          labels={labels}
          onOperationChange={handleOperationChange}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          loading={loading}
          adminEmail={user?.email}
          onRefresh={() => void loadAttempts()}
          onSignOut={() => void signOut()}
        />

        <main className="flex-1 py-4 space-y-4">
          <MetricCards
            summary={summary}
            selectedBucket={selectedBucket}
            onSelectBucket={handleBucketSelect}
            cards={metricCards}
          />

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 px-4 sm:px-6 xl:px-8 pb-8">
            <div
              className={
                selectedAttempt
                  ? 'lg:col-span-8 min-w-0'
                  : 'lg:col-span-12 min-w-0'
              }
            >
              <AttemptsLedger
                labels={labels}
                attempts={attempts}
                selectedAttemptId={selectedAttemptId}
                setSelectedAttemptId={setSelectedAttemptId}
                loading={loading}
                error={error}
                pageIndex={pageIndex}
                hasMore={pageInfo.hasMore}
                onPreviousPage={handlePreviousPage}
                onNextPage={handleNextPage}
              />
            </div>

            {selectedAttempt && (
              <div className="lg:col-span-4 min-w-0">
                <div className="lg:sticky lg:top-4 lg:h-[calc(100vh-2rem)]">
                  <AttemptDetails
                    operation={operation}
                    labels={labels}
                    attempt={selectedAttempt}
                    loading={detailLoading}
                    actionBusy={actionBusy}
                    onClose={() => {
                      setSelectedAttemptId('');
                      setSelectedDetail(null);
                    }}
                    onAction={() => void handleAction()}
                  />
                </div>
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  return (
    <AuthGate>
      <Dashboard />
    </AuthGate>
  );
}
