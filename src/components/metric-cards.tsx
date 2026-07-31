'use client';

import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  CircleHelp,
  CircleOff,
  Clock3,
  Copy,
  ShieldAlert,
  WalletCards,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { DEPOSIT_BUCKET_LABELS } from '@/types/deposits';
import { AdminOperationSummary } from '@/types/operations';
import { PAYMENT_BUCKET_LABELS } from '@/types/payments';

export interface MetricCardDefinition {
  bucket: string;
  label: string;
  description: string;
  icon: typeof CircleOff;
  className: string;
}

export const DEPOSIT_METRIC_CARDS: MetricCardDefinition[] = [
  {
    bucket: 'user_did_not_complete_payment',
    label: DEPOSIT_BUCKET_LABELS.user_did_not_complete_payment,
    description: 'No successful provider confirmation',
    icon: CircleOff,
    className: 'text-slate-700 bg-slate-100',
  },
  {
    bucket: 'paid_provider_not_confirmed',
    label: DEPOSIT_BUCKET_LABELS.paid_provider_not_confirmed,
    description: 'Provider transaction still pending',
    icon: Clock3,
    className: 'text-amber-700 bg-amber-100',
  },
  {
    bucket: 'provider_confirmed_not_credited',
    label: DEPOSIT_BUCKET_LABELS.provider_confirmed_not_credited,
    description: 'Highest-priority credit gap',
    icon: WalletCards,
    className: 'text-rose-700 bg-rose-100',
  },
  {
    bucket: 'credited_app_stale',
    label: DEPOSIT_BUCKET_LABELS.credited_app_stale,
    description: 'Deferred: no client telemetry',
    icon: AlertTriangle,
    className: 'text-slate-500 bg-slate-100',
  },
  {
    bucket: 'unsafe_to_auto_credit',
    label: DEPOSIT_BUCKET_LABELS.unsafe_to_auto_credit,
    description: 'Payment details need review',
    icon: ShieldAlert,
    className: 'text-orange-700 bg-orange-100',
  },
  {
    bucket: 'healthy',
    label: DEPOSIT_BUCKET_LABELS.healthy,
    description: 'Provider confirmed and wallet credited',
    icon: CheckCircle2,
    className: 'text-emerald-700 bg-emerald-100',
  },
];

export const PAYMENT_METRIC_CARDS: MetricCardDefinition[] = [
  {
    bucket: 'payment_not_completed',
    label: PAYMENT_BUCKET_LABELS.payment_not_completed,
    description: 'Request ended before wallet transfer',
    icon: CircleOff,
    className: 'text-slate-700 bg-slate-100',
  },
  {
    bucket: 'payment_outcome_unknown',
    label: PAYMENT_BUCKET_LABELS.payment_outcome_unknown,
    description: 'Attempt has no terminal outcome',
    icon: CircleHelp,
    className: 'text-amber-700 bg-amber-100',
  },
  {
    bucket: 'debit_credit_mismatch',
    label: PAYMENT_BUCKET_LABELS.debit_credit_mismatch,
    description: 'Critical student-to-driver credit gap',
    icon: ArrowLeftRight,
    className: 'text-rose-700 bg-rose-100',
  },
  {
    bucket: 'payment_audit_mismatch',
    label: PAYMENT_BUCKET_LABELS.payment_audit_mismatch,
    description: 'Transaction or audit records disagree',
    icon: ShieldAlert,
    className: 'text-orange-700 bg-orange-100',
  },
  {
    bucket: 'possible_duplicate',
    label: PAYMENT_BUCKET_LABELS.possible_duplicate,
    description: 'Similar nearby payments need review',
    icon: Copy,
    className: 'text-amber-700 bg-amber-100',
  },
  {
    bucket: 'healthy',
    label: PAYMENT_BUCKET_LABELS.healthy,
    description: 'Transfer and all audit records agree',
    icon: CheckCircle2,
    className: 'text-emerald-700 bg-emerald-100',
  },
];

interface MetricCardsProps {
  summary: AdminOperationSummary | null;
  selectedBucket: string | 'all';
  onSelectBucket: (bucket: string | 'all') => void;
  cards: MetricCardDefinition[];
}

export function MetricCards({
  summary,
  selectedBucket,
  onSelectBucket,
  cards,
}: MetricCardsProps) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 px-4 sm:px-6 xl:px-8 py-2">
      {cards.map((card) => {
        const count = summary?.checks[card.bucket];
        const unavailable = count == null;
        const selected = selectedBucket === card.bucket;
        const Icon = card.icon;
        return (
          <Card
            key={card.bucket}
            className={cn(
              'p-4 rounded-lg border shadow-none transition-colors',
              selected
                ? 'border-blue-400 ring-2 ring-blue-100'
                : 'border-slate-200',
              unavailable && 'bg-slate-50'
            )}
          >
            <button
              type="button"
              disabled={unavailable}
              onClick={() => onSelectBucket(selected ? 'all' : card.bucket)}
              className="w-full text-left disabled:cursor-not-allowed"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-800">
                    {card.label}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    {card.description}
                  </p>
                </div>
                <span
                  className={cn(
                    'w-8 h-8 rounded-md flex items-center justify-center shrink-0',
                    card.className
                  )}
                >
                  <Icon className="w-4 h-4" />
                </span>
              </div>
              <p className="text-2xl font-semibold text-slate-900 mt-4">
                {unavailable ? <span className="inline-block h-7 w-16 animate-pulse rounded bg-slate-100" /> : count}
              </p>
            </button>
          </Card>
        );
      })}
    </div>
  );
}
