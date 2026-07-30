import {
  CheckCheck,
  CirclePercent,
  ClipboardCheck,
  Undo2,
} from 'lucide-react';
import { AdminDriverEfficiencySummary } from '@/types/drivers';

interface DriverEfficiencyCardsProps {
  summary: AdminDriverEfficiencySummary | null;
  loading: boolean;
}

function metricValue(value: number | null | undefined, suffix = '') {
  if (value == null) return '—';
  return `${value.toLocaleString()}${suffix}`;
}

export function DriverEfficiencyCards({
  summary,
  loading,
}: DriverEfficiencyCardsProps) {
  const cards = [
    {
      label: 'Rides accepted',
      value: metricValue(summary?.accepted),
      icon: ClipboardCheck,
      iconClass: 'bg-blue-50 text-blue-600',
    },
    {
      label: 'Rides completed',
      value: metricValue(summary?.completed),
      icon: CheckCheck,
      iconClass: 'bg-emerald-50 text-emerald-600',
    },
    {
      label: 'Completion rate',
      value: metricValue(summary?.completionRate, '%'),
      icon: CirclePercent,
      iconClass: 'bg-cyan-50 text-cyan-700',
    },
    {
      label: 'Driver cancellations',
      value: metricValue(summary?.driverCancellations),
      icon: Undo2,
      iconClass: 'bg-rose-50 text-rose-600',
    },
  ];

  return (
    <section className="grid grid-cols-1 gap-3 px-4 sm:grid-cols-2 sm:px-6 xl:grid-cols-4 xl:px-8">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <article
            key={card.label}
            className="min-h-28 rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
          >
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm font-medium text-slate-600">{card.label}</p>
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${card.iconClass}`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            <p className="mt-4 text-2xl font-semibold text-slate-900">
              {loading ? (
                <span className="inline-block h-7 w-16 animate-pulse rounded bg-slate-100" />
              ) : (
                card.value
              )}
            </p>
          </article>
        );
      })}
    </section>
  );
}
