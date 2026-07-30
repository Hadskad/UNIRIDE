'use client';

import { useMemo, useState } from 'react';
import {
  ColumnDef,
  SortingState,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
} from '@tanstack/react-table';
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Loader2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TransactionAttempt } from '@/data/mock-data';
import { cn } from '@/lib/utils';
import { OperationLabels } from '@/types/operations';

interface AttemptsLedgerProps {
  labels: OperationLabels;
  attempts: TransactionAttempt[];
  selectedAttemptId: string;
  setSelectedAttemptId: (id: string) => void;
  loading: boolean;
  error: string | null;
  pageIndex: number;
  hasMore: boolean;
  onPreviousPage: () => void;
  onNextPage: () => void;
}

function statusClass(status: TransactionAttempt['status']) {
  if (status === 'Success') {
    return 'bg-emerald-50 border-emerald-200 text-emerald-700';
  }
  if (status === 'Failed') {
    return 'bg-rose-50 border-rose-200 text-rose-700';
  }
  return 'bg-amber-50 border-amber-200 text-amber-700';
}

function checkClass(bucket?: string) {
  if (bucket === 'healthy') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-100';
  }
  if (
    bucket === 'provider_confirmed_not_credited' ||
    bucket === 'debit_credit_mismatch'
  ) {
    return 'bg-rose-50 text-rose-700 border-rose-100';
  }
  if (
    bucket === 'unsafe_to_auto_credit' ||
    bucket === 'payment_audit_mismatch' ||
    bucket === 'possible_duplicate'
  ) {
    return 'bg-orange-50 text-orange-700 border-orange-100';
  }
  return 'bg-amber-50 text-amber-700 border-amber-100';
}

export function AttemptsLedger({
  labels,
  attempts,
  selectedAttemptId,
  setSelectedAttemptId,
  loading,
  error,
  pageIndex,
  hasMore,
  onPreviousPage,
  onNextPage,
}: AttemptsLedgerProps) {
  const [sorting, setSorting] = useState<SortingState>([]);

  const columns = useMemo<ColumnDef<TransactionAttempt>[]>(
    () => [
      {
        accessorKey: 'time',
        header: 'Initiated',
        cell: ({ getValue }) => (
          <span className="text-xs text-slate-500 whitespace-nowrap">
            {getValue() as string}
          </span>
        ),
      },
      {
        accessorKey: 'id',
        header: labels.idHeader,
        cell: ({ row }) => (
          <button
            type="button"
            onClick={() => setSelectedAttemptId(row.original.id)}
            className="text-xs font-mono text-blue-600 hover:underline text-left"
          >
            {row.original.id}
          </button>
        ),
      },
      {
        accessorKey: 'userOrDriver',
        header: labels.partyHeader,
        cell: ({ row }) => (
          <div className="max-w-44">
            <p className="text-xs font-medium text-slate-800 truncate">
              {row.original.userOrDriver}
            </p>
            <p className="text-[11px] text-slate-400 truncate">
              {row.original.userId}
            </p>
          </div>
        ),
      },
      {
        accessorKey: 'amount',
        header: 'Amount',
        cell: ({ getValue }) => (
          <span className="text-xs font-mono font-medium text-slate-800 whitespace-nowrap">
            NGN {(getValue() as number).toLocaleString('en-NG')}
          </span>
        ),
      },
      {
        accessorKey: 'providerStatus',
        header: labels.providerHeader,
        cell: ({ getValue }) => (
          <span className="text-xs text-slate-600 capitalize">
            {(getValue() as string | null) ?? 'Not checked'}
          </span>
        ),
      },
      {
        accessorKey: 'status',
        header: 'Local',
        cell: ({ row }) => (
          <Badge
            variant="outline"
            className={cn('text-[10px] rounded-md', statusClass(row.original.status))}
          >
            {row.original.status}
          </Badge>
        ),
      },
      {
        accessorKey: 'finalState',
        header: labels.checkHeader,
        cell: ({ row }) => (
          <span
            className={cn(
              'inline-block text-[11px] font-medium px-2 py-1 rounded-md border whitespace-nowrap',
              checkClass(row.original.resolutionBucket)
            )}
          >
            {row.original.finalState}
          </span>
        ),
      },
      {
        accessorKey: 'reference',
        header: labels.referenceHeader,
        cell: ({ getValue }) => (
          <span
            title={getValue() as string}
            className="block max-w-40 truncate text-xs font-mono text-slate-500"
          >
            {getValue() as string}
          </span>
        ),
      },
    ],
    [labels, setSelectedAttemptId]
  );

  const table = useReactTable({
    data: attempts,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  return (
    <Card className="rounded-lg border-slate-200 shadow-none overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            {labels.attemptsTitle}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {attempts.length} records on this page
          </p>
        </div>
        {loading && <Loader2 className="w-4 h-4 animate-spin text-blue-600" />}
      </div>

      {error ? (
        <div className="m-4 p-4 rounded-md border border-rose-200 bg-rose-50 text-sm text-rose-700 flex gap-2">
          <CircleAlert className="w-4 h-4 shrink-0 mt-0.5" />
          {error}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((group) => (
                <TableRow key={group.id} className="bg-slate-50">
                  {group.headers.map((header) => (
                    <TableHead
                      key={header.id}
                      className="text-[11px] uppercase text-slate-500 tracking-normal whitespace-nowrap"
                    >
                      {flexRender(
                        header.column.columnDef.header,
                        header.getContext()
                      )}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map((row) => (
                <TableRow
                  key={row.id}
                  onClick={() => setSelectedAttemptId(row.original.id)}
                  className={cn(
                    'cursor-pointer',
                    selectedAttemptId === row.original.id && 'bg-blue-50/60'
                  )}
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id} className="py-3">
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext()
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
              {!loading && table.getRowModel().rows.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={columns.length}
                    className="h-36 text-center text-sm text-slate-500"
                  >
                    {labels.emptyMessage}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}

      <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between">
        <span className="text-xs text-slate-500">
          Page {pageIndex + 1}
        </span>
        <div className="flex gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            onClick={onPreviousPage}
            disabled={pageIndex === 0 || loading}
            aria-label="Previous page"
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            onClick={onNextPage}
            disabled={!hasMore || loading}
            aria-label="Next page"
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
    </Card>
  );
}
