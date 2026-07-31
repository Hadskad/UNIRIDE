import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  SharedScheduledDemandByRouteRow,
  SharedScheduledDemandByTimeRow,
  SharedScheduledRoutePage,
} from '@/types/shared-scheduled-metrics';

interface SharedScheduledDemandTablesProps {
  demandByRoute: SharedScheduledDemandByRouteRow[];
  demandByTime: SharedScheduledDemandByTimeRow[];
  routePage: SharedScheduledRoutePage | null;
  unattributedRequestCount: number;
  loading: boolean;
  onRoutePageChange: (offset: number) => void;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function formatSlot(slotMinutes: number) {
  const hours = Math.floor(slotMinutes / 60);
  const minutes = slotMinutes % 60;
  const period = hours >= 12 ? 'PM' : 'AM';
  const displayHour = hours % 12 || 12;
  return `${displayHour}:${String(minutes).padStart(2, '0')} ${period}`;
}

function EmptyRow({
  columns,
  loading,
  available,
}: {
  columns: number;
  loading: boolean;
  available: boolean;
}) {
  return (
    <TableRow>
      <TableCell
        colSpan={columns}
        className="h-24 text-center text-sm text-slate-500"
      >
        {loading
          ? 'Loading demand data...'
          : available
            ? 'No requests in this range.'
            : 'No verified demand data is available.'}
      </TableCell>
    </TableRow>
  );
}

export function SharedScheduledDemandTables({
  demandByRoute,
  demandByTime,
  routePage,
  unattributedRequestCount,
  loading,
  onRoutePageChange,
}: SharedScheduledDemandTablesProps) {
  const firstRow = routePage && routePage.totalRows > 0 ? routePage.offset + 1 : 0;
  const lastRow = routePage
    ? Math.min(routePage.offset + demandByRoute.length, routePage.totalRows)
    : 0;

  return (
    <div className="space-y-4">
      <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Demand by route</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Requests grouped by scheduled weekday, route, and exact departure slot.
          </p>
          {unattributedRequestCount > 0 && (
            <p className="mt-1 text-xs text-amber-700">
              {unattributedRequestCount.toLocaleString()} historical request
              {unattributedRequestCount === 1 ? '' : 's'} appear as Unknown route.
            </p>
          )}
        </div>
        <Table>
          <TableHeader className="bg-slate-50">
            <TableRow>
              <TableHead>Day</TableHead>
              <TableHead>Pickup</TableHead>
              <TableHead>Destination</TableHead>
              <TableHead>Time</TableHead>
              <TableHead className="text-right">Requested</TableHead>
              <TableHead className="text-right">Grouped</TableHead>
              <TableHead className="text-right">Assigning Driver</TableHead>
              <TableHead className="text-right">Driver Assigned</TableHead>
              <TableHead className="text-right">Not grouped</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {demandByRoute.length === 0 ? (
              <EmptyRow
                columns={9}
                loading={loading}
                available={routePage != null}
              />
            ) : (
              demandByRoute.map((row) => (
                <TableRow
                  key={`${row.weekday}:${row.slotMinutes}:${row.pickupId}:${row.destinationId}:${row.pickupName}:${row.destinationName}`}
                >
                  <TableCell>{WEEKDAYS[row.weekday - 1]}</TableCell>
                  <TableCell className="max-w-56 truncate" title={row.pickupName}>
                    {row.pickupName}
                  </TableCell>
                  <TableCell
                    className="max-w-56 truncate"
                    title={row.destinationName}
                  >
                    {row.destinationName}
                  </TableCell>
                  <TableCell>{formatSlot(row.slotMinutes)}</TableCell>
                  <TableCell className="text-right font-medium">
                    {row.requested.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-right font-medium text-emerald-700">
                    {row.grouped.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-right font-medium text-blue-700">
                    {row.assigningDriver.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-right font-medium text-cyan-700">
                    {row.driverAssigned.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-right font-medium text-amber-700">
                    {row.notGrouped.toLocaleString()}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        {routePage && (routePage.hasPrevious || routePage.hasNext) && (
          <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3">
            <p className="text-xs text-slate-500">
              Rows {firstRow.toLocaleString()}-{lastRow.toLocaleString()} of{' '}
              {routePage.totalRows.toLocaleString()}
            </p>
            <div className="flex gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Previous route page"
                title="Previous page"
                disabled={loading || !routePage.hasPrevious}
                onClick={() =>
                  onRoutePageChange(Math.max(0, routePage.offset - routePage.limit))
                }
              >
                <ChevronLeft />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Next route page"
                title="Next page"
                disabled={loading || !routePage.hasNext}
                onClick={() => onRoutePageChange(routePage.offset + routePage.limit)}
              >
                <ChevronRight />
              </Button>
            </div>
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Demand by time</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Performance for each exact 20-minute scheduled departure slot.
          </p>
        </div>
        <Table>
          <TableHeader className="bg-slate-50">
            <TableRow>
              <TableHead>Day</TableHead>
              <TableHead>Time</TableHead>
              <TableHead className="text-right">Requested</TableHead>
              <TableHead className="text-right">Served</TableHead>
              <TableHead className="text-right">Batch full</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {demandByTime.length === 0 ? (
              <EmptyRow
                columns={5}
                loading={loading}
                available={routePage != null}
              />
            ) : (
              demandByTime.map((row) => (
                <TableRow key={`${row.weekday}:${row.slotMinutes}`}>
                  <TableCell>{WEEKDAYS[row.weekday - 1]}</TableCell>
                  <TableCell>{formatSlot(row.slotMinutes)}</TableCell>
                  <TableCell className="text-right font-medium">
                    {row.requested.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-right font-medium text-emerald-700">
                    {row.served.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-right font-medium text-amber-700">
                    {row.batchFull.toLocaleString()}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </section>
    </div>
  );
}
