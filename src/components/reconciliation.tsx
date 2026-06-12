'use client';

import React from 'react';
import { Card } from '@/components/ui/card';
import { AlertTriangle, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

interface ReconciliationProps {
  simulateFailures: boolean;
  className?: string;
}

export function Reconciliation({ simulateFailures, className }: ReconciliationProps) {
  const handleViewDetails = (e: React.MouseEvent) => {
    e.preventDefault();
    if (simulateFailures) {
      toast.error('Could not load mismatch report details', {
        description: 'Server error: Document database failed to compile the mismatch delta. (Code 500)',
        duration: 4000
      });
    } else {
      toast.info('Mismatch Report Loaded', {
        description: 'Mismatched transactions: ATT-20250518-0007 and ATT-20250518-0006 are pending sync.',
        duration: 5000
      });
    }
  };

  const stats = [
    {
      label: 'Successful Deposits',
      amount: '₦6,250,000.00',
      attempts: '128 attempts',
      bgClass: 'bg-blue-50/50 border-blue-100 text-blue-700'
    },
    {
      label: 'Credited Wallet Deposits',
      amount: '₦6,150,000.00',
      attempts: '124 attempts',
      bgClass: 'bg-emerald-50/50 border-emerald-100 text-emerald-700'
    },
    {
      label: 'Successful Withdrawals',
      amount: '₦9,800,000.00',
      attempts: '85 attempts',
      bgClass: 'bg-blue-50/50 border-blue-100 text-blue-700'
    },
    {
      label: 'Settled Withdrawals',
      amount: '₦9,500,000.00',
      attempts: '78 attempts',
      bgClass: 'bg-emerald-50/50 border-emerald-100 text-emerald-700'
    }
  ];

  return (
    <Card className={cn("p-4 sm:p-5 lg:p-6 bg-white border border-slate-100 shadow-sm flex flex-col rounded-xl text-left font-sans", className)}>
      <h2 className="text-base font-medium text-slate-800 mb-4">Daily Reconciliation <span className="text-slate-400 font-normal">(May 18, 2025)</span></h2>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
        {stats.map((stat, idx) => (
          <div key={idx} className="p-3 sm:p-4 border border-slate-100 rounded-xl flex flex-col justify-between min-h-[112px] bg-slate-50/30">
            <span className={cn("text-[11px] font-medium px-2 py-0.5 rounded-md self-start border", stat.bgClass)}>
              {stat.label}
            </span>
            <div className="flex flex-col mt-4 min-w-0">
              <span className="text-sm sm:text-base font-medium text-slate-800 font-mono break-words">{stat.amount}</span>
              <span className="text-[11px] text-slate-400 font-normal">{stat.attempts}</span>
            </div>
          </div>
        ))}

        {/* Mismatch Box */}
        <div className="p-3 sm:p-4 border border-rose-100 bg-rose-50/30 rounded-xl flex items-start gap-3 min-h-[112px] relative group">
          <div className="w-8 h-8 rounded-full bg-rose-50 border border-rose-100 flex items-center justify-center text-rose-600 shrink-0">
            <AlertTriangle className="w-4.5 h-4.5 animate-bounce" />
          </div>
          <div className="flex flex-col flex-1 text-left min-w-0">
            <span className="text-xs font-medium text-rose-800">Mismatch detected</span>
            <span className="text-[11px] text-rose-600 font-normal line-clamp-2 mt-1">2 successful deposits not yet credited</span>
            <button
              onClick={handleViewDetails}
              className="text-[11px] font-medium text-rose-800 hover:text-rose-950 underline flex items-center mt-auto pt-3 select-none"
            >
              View details
              <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
            </button>
          </div>
        </div>
      </div>
    </Card>
  );
}
