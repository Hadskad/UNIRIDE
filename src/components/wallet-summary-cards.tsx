import { CarFront, Scale, Users } from 'lucide-react';
import { AdminWalletFinancialSummary } from '@/types/wallets';

interface WalletSummaryCardsProps {
  summary: AdminWalletFinancialSummary | null;
  loading: boolean;
}

function formatMoney(amount: number, currency: string) {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

export function WalletSummaryCards({
  summary,
  loading,
}: WalletSummaryCardsProps) {
  const cards = [
    {
      label: 'User wallet balances',
      value: summary?.userWalletBalance,
      count: summary?.userWalletCount,
      countLabel: 'student wallets',
      icon: Users,
      iconClass: 'bg-blue-50 text-blue-600',
    },
    {
      label: 'Driver wallet balances',
      value: summary?.driverWalletBalance,
      count: summary?.driverWalletCount,
      countLabel: 'driver wallets',
      icon: CarFront,
      iconClass: 'bg-emerald-50 text-emerald-700',
    },
    {
      label: 'Total liability',
      value: summary?.totalLiability,
      count:
        summary == null
          ? undefined
          : summary.userWalletCount + summary.driverWalletCount,
      countLabel: 'included wallets',
      icon: Scale,
      iconClass: 'bg-amber-50 text-amber-700',
    },
  ];

  return (
    <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <article
            key={card.label}
            className="min-h-36 rounded-lg border border-slate-200 bg-white p-4 shadow-sm"
          >
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm font-medium text-slate-600">{card.label}</p>
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${card.iconClass}`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            <div className="mt-5 min-h-12">
              {loading && summary == null ? (
                <span className="inline-block h-9 w-36 animate-pulse rounded bg-slate-100" />
              ) : card.value == null || summary == null ? (
                <p className="text-xl font-semibold text-slate-400">Unavailable</p>
              ) : (
                <p className="min-w-0 break-words text-xl font-semibold text-slate-900 sm:text-2xl">
                  {formatMoney(card.value, summary.currency)}
                </p>
              )}
            </div>
            <p className="mt-2 text-xs text-slate-500">
              {card.count == null
                ? 'No verified snapshot'
                : `${card.count.toLocaleString()} ${card.countLabel}`}
            </p>
          </article>
        );
      })}
    </section>
  );
}