import { AlertCircle, Landmark } from 'lucide-react';
import { formatTimestamp } from '@/lib/deposit-mapping';
import { AdminPayout } from '@/types/payouts';

interface PayoutsTableProps {
  payouts: AdminPayout[];
  loading: boolean;
  error: string | null;
  filtered: boolean;
  onSelectPayout?: (payout: AdminPayout) => void;
}

const STATUS_STYLES: Record<string, string> = {
  processing: 'border-amber-200 bg-amber-50 text-amber-700',
  review_required: 'border-rose-200 bg-rose-50 text-rose-700',
  successful: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  failed: 'border-red-200 bg-red-50 text-red-700',
  reversed: 'border-slate-200 bg-slate-100 text-slate-600',
};

function payoutStatus(status: string) {
  return status.replaceAll('_', ' ').replace(/\b\w/g, (letter) =>
    letter.toUpperCase()
  );
}

function formatMoney(amount: number, currency: string) {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: currency || 'NGN',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function PayoutsTable({
  payouts,
  loading,
  error,
  filtered,
  onSelectPayout,
}: PayoutsTableProps) {
  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
        <h2 className="text-sm font-semibold text-slate-900">Payout ledger</h2>
        <p className="mt-1 text-xs text-slate-500">
          Showing the latest payout requests returned by the operations API.
        </p>
      </div>

      {error ? (
        <div className="m-4 flex min-h-24 items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 text-sm text-rose-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] border-collapse text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-5 py-3">Driver</th>
                <th className="px-4 py-3">Destination</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Provider</th>
                <th className="px-5 py-3">Requested</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading
                ? Array.from({ length: 7 }, (_, index) => (
                    <tr key={index}>
                      {Array.from({ length: 6 }, (__, cell) => (
                        <td key={cell} className="px-5 py-4">
                          <span className="inline-block h-4 w-24 animate-pulse rounded bg-slate-100" />
                        </td>
                      ))}
                    </tr>
                  ))
                : payouts.map((payout) => {
                    const status = payout.status || 'unknown';
                    const providerStatus =
                      payout.activeAttempt?.providerStatus ??
                      payout.flutterwaveStatus ??
                      '-';
                    return (
                      <tr
                        key={payout.withdrawalId}
                        role={onSelectPayout ? 'button' : undefined}
                        tabIndex={onSelectPayout ? 0 : undefined}
                        aria-label={
                          onSelectPayout
                            ? `Open payout ${payout.withdrawalId}`
                            : undefined
                        }
                        className={
                          onSelectPayout
                            ? 'cursor-pointer hover:bg-slate-50/70 focus:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40'
                            : 'hover:bg-slate-50/70'
                        }
                        onClick={() => onSelectPayout?.(payout)}
                        onKeyDown={(event) => {
                          if (!onSelectPayout) return;
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            onSelectPayout(payout);
                          }
                        }}
                      >
                        <td className="px-5 py-4">
                          <p className="max-w-48 truncate text-sm font-medium text-slate-900">
                            {payout.driverId}
                          </p>
                          <p className="mt-1 max-w-48 truncate text-xs text-slate-500">
                            {payout.withdrawalId}
                          </p>
                        </td>
                        <td className="px-4 py-4">
                          <p className="max-w-48 truncate text-sm text-slate-700">
                            {payout.bankName ?? 'Bank unavailable'}
                          </p>
                          <p className="mt-1 text-xs text-slate-500">
                            {payout.accountName ?? 'Unknown account'}
                            {payout.accountNumberLast4
                              ? ` - ****${payout.accountNumberLast4}`
                              : ''}
                          </p>
                        </td>
                        <td className="px-4 py-4 text-right text-sm font-medium tabular-nums text-slate-900">
                          {formatMoney(payout.amount, payout.currency)}
                        </td>
                        <td className="px-4 py-4">
                          <span
                            className={`inline-flex rounded-md border px-2 py-1 text-xs font-medium ${
                              STATUS_STYLES[status] ??
                              'border-slate-200 bg-slate-50 text-slate-600'
                            }`}
                          >
                            {payoutStatus(status)}
                          </span>
                        </td>
                        <td className="px-4 py-4">
                          <p className="text-sm capitalize text-slate-700">
                            {payout.activeAttempt?.provider ?? 'Flutterwave'}
                          </p>
                          <p className="mt-1 max-w-40 truncate text-xs capitalize text-slate-500">
                            {providerStatus}
                          </p>
                        </td>
                        <td className="px-5 py-4 text-sm text-slate-600">
                          {formatTimestamp(payout.createdAt)}
                        </td>
                      </tr>
                    );
                  })}
            </tbody>
          </table>

          {!loading && payouts.length === 0 && (
            <div className="flex min-h-56 flex-col items-center justify-center px-4 text-center">
              <Landmark className="h-6 w-6 text-slate-300" />
              <p className="mt-3 text-sm font-medium text-slate-700">
                {filtered ? 'No matching payouts' : 'No payouts yet'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {filtered
                  ? 'No payout request currently has this status.'
                  : 'Driver payout requests will appear here.'}
              </p>
            </div>
          )}
        </div>
      )}

      <footer className="border-t border-slate-200 px-5 py-3 text-xs text-slate-500">
        {loading
          ? 'Loading payouts...'
          : `${payouts.length.toLocaleString()} record${
              payouts.length === 1 ? '' : 's'
            } loaded`}
      </footer>
    </section>
  );
}
