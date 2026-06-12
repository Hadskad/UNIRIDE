'use client';

import React, { useMemo, useState, useEffect } from 'react';
import {
  useReactTable,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  ColumnDef,
  flexRender,
  SortingState
} from '@tanstack/react-table';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Download,
  Wallet,
  Car,
  Gavel,
  Landmark,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Info
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { TransactionAttempt, AttemptType, AttemptStatus } from '@/data/mock-data';
import { toast } from 'sonner';

interface AttemptsLedgerProps {
  attempts: TransactionAttempt[];
  searchQuery: string;
  selectedType: AttemptType | 'All';
  setSelectedType: (type: AttemptType | 'All') => void;
  selectedAttemptId: string;
  setSelectedAttemptId: (id: string) => void;
  simulateFailures: boolean;
  className?: string;
}

export function AttemptsLedger({
  attempts,
  searchQuery,
  selectedType,
  setSelectedType,
  selectedAttemptId,
  setSelectedAttemptId,
  simulateFailures,
  className
}: AttemptsLedgerProps) {
  // Filters
  const [selectedStatus, setSelectedStatus] = useState<AttemptStatus | 'All'>('All');
  
  // Table state
  const [sorting, setSorting] = useState<SortingState>([]);
  const [pagination, setPagination] = useState({
    pageIndex: 0,
    pageSize: 10
  });

  // Simulated Loading State for pagination or filters
  const [isLoading, setIsLoading] = useState(false);

  // Trigger loading effect when pagination, search, or filters change
  useEffect(() => {
    setIsLoading(true);
    const delay = setTimeout(() => {
      setIsLoading(false);
      
      // Simulate toast notifications for queries if failure simulation is active
      if (simulateFailures && Math.random() > 0.5) {
        toast.error('Failed to load transaction ledger records', {
          description: 'Database read failed: Pool connection exhausted. (Status 503)',
          duration: 3000
        });
      }
    }, 400);

    return () => clearTimeout(delay);
  }, [pagination.pageIndex, pagination.pageSize, selectedType, selectedStatus, searchQuery, simulateFailures]);

  // Filtered and searched data
  const filteredData = useMemo(() => {
    return attempts.filter((attempt) => {
      // 1. Filter by Type
      if (selectedType !== 'All') {
        // Handle matching "Payments" tab in image to "Ride Payment" type
        if (selectedType === 'Ride Payment' && attempt.type !== 'Ride Payment') return false;
        if (selectedType !== 'Ride Payment' && attempt.type !== selectedType) return false;
      }

      // 2. Filter by Status
      if (selectedStatus !== 'All' && attempt.status !== selectedStatus) return false;

      // 3. Filter by Search Query
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        return (
          attempt.id.toLowerCase().includes(query) ||
          attempt.userOrDriver.toLowerCase().includes(query) ||
          attempt.reference.toLowerCase().includes(query) ||
          attempt.finalState.toLowerCase().includes(query) ||
          attempt.channel.toLowerCase().includes(query)
        );
      }

      return true;
    });
  }, [attempts, selectedType, selectedStatus, searchQuery]);

  // Reset pageIndex on filter change
  useEffect(() => {
    setPagination((prev) => ({ ...prev, pageIndex: 0 }));
  }, [selectedType, selectedStatus, searchQuery]);

  // Columns definition
  const columns = useMemo<ColumnDef<TransactionAttempt>[]>(
    () => [
      {
        accessorKey: 'time',
        header: 'Time',
        cell: (info) => (
          <span className="text-[12px] font-medium text-slate-400 block whitespace-nowrap">
            {info.getValue() as string}
          </span>
        )
      },
      {
        accessorKey: 'id',
        header: 'Attempt ID',
        cell: (info) => {
          const id = info.getValue() as string;
          const isSelected = selectedAttemptId === id;
          return (
            <button
              onClick={() => {
                setSelectedAttemptId(id);
                // Simulate fetch toast
                if (simulateFailures) {
                  toast.error(`Failed to load details for ${id}`, {
                    description: 'Error 500: Internal Server Error occurred.',
                    duration: 3000
                  });
                } else {
                  toast.success(`Loaded details for ${id}`);
                }
              }}
              className={cn(
                "text-[12px] font-medium transition-all text-left hover:underline block",
                isSelected ? "text-blue-600 scale-[1.02]" : "text-blue-500"
              )}
            >
              {id}
            </button>
          );
        }
      },
      {
        accessorKey: 'type',
        header: 'Type',
        cell: (info) => {
          const type = info.getValue() as AttemptType;
          let Icon = Download;
          let typeClass = 'text-blue-600 bg-blue-50/50 border-blue-100';

          if (type === 'Ride Payment') {
            Icon = Car;
          } else if (type === 'Penalty Charge') {
            Icon = Gavel;
            typeClass = 'text-rose-600 bg-rose-50/50 border-rose-100';
          } else if (type === 'Withdrawal') {
            Icon = Landmark;
          } else if (type === 'Wallet Credit') {
            Icon = Wallet;
          } else if (type === 'Settlement') {
            Icon = CheckCircle2;
            typeClass = 'text-emerald-600 bg-emerald-50/50 border-emerald-100';
          }

          return (
            <div className={cn("inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-medium border", typeClass)}>
              <Icon className="w-3.5 h-3.5" />
              <span>{type}</span>
            </div>
          );
        }
      },
      {
        accessorKey: 'userOrDriver',
        header: 'User / Driver',
        cell: (info) => {
          const row = info.row.original;
          return (
            <div className="flex flex-col text-[11.5px] leading-relaxed text-slate-700 text-left font-medium max-w-[200px] truncate">
              {row.userType === 'Mixed' ? (
                <>
                  <div><span className="text-slate-400 font-medium">Rider:</span> {row.userName}</div>
                  <div><span className="text-slate-400 font-medium">Driver:</span> {row.driverName}</div>
                </>
              ) : row.userType === 'Driver' ? (
                <div><span className="text-slate-400 font-medium">Driver:</span> {row.userName}</div>
              ) : (
                <div>{row.userOrDriver}</div>
              )}
            </div>
          );
        }
      },
      {
        accessorKey: 'amount',
        header: 'Amount',
        cell: (info) => {
          const amount = info.getValue() as number;
          return (
            <span className="text-[12px] font-medium text-slate-800 font-mono block">
              ₦{amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          );
        }
      },
      {
        accessorKey: 'channel',
        header: 'Channel',
        cell: (info) => (
          <span className="text-[12px] font-medium text-slate-500 block">
            {info.getValue() as string}
          </span>
        )
      },
      {
        accessorKey: 'status',
        header: 'Status',
        cell: (info) => {
          const status = info.getValue() as AttemptStatus;
          let badgeClass = 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-50';
          if (status === 'Pending') {
            badgeClass = 'bg-amber-50 border-amber-200 text-amber-700 hover:bg-amber-50';
          } else if (status === 'Failed') {
            badgeClass = 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-50';
          } else if (status === 'Reversed') {
            badgeClass = 'bg-purple-50 border-purple-200 text-purple-700 hover:bg-purple-50';
          }
          return (
            <Badge variant="outline" className={cn("text-[10px] font-medium px-1.5 py-0.5 rounded-md shadow-none", badgeClass)}>
              {status}
            </Badge>
          );
        }
      },
      {
        accessorKey: 'finalState',
        header: 'Final State',
        cell: (info) => {
          const state = info.getValue() as string;
          const status = info.row.original.status;
          
          let stateClass = 'bg-blue-50/50 text-blue-700 border border-blue-100';
          if (status === 'Success') {
            if (state.includes('Credit') || state.includes('Paid')) {
              stateClass = 'bg-emerald-50/50 text-emerald-700 border border-emerald-100';
            } else if (state.includes('Settle')) {
              stateClass = 'bg-emerald-50/50 text-emerald-700 border border-emerald-100';
            }
          } else if (status === 'Failed') {
            stateClass = 'bg-rose-50/50 text-rose-700 border border-rose-100';
          } else if (status === 'Pending') {
            stateClass = 'bg-amber-50/50 text-amber-700 border border-amber-100';
          } else if (status === 'Reversed') {
            stateClass = 'bg-purple-50/50 text-purple-700 border border-purple-100';
          }

          return (
            <span className={cn("inline-block text-[11px] font-medium px-2 py-0.5 rounded-md", stateClass)}>
              {state}
            </span>
          );
        }
      },
      {
        accessorKey: 'reference',
        header: 'Reference',
        cell: (info) => (
          <span className="text-[12px] text-slate-400 font-mono block max-w-[120px] truncate hover:text-slate-600 transition-colors" title={info.getValue() as string}>
            {info.getValue() as string}
          </span>
        )
      },
      {
        accessorKey: 'linkedRecords',
        header: 'Linked Records',
        cell: (info) => {
          const record = info.getValue() as string;
          if (record === '—' || record === '') return <span className="text-slate-300">—</span>;
          return (
            <span className="text-[12px] font-medium text-blue-500 font-mono block hover:underline cursor-pointer">
              {record}
            </span>
          );
        }
      }
    ],
    [selectedAttemptId, simulateFailures]
  );

  // Initialize table
  const table = useReactTable({
    data: filteredData,
    columns,
    state: {
      sorting,
      pagination
    },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    manualPagination: false // Mock client-side pagination over mock DB
  });

  const pageCount = table.getPageCount();
  const pageIndex = pagination.pageIndex;
  
  // Custom pagination helpers matching design
  const renderPaginationButtons = () => {
    const buttons = [];

    buttons.push(
      <Button
        key={0}
        variant={pageIndex === 0 ? 'default' : 'outline'}
        onClick={() => table.setPageIndex(0)}
        className={cn(
          "w-8 h-8 p-0 text-xs font-medium rounded-lg border-slate-200",
          pageIndex === 0 ? "bg-blue-600 hover:bg-blue-700 text-white shadow-sm" : "bg-white hover:bg-slate-50 text-slate-700"
        )}
      >
        1
      </Button>
    );

    if (pageIndex > 2) {
      buttons.push(<span key="dots-start" className="text-slate-400 px-1 text-xs font-medium">...</span>);
    }

    // Dynamic middle buttons
    const start = Math.max(1, pageIndex - 1);
    const end = Math.min(pageCount - 2, pageIndex + 1);

    for (let i = start; i <= end; i++) {
      if (i === 0 || i === pageCount - 1) continue;
      buttons.push(
        <Button
          key={i}
          variant={pageIndex === i ? 'default' : 'outline'}
          onClick={() => table.setPageIndex(i)}
          className={cn(
            "w-8 h-8 p-0 text-xs font-medium rounded-lg border-slate-200",
            pageIndex === i ? "bg-blue-600 hover:bg-blue-700 text-white shadow-sm" : "bg-white hover:bg-slate-50 text-slate-700"
          )}
        >
          {i + 1}
        </Button>
      );
    }

    if (pageIndex < pageCount - 3) {
      buttons.push(<span key="dots-end" className="text-slate-400 px-1 text-xs font-medium">...</span>);
    }

    if (pageCount > 1) {
      buttons.push(
        <Button
          key={pageCount - 1}
          variant={pageIndex === pageCount - 1 ? 'default' : 'outline'}
          onClick={() => table.setPageIndex(pageCount - 1)}
          className={cn(
            "w-8 h-8 p-0 text-xs font-medium rounded-lg border-slate-200",
            pageIndex === pageCount - 1 ? "bg-blue-600 hover:bg-blue-700 text-white shadow-sm" : "bg-white hover:bg-slate-50 text-slate-700"
          )}
        >
          {pageCount}
        </Button>
      );
    }

    return buttons;
  };

  return (
    <Card className={cn("p-4 sm:p-5 lg:p-6 bg-white border border-slate-100 shadow-sm flex flex-col justify-between flex-1 rounded-xl", className)}>
      <div className="flex flex-col gap-4 mb-6">
        {/* Ledger Header */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-base font-medium text-slate-800">Attempts Ledger</h2>
          <div className="flex items-center gap-2">
            <span className="text-[11px] bg-slate-100 text-slate-500 font-medium px-2 py-0.5 rounded-full font-mono">
              {filteredData.length} records found
            </span>
          </div>
        </div>

        {/* Dual Filters Bar */}
        <div className="flex flex-col 2xl:flex-row 2xl:items-center 2xl:justify-between gap-3 pt-1 border-t border-slate-50">
          {/* Left: Attempt Types Tabs */}
          <div className="flex w-full flex-wrap gap-1.5 select-none bg-slate-50 p-1 rounded-xl border border-slate-100 sm:w-auto">
            {['All', 'Deposit', 'Ride Payment', 'Penalty Charge', 'Withdrawal'].map((type) => {
              const label = type === 'All' ? 'All' : type === 'Ride Payment' ? 'Payments' : type === 'Penalty Charge' ? 'Penalty Charges' : `${type}s`;
              // Map select logic
              const isSelected =
                type === 'All'
                  ? selectedType === 'All'
                  : selectedType === type;

              return (
                <button
                  key={type}
                  onClick={() => setSelectedType(type as any)}
                  className={cn(
                    "px-3 py-1.5 text-xs font-medium rounded-lg transition-all duration-200",
                    isSelected
                      ? "bg-white text-blue-600 shadow-sm border border-slate-100"
                      : "text-slate-500 hover:text-slate-800"
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Right: Attempt Status Tabs */}
          <div className="flex w-full flex-wrap gap-1.5 select-none bg-slate-50 p-1 rounded-xl border border-slate-100 sm:w-auto">
            {['All', 'Success', 'Pending', 'Failed', 'Reversed'].map((status) => {
              const label = status === 'All' ? 'All Status' : status;
              const isSelected = selectedStatus === status;

              return (
                <button
                  key={status}
                  onClick={() => setSelectedStatus(status as any)}
                  className={cn(
                    "px-3 py-1.5 text-xs font-medium rounded-lg transition-all duration-200 border",
                    isSelected
                      ? status === 'Success' ? "bg-emerald-500 text-white border-emerald-500 shadow-sm" :
                        status === 'Pending' ? "bg-amber-500 text-white border-amber-500 shadow-sm" :
                        status === 'Failed' ? "bg-rose-500 text-white border-rose-500 shadow-sm" :
                        status === 'Reversed' ? "bg-purple-500 text-white border-purple-500 shadow-sm" :
                        "bg-blue-600 text-white border-blue-600 shadow-sm"
                      : "border-transparent text-slate-500 hover:text-slate-800"
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Table Container */}
      <div className="relative border border-slate-100 rounded-xl overflow-hidden mb-6 flex-1 min-h-[300px]">
        {isLoading && (
          <div className="absolute inset-0 bg-white/70 backdrop-blur-[1px] z-10 flex flex-col items-center justify-center gap-2">
            <RefreshCw className="w-6 h-6 text-blue-600 animate-spin" />
            <span className="text-xs font-medium text-slate-500">Querying transactions database...</span>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1040px] border-collapse text-left text-xs font-sans">
            <thead className="bg-slate-50/75 border-b border-slate-100 select-none">
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <th
                      key={header.id}
                      onClick={header.column.getToggleSortingHandler()}
                      className="px-4 py-3 text-[11px] font-medium text-slate-400 uppercase cursor-pointer hover:bg-slate-100 transition-colors select-none"
                    >
                      <div className="flex items-center gap-1">
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        {{
                          asc: ' ↑',
                          desc: ' ↓'
                        }[header.column.getIsSorted() as string] ?? null}
                      </div>
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y divide-slate-50">
              {table.getRowModel().rows.length > 0 ? (
                table.getRowModel().rows.map((row) => {
                  const isSelected = selectedAttemptId === row.original.id;
                  return (
                    <tr
                      key={row.id}
                      onClick={() => setSelectedAttemptId(row.original.id)}
                      className={cn(
                        "hover:bg-slate-50/50 cursor-pointer transition-colors duration-150",
                        isSelected && "bg-blue-50/20 hover:bg-blue-50/30"
                      )}
                    >
                      {row.getVisibleCells().map((cell) => (
                        <td key={cell.id} className="px-4 py-3.5 align-middle">
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      ))}
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={columns.length} className="px-4 py-16 text-center text-slate-400 font-medium">
                    <Info className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    No matching transaction attempts found. Try adjusting filters or search query.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pagination Footer */}
      <div className="flex flex-col lg:flex-row items-center justify-between gap-4 border-t border-slate-50 pt-4">
        {/* Left info */}
        <span className="text-[12px] text-slate-400 font-medium">
          Showing <span className="text-slate-700 font-medium">{pageIndex * pagination.pageSize + 1}</span> to{' '}
          <span className="text-slate-700 font-medium">
            {Math.min((pageIndex + 1) * pagination.pageSize, filteredData.length)}
          </span>{' '}
          of <span className="text-slate-700 font-medium">{filteredData.length}</span> attempts
        </span>

        {/* Right page selectors */}
        <div className="flex flex-wrap items-center justify-center gap-3">
          {/* Controls */}
          <div className="flex flex-wrap items-center justify-center gap-1">
            <Button
              variant="outline"
              size="icon"
              disabled={!table.getCanPreviousPage()}
              onClick={() => table.previousPage()}
              className="w-8 h-8 rounded-lg border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-50"
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>

            {renderPaginationButtons()}

            <Button
              variant="outline"
              size="icon"
              disabled={!table.getCanNextPage()}
              onClick={() => table.nextPage()}
              className="w-8 h-8 rounded-lg border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-50"
            >
              <ChevronRight className="w-4 h-4" />
            </Button>
          </div>

          {/* Page Size Select */}
          <select
            value={pagination.pageSize}
            onChange={(e) => {
              setPagination((prev) => ({
                ...prev,
                pageSize: Number(e.target.value)
              }));
            }}
            className="h-8 border border-slate-200 hover:border-slate-300 rounded-lg px-2 text-xs font-medium text-slate-600 bg-white cursor-pointer focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            {[5, 10, 20, 50].map((size) => (
              <option key={size} value={size}>
                {size} / page
              </option>
            ))}
          </select>
        </div>
      </div>
    </Card>
  );
}
