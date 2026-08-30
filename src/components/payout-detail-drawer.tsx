'use client';

import { useEffect, useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeftRight,
  CheckCircle2,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatTimestamp } from '@/lib/deposit-mapping';
import {
  getAdminPayout,
  returnAdminWithdrawalFunds,
} from '@/lib/admin-api';
import { AdminPayout, AdminPayoutAttempt } from '@/types/payouts';

interface PayoutDetailDrawerProps {
  user: User | null;
  withdrawalId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReturned: () => void;
}

const STATUS_STYLES: Record<string, string> = {
  processing: 'border-amber-200 bg-amber-50 text-amber-700',
  review_required: 'border-rose-200 bg-rose-50 text-rose-700',
  successful: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  failed: 'border-red-200 bg-red-50 text-red-700',
  reversed: 'border-slate-200 bg-slate-100 text-slate-600',
};

function titleCaseStatus(value?: string | null) {
  return (value || 'unknown')
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatMoney(amount?: number | null, currency = 'NGN') {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: currency || 'NGN',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number(amount ?? 0));
}

function stringifyDiagnostics(value: unknown) {
  if (value == null) return null;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function DetailRow({
  label,
  value,
}: {
  label: string;
  value?: string | number | null;
}) {
  return (
    <div className="grid grid-cols-[132px_minmax(0,1fr)] gap-3 border-b border-slate-100 py-2 last:border-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="break-words text-xs font-medium text-slate-800">
        {value == null || value === '' ? '-' : value}
      </dd>
    </div>
  );
}

function statusBadge(status?: string | null) {
  const normalized = status || 'unknown';
  return (
    <span
      className={`inline-flex rounded-md border px-2 py-1 text-xs font-medium ${
        STATUS_STYLES[normalized] ?? 'border-slate-200 bg-slate-50 text-slate-600'
      }`}
    >
      {titleCaseStatus(normalized)}
    </span>
  );
}

function AttemptDiagnostics({ attempt }: { attempt: AdminPayoutAttempt }) {
  const diagnostics = stringifyDiagnostics(attempt.rawSafeProviderResponse);
  if (!diagnostics) {
    return (
      <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
        No stored redacted provider/backend diagnostics for this attempt.
      </p>
    );
  }
  return (
    <pre className="max-h-72 overflow-auto rounded-lg border border-slate-200 bg-slate-950 p-3 text-[11px] leading-5 text-slate-100">
      {diagnostics}
    </pre>
  );
}

function AttemptCard({
  attempt,
  active,
}: {
  attempt: AdminPayoutAttempt;
  active: boolean;
}) {
  return (
    <article className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-mono text-xs font-medium text-slate-800">
            {attempt.attemptId}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Attempt {attempt.attemptNumber ?? '-'}
            {active ? ' · active' : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="capitalize">
            {attempt.provider ?? 'provider unknown'}
          </Badge>
          {statusBadge(attempt.status)}
        </div>
      </div>

      <dl className="mt-3">
        <DetailRow label="Provider status" value={attempt.providerStatus} />
        <DetailRow label="Dispatch status" value={attempt.dispatchStatus} />
        <DetailRow label="Transfer ID" value={attempt.providerTransferId} />
        <DetailRow label="Reference" value={attempt.providerReference} />
        <DetailRow label="Failure reason" value={attempt.failureReason} />
        <DetailRow label="Review reason" value={attempt.reviewReason} />
        <DetailRow label="Created by" value={attempt.createdBy} />
        <DetailRow label="Admin" value={attempt.createdByAdminId} />
        <DetailRow label="Sent" value={formatTimestamp(attempt.sentAt)} />
        <DetailRow label="Verified" value={formatTimestamp(attempt.verifiedAt)} />
        <DetailRow label="Terminal" value={formatTimestamp(attempt.terminalAt)} />
      </dl>

      <div className="mt-3">
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Redacted diagnostics
        </p>
        <AttemptDiagnostics attempt={attempt} />
      </div>
    </article>
  );
}

export function PayoutDetailDrawer({
  user,
  withdrawalId,
  open,
  onOpenChange,
  onReturned,
}: PayoutDetailDrawerProps) {
  const [detail, setDetail] = useState<AdminPayout | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [returning, setReturning] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const task = window.setTimeout(() => {
      if (!open || !user || !withdrawalId) {
        setDetail(null);
        setLoadError(null);
        setActionError(null);
        return;
      }

      setLoading(true);
      setLoadError(null);
      setActionError(null);

      getAdminPayout(user, withdrawalId)
        .then((response) => {
          if (!cancelled) setDetail(response.withdrawal);
        })
        .catch((error) => {
          if (!cancelled) {
            setDetail(null);
            setLoadError(
              error instanceof Error ? error.message : 'Unable to load payout detail.'
            );
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(task);
    };
  }, [open, user, withdrawalId]);

  const attempts = useMemo(() => {
    if (!detail) return [];
    if (Array.isArray(detail.attempts) && detail.attempts.length > 0) {
      return detail.attempts;
    }
    return detail.activeAttempt ? [detail.activeAttempt] : [];
  }, [detail]);

  const activeAttemptId = detail?.activeAttempt?.attemptId ?? null;
  const showReturnButton = detail?.status === 'review_required';

  async function refreshDetail() {
    if (!user || !withdrawalId) return;
    const response = await getAdminPayout(user, withdrawalId);
    setDetail(response.withdrawal);
  }

  async function handleReturnFunds() {
    if (!user || !withdrawalId) return;
    setReturning(true);
    setActionError(null);
    try {
      const response = await returnAdminWithdrawalFunds(user, withdrawalId);
      toast.success(
        response.alreadyReversed
          ? 'Withdrawal funds were already returned.'
          : 'Withdrawal funds returned to the wallet.'
      );
      await refreshDetail();
      onReturned();
      setConfirmOpen(false);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Unable to return withdrawal funds.';
      setActionError(message);
      toast.error(message);
      try {
        await refreshDetail();
      } catch {
        // Keep the actionable backend error visible if the follow-up refresh fails.
      }
    } finally {
      setReturning(false);
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="left-auto right-0 top-0 h-screen max-h-screen w-full max-w-[min(100vw,560px)] translate-x-0 translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 rounded-none border-l border-slate-200 bg-white p-0 shadow-2xl sm:max-w-[560px]"
        >
          <DialogHeader className="border-b border-slate-200 p-5 pr-12">
            <div className="flex flex-wrap items-center gap-2">
              <ArrowLeftRight className="h-4 w-4 text-slate-400" />
              <DialogTitle>Payout details</DialogTitle>
              {detail ? statusBadge(detail.status) : null}
            </div>
            <DialogDescription className="font-mono text-xs">
              {withdrawalId ?? 'No payout selected'}
            </DialogDescription>
          </DialogHeader>

          <div className="min-h-0 overflow-y-auto p-5">
            {loading && (
              <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading payout details
              </div>
            )}

            {loadError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                {loadError}
              </div>
            )}

            {!loading && !loadError && detail && (
              <div className="space-y-5">
                {actionError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <div>
                      <p className="font-medium">Return funds blocked</p>
                      <p className="mt-1">{actionError}</p>
                    </div>
                  </div>
                )}

                <section className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                        Amount
                      </p>
                      <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-950">
                        {formatMoney(detail.amount, detail.currency)}
                      </p>
                    </div>
                    <div className="text-right text-xs text-slate-500">
                      <p>Requested</p>
                      <p className="mt-1 font-medium text-slate-700">
                        {formatTimestamp(detail.createdAt)}
                      </p>
                    </div>
                  </div>
                  <dl className="mt-4">
                    <DetailRow label="Driver ID" value={detail.driverId} />
                    <DetailRow label="Withdrawal ID" value={detail.withdrawalId} />
                    <DetailRow label="Destination" value={detail.bankName} />
                    <DetailRow label="Account" value={detail.accountName} />
                    <DetailRow
                      label="Account last 4"
                      value={
                        detail.accountNumberLast4
                          ? `****${detail.accountNumberLast4}`
                          : null
                      }
                    />
                    <DetailRow
                      label="Net amount"
                      value={formatMoney(detail.netAmount, detail.currency)}
                    />
                    <DetailRow
                      label="Fee"
                      value={formatMoney(detail.feeAmount, detail.currency)}
                    />
                  </dl>
                </section>

                <section>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Failure summary
                  </h3>
                  <dl className="mt-2 rounded-xl border border-slate-200 bg-white px-3">
                    <DetailRow label="Review reason" value={detail.reviewReason} />
                    <DetailRow label="Failure reason" value={detail.failureReason} />
                    <DetailRow
                      label="Active review"
                      value={detail.activeAttempt?.reviewReason}
                    />
                    <DetailRow
                      label="Active failure"
                      value={detail.activeAttempt?.failureReason}
                    />
                    <DetailRow
                      label="Return eligibility"
                      value={detail.returnFundsEligibility?.reason}
                    />
                  </dl>
                </section>

                <section>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Attempts
                  </h3>
                  <div className="mt-2 space-y-3">
                    {attempts.length === 0 ? (
                      <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-500">
                        No payout attempts were returned for this withdrawal.
                      </p>
                    ) : (
                      attempts.map((attempt) => (
                        <AttemptCard
                          key={attempt.attemptId}
                          attempt={attempt}
                          active={attempt.attemptId === activeAttemptId}
                        />
                      ))
                    )}
                  </div>
                </section>
              </div>
            )}
          </div>

          <div className="border-t border-slate-200 bg-white p-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Close
              </Button>
              {showReturnButton && (
                <Button
                  type="button"
                  className="bg-emerald-600 hover:bg-emerald-700"
                  disabled={returning}
                  onClick={() => setConfirmOpen(true)}
                >
                  {returning ? (
                    <Loader2 className="animate-spin" />
                  ) : (
                    <RotateCcw />
                  )}
                  Return Funds
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Return withdrawal funds?</DialogTitle>
            <DialogDescription>
              This asks the backend to verify the payout state and return the
              pending withdrawal amount to the driver wallet only if it is safe.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={returning}
              onClick={() => setConfirmOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="bg-emerald-600 hover:bg-emerald-700"
              disabled={returning}
              onClick={() => void handleReturnFunds()}
            >
              {returning ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}
              Confirm return
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
