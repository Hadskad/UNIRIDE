'use client';

import {
  CheckCircle2,
  Circle,
  Clipboard,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TransactionAttempt } from '@/data/mock-data';
import { OperationKey, OperationLabels } from '@/types/operations';

interface AttemptDetailsProps {
  operation: OperationKey;
  labels: OperationLabels;
  attempt: TransactionAttempt | undefined;
  loading?: boolean;
  actionBusy?: boolean;
  onClose?: () => void;
  onAction?: () => void;
}

function DetailRow({ label, value }: { label: string; value?: string | number }) {
  return (
    <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-3 py-2 border-b border-slate-100 last:border-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-xs text-slate-800 font-medium break-words">{value ?? '-'}</dd>
    </div>
  );
}

export function AttemptDetails({
  operation,
  labels,
  attempt,
  loading,
  actionBusy,
  onClose,
  onAction,
}: AttemptDetailsProps) {
  if (!attempt) {
    return (
      <Card className="p-8 rounded-lg border-slate-200 shadow-none h-full flex items-center justify-center text-sm text-slate-500">
        {labels.detailEmptyMessage}
      </Card>
    );
  }

  const canRunAction = attempt.resolutionBucket !== 'healthy';
  const reference = attempt.reference;

  async function copyReference() {
    await navigator.clipboard.writeText(reference);
    toast.success(`${labels.referenceLabel} copied.`);
  }

  return (
    <Card className="rounded-lg border-slate-200 shadow-none h-full overflow-hidden flex flex-col">
      <div className="p-4 border-b border-slate-200 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900">
            {labels.detailTitle}
          </h2>
          <p className="text-xs font-mono text-slate-500 truncate mt-1">
            {attempt.id}
          </p>
        </div>
        {onClose && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label={`Close ${labels.detailTitle.toLowerCase()}`}
          >
            <X />
          </Button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {loading && (
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading ledger and wallet detail
          </div>
        )}

        <section>
          <div className="flex items-center gap-2 flex-wrap">
            <Badge variant="outline">{attempt.finalState}</Badge>
            <Badge variant="outline" className="capitalize">
              {operation === 'deposits' ? 'Flutterwave' : 'Attempt'}:{' '}
              {attempt.providerStatus ?? 'not checked'}
            </Badge>
          </div>
          <p className="text-sm text-slate-700 mt-3">
            {attempt.recommendedAction}
          </p>
        </section>

        <section>
          <h3 className="text-xs font-semibold uppercase text-slate-500 mb-1">
            Trace
          </h3>
          <dl>
            <DetailRow label="User" value={attempt.userName} />
            <DetailRow label="User ID" value={attempt.userId} />
            {operation === 'payments' && (
              <>
                <DetailRow label="Driver" value={attempt.driverName} />
                <DetailRow label="Driver ID" value={attempt.driverId} />
              </>
            )}
            <DetailRow
              label="Amount"
              value={`NGN ${attempt.amount.toLocaleString('en-NG')}`}
            />
            {operation === 'payments' ? (
              <>
                <DetailRow
                  label="Driver amount"
                  value={`NGN ${(attempt.driverAmount ?? 0).toLocaleString('en-NG')}`}
                />
                <DetailRow
                  label="Commission"
                  value={`NGN ${(attempt.commissionAmount ?? 0).toLocaleString('en-NG')}`}
                />
                <DetailRow label="Client request" value={attempt.clientRequestId} />
                <DetailRow label="Transaction" value={attempt.transactionId} />
                <DetailRow label="Student ledger" value={attempt.studentLedgerId} />
                <DetailRow label="Driver ledger" value={attempt.driverLedgerId} />
                <DetailRow label="Idempotency" value={attempt.idempotencyId} />
                <DetailRow label="Failure code" value={attempt.failureCode} />
              </>
            ) : (
              <>
                <DetailRow label="tx_ref" value={attempt.reference} />
                <DetailRow label="Provider ID" value={attempt.flutterwaveTxId} />
                <DetailRow label="Ledger" value={attempt.ledgerId} />
              </>
            )}
            <DetailRow
              label="Wallet balance"
              value={
                attempt.walletBalance == null
                  ? '-'
                  : `NGN ${attempt.walletBalance.toLocaleString('en-NG')}`
              }
            />
            {operation === 'payments' && (
              <DetailRow
                label="Driver balance"
                value={
                  attempt.driverWalletBalance == null
                    ? '-'
                    : `NGN ${attempt.driverWalletBalance.toLocaleString('en-NG')}`
                }
              />
            )}
          </dl>
        </section>

        {operation === 'payments' && attempt.integrityChecks && (
          <section>
            <h3 className="text-xs font-semibold uppercase text-slate-500 mb-3">
              Integrity checks
            </h3>
            <ul className="space-y-2">
              {attempt.integrityChecks.map((check) => (
                <li key={check.label} className="flex items-center gap-2 text-xs">
                  {check.passed ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <Circle className="w-4 h-4 text-rose-500" />
                  )}
                  <span className="text-slate-700">{check.label}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h3 className="text-xs font-semibold uppercase text-slate-500 mb-3">
            Lifecycle
          </h3>
          <ol className="space-y-3">
            {attempt.lifecycle.map((step) => (
              <li key={step.name} className="grid grid-cols-[18px_1fr] gap-2">
                {step.completed ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5" />
                ) : (
                  <Circle className="w-4 h-4 text-slate-300 mt-0.5" />
                )}
                <div>
                  <p className="text-xs font-medium text-slate-800">{step.name}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {step.timestamp}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </section>
      </div>

      <div className="p-4 border-t border-slate-200 grid grid-cols-2 gap-2">
        <Button variant="outline" onClick={copyReference}>
          <Clipboard />
          Copy {labels.referenceLabel}
        </Button>
        <Button
          onClick={onAction}
          disabled={!canRunAction || actionBusy}
          className="bg-blue-600 hover:bg-blue-700"
        >
          <RefreshCw className={actionBusy ? 'animate-spin' : ''} />
          {labels.actionLabel}
        </Button>
      </div>
    </Card>
  );
}
