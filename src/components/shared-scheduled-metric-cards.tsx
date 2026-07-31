import {
  Ban,
  CheckCheck,
  CircleX,
  ListChecks,
  UsersRound,
  UserX,
} from 'lucide-react';
import { SharedScheduledMetricsSummary } from '@/types/shared-scheduled-metrics';

interface SharedScheduledMetricCardsProps {
  summary: SharedScheduledMetricsSummary | null;
  loading: boolean;
}

export function SharedScheduledMetricCards({
  summary,
  loading,
}: SharedScheduledMetricCardsProps) {
  const cards = [
    {
      label: 'Total ride requests',
      value: summary?.totalRideRequests,
      icon: ListChecks,
      iconClass: 'bg-blue-50 text-blue-600',
    },
    {
      label: 'Served',
      value: summary?.served,
      icon: CheckCheck,
      iconClass: 'bg-emerald-50 text-emerald-700',
    },
    {
      label: 'Grouped',
      value: summary?.grouped,
      icon: UsersRound,
      iconClass: 'bg-cyan-50 text-cyan-700',
    },
    {
      label: 'Grouping failure',
      value: summary?.groupingFailures,
      icon: CircleX,
      iconClass: 'bg-rose-50 text-rose-700',
    },
    {
      label: 'Batch full errors',
      value: summary?.batchFullErrors,
      icon: Ban,
      iconClass: 'bg-amber-50 text-amber-700',
    },
    {
      label: 'Not grouped',
      value: summary?.notGrouped,
      icon: UserX,
      iconClass: 'bg-slate-100 text-slate-600',
    },
  ];

  return (
    <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <article
            key={card.label}
            className="min-h-32 rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
          >
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm font-medium text-slate-600">{card.label}</p>
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${card.iconClass}`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            <div className="mt-5 min-h-9">
              {loading && summary == null ? (
                <span className="inline-block h-8 w-20 animate-pulse rounded bg-slate-100" />
              ) : card.value == null ? (
                <p className="text-xl font-semibold text-slate-400">
                  Unavailable
                </p>
              ) : (
                <p className="text-2xl font-semibold text-slate-900">
                  {card.value.toLocaleString()}
                </p>
              )}
            </div>
          </article>
        );
      })}
    </section>
  );
}
