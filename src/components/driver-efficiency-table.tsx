import { AlertCircle, ChevronLeft, ChevronRight, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AdminDriverEfficiencyRow } from '@/types/drivers';

interface DriverEfficiencyTableProps {
  drivers: AdminDriverEfficiencyRow[];
  loading: boolean;
  error: string | null;
  pageIndex: number;
  hasMore: boolean;
  onPreviousPage: () => void;
  onNextPage: () => void;
}

function rate(value: number | null) {
  return value == null ? '—' : `${value.toLocaleString()}%`;
}

export function DriverEfficiencyTable({
  drivers,
  loading,
  error,
  pageIndex,
  hasMore,
  onPreviousPage,
  onNextPage,
}: DriverEfficiencyTableProps) {
  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
        <h2 className="text-sm font-semibold text-slate-900">Driver efficiency</h2>
        <p className="mt-1 text-xs text-slate-500">
          Metrics are grouped by the date each ride was accepted.
        </p>
      </div>

      {error ? (
        <div className="m-4 flex min-h-24 items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 text-sm text-rose-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-5 py-3">Driver</th>
                <th className="px-4 py-3 text-right">Rides accepted</th>
                <th className="px-4 py-3 text-right">Rides completed</th>
                <th className="px-4 py-3 text-right">Completion rate</th>
                <th className="px-5 py-3 text-right">Driver cancellations</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading
                ? Array.from({ length: 6 }, (_, index) => (
                    <tr key={index}>
                      {Array.from({ length: 5 }, (__, cell) => (
                        <td key={cell} className="px-5 py-4">
                          <span className="inline-block h-4 w-24 animate-pulse rounded bg-slate-100" />
                        </td>
                      ))}
                    </tr>
                  ))
                : drivers.map((driver) => (
                    <tr key={driver.driverId} className="hover:bg-slate-50/70">
                      <td className="px-5 py-4">
                        <div className="flex items-center gap-3">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-sm font-semibold text-slate-600">
                            {(driver.name ?? driver.driverId)
                              .slice(0, 2)
                              .toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-slate-900">
                              {driver.name ?? 'Unnamed driver'}
                            </p>
                            <p className="truncate text-xs text-slate-500">
                              {driver.plateNumber ?? driver.phone ?? driver.driverId}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-4 text-right text-sm tabular-nums text-slate-700">
                        {driver.metrics.accepted.toLocaleString()}
                      </td>
                      <td className="px-4 py-4 text-right text-sm tabular-nums text-slate-700">
                        {driver.metrics.completed.toLocaleString()}
                      </td>
                      <td className="px-4 py-4 text-right text-sm font-medium tabular-nums text-slate-900">
                        {rate(driver.metrics.completionRate)}
                      </td>
                      <td className="px-5 py-4 text-right text-sm tabular-nums text-slate-700">
                        {driver.metrics.driverCancellations.toLocaleString()}
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>

          {!loading && drivers.length === 0 && (
            <div className="flex min-h-56 flex-col items-center justify-center px-4 text-center">
              <Users className="h-6 w-6 text-slate-300" />
              <p className="mt-3 text-sm font-medium text-slate-700">
                No registered drivers
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Driver accounts will appear here once registered.
              </p>
            </div>
          )}
        </div>
      )}

      <footer className="flex items-center justify-between border-t border-slate-200 px-4 py-3 sm:px-5">
        <p className="text-xs text-slate-500">Page {pageIndex + 1}</p>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Previous page"
            title="Previous page"
            disabled={loading || pageIndex === 0}
            onClick={onPreviousPage}
          >
            <ChevronLeft />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Next page"
            title="Next page"
            disabled={loading || !hasMore}
            onClick={onNextPage}
          >
            <ChevronRight />
          </Button>
        </div>
      </footer>
    </section>
  );
}
