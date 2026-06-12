'use client';

import React, { useEffect, useState } from 'react';
import {
  Calendar as CalendarIcon,
  Search,
  SlidersHorizontal,
  Download,
  PlayCircle,
  AlertTriangle
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { toast } from 'sonner';

interface HeaderProps {
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  simulateFailures: boolean;
  setSimulateFailures: (simulate: boolean) => void;
  onFilterClick?: () => void;
}

export function Header({
  searchQuery,
  setSearchQuery,
  simulateFailures,
  setSimulateFailures,
  onFilterClick
}: HeaderProps) {
  const [date, setDate] = useState<{ from: Date; to: Date } | undefined>({
    from: new Date('2025-05-12'),
    to: new Date('2025-05-18')
  });

  const [isReconciling, setIsReconciling] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [calendarMonths, setCalendarMonths] = useState(1);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 768px)');
    const syncCalendarMonths = () => setCalendarMonths(mediaQuery.matches ? 2 : 1);

    syncCalendarMonths();
    mediaQuery.addEventListener('change', syncCalendarMonths);

    return () => mediaQuery.removeEventListener('change', syncCalendarMonths);
  }, []);

  const handleRunReconciliation = () => {
    setIsReconciling(true);
    toast.info('Running financial reconciliation process...', {
      id: 'recon-toast',
      duration: 2000
    });

    setTimeout(() => {
      setIsReconciling(false);
      if (simulateFailures) {
        toast.error('Reconciliation failed: Gateway timeout while fetching partner records', {
          id: 'recon-toast',
          description: 'Access Bank and Flutterwave services are currently unresponsive. (Code: 504)',
          duration: 4000
        });
      } else {
        toast.success('Reconciliation completed successfully', {
          id: 'recon-toast',
          description: 'Processed 1,243 attempts. 4 minor mismatches flagged for review.',
          duration: 4000
        });
      }
    }, 1500);
  };

  const handleExport = () => {
    setIsExporting(true);
    toast.info('Generating export file...', {
      id: 'export-toast',
      duration: 1500
    });

    setTimeout(() => {
      setIsExporting(false);
      if (simulateFailures) {
        toast.error('Export failed: Document generation service unavailable', {
          id: 'export-toast',
          description: 'The reporting microservice returned a server error (Code: 500).',
          duration: 4000
        });
      } else {
        toast.success('Export successful', {
          id: 'export-toast',
          description: 'uniride_money_movement_ledger_20250518.csv downloaded.',
          duration: 4000
        });
      }
    }, 1200);
  };

  // Format date range string
  const formatDateRange = () => {
    if (!date?.from) return 'Select dates';
    if (!date?.to) {
      return date.from.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    }
    return `${date.from.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    })} – ${date.to.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    })}`;
  };

  return (
    <header className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(250px,0.9fr)_minmax(360px,1.2fr)_auto] xl:items-center py-5 sm:py-6 px-4 sm:px-6 xl:px-8 bg-white border-b border-slate-100 font-sans">
      {/* Title & Info */}
      <div className="flex flex-col text-left min-w-0">
        <h1 className="text-2xl sm:text-3xl xl:text-[2rem] leading-tight font-medium text-slate-800">Money Movement Admin</h1>
        <p className="text-sm sm:text-base text-slate-500 font-normal mt-1">Track every attempt and its final financial outcome</p>
      </div>

      {/* Date & Search */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[auto_minmax(0,1fr)] xl:min-w-[420px]">
        {/* Date Selector Popover */}
        <Popover>
          <PopoverTrigger
            render={
              <Button
                variant="outline"
                className="h-10 w-full sm:w-auto bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2 font-normal text-sm rounded-xl px-4"
              />
            }
          >
            <CalendarIcon className="w-4 h-4 text-slate-400" />
            <span className="truncate">{formatDateRange()}</span>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0 rounded-xl shadow-lg border border-slate-100" align="end">
            <Calendar
              mode="range"
              defaultMonth={date?.from}
              selected={{
                from: date?.from,
                to: date?.to
              }}
              onSelect={(val: any) => {
                if (val?.from && val?.to) {
                  setDate(val);
                  toast.success(`Loaded attempts for: ${val.from.toLocaleDateString()} to ${val.to.toLocaleDateString()}`);
                } else {
                  setDate(val);
                }
              }}
              numberOfMonths={calendarMonths}
            />
          </PopoverContent>
        </Popover>

        {/* Search */}
        <div className="relative w-full min-w-0">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by Attempt ID, User, Driver, tx_ref..."
            className="h-10 pl-10 pr-4 w-full bg-slate-50/50 hover:bg-slate-50 border-slate-200 hover:border-slate-300 focus:border-blue-500 focus:bg-white text-sm rounded-xl transition-all duration-150 text-slate-700 placeholder:text-slate-400 placeholder:font-normal"
          />
        </div>
      </div>

      {/* Actions */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center xl:justify-end">
        <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
        {/* Filters */}
        <Button
          variant="outline"
          onClick={onFilterClick}
          className="h-10 bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2 font-normal text-sm rounded-xl px-4"
        >
          <SlidersHorizontal className="w-4 h-4 text-slate-400" />
          Filters
        </Button>

        {/* Export */}
        <Button
          variant="outline"
          disabled={isExporting}
          onClick={handleExport}
          className="h-10 bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2 font-normal text-sm rounded-xl px-4"
        >
          <Download className="w-4 h-4 text-slate-400" />
          Export
        </Button>
        </div>

        {/* Run Reconciliation */}
        <Button
          onClick={handleRunReconciliation}
          disabled={isReconciling}
          className="h-10 bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-2 font-medium text-sm rounded-xl px-5 shadow-md shadow-blue-200 transition-all duration-150"
        >
          <PlayCircle className="w-4.5 h-4.5 text-white" />
          Run Reconciliation
        </Button>

        {/* Simulator Switch */}
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-rose-100 bg-rose-50/20 text-rose-700 select-none">
          <Switch
            checked={simulateFailures}
            onCheckedChange={(val) => {
              setSimulateFailures(val);
              if (val) {
                toast.warning('Failure Simulation Activated', {
                  description: 'Interactive admin actions will now simulate network failures.'
                });
              } else {
                toast.success('Simulation Deactivated', {
                  description: 'All interactive admin actions will complete successfully.'
                });
              }
            }}
            id="simulate-failures"
            className="data-[state=checked]:bg-rose-600"
          />
          <label htmlFor="simulate-failures" className="text-xs font-medium cursor-pointer whitespace-nowrap flex items-center gap-1">
            <AlertTriangle className="w-3 h-3 text-rose-500" />
            Simulate Failures
          </label>
        </div>
      </div>
    </header>
  );
}
