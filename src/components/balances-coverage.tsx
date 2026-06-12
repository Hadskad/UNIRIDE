'use client';

import React from 'react';
import { Card } from '@/components/ui/card';
import { ShieldCheck, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';

interface BalancesCoverageProps {
  className?: string;
}

export function BalancesCoverage({ className }: BalancesCoverageProps) {
  const balances = [
    {
      label: 'Total Wallet Balances',
      amount: '₦12,845,200.00',
      desc: 'Across all user wallets'
    },
    {
      label: 'Driver Wallet Balances',
      amount: '₦7,210,450.00',
      desc: 'Across all driver wallets'
    },
    {
      label: 'Collected Funds',
      amount: '₦7,538,250.00',
      desc: 'Net collected MTD'
    },
    {
      label: 'Settlement Balance',
      amount: '₦9,862,730.00',
      desc: 'Available for settlement'
    }
  ];

  return (
    <Card className={cn("p-4 sm:p-5 lg:p-6 bg-white border border-slate-100 shadow-sm flex flex-col rounded-xl text-left font-sans", className)}>
      <h2 className="text-base font-medium text-slate-800 mb-4">Balances & Coverage</h2>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
        {balances.map((bal, idx) => (
          <div key={idx} className="p-3 sm:p-4 border border-slate-100 rounded-xl flex flex-col justify-between min-h-[112px] bg-slate-50/30">
            <span className="text-[11px] font-medium text-slate-400">
              {bal.label}
            </span>
            <div className="flex flex-col mt-4 min-w-0">
              <span className="text-sm sm:text-base font-medium text-slate-800 font-mono break-words">{bal.amount}</span>
              <span className="text-[11px] text-slate-400 font-normal">{bal.desc}</span>
            </div>
          </div>
        ))}

        {/* Coverage Badge Box */}
        <div className="p-3 sm:p-4 border border-emerald-100 bg-emerald-50/20 rounded-xl flex items-start gap-3 min-h-[112px]">
          <div className="w-8 h-8 rounded-full bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600 shrink-0">
            <ShieldCheck className="w-4.5 h-4.5" />
          </div>
          <div className="flex flex-col text-left min-w-0">
            <div className="flex items-center gap-1">
              <span className="text-xs font-medium text-emerald-800">Coverage Status</span>
              <Sparkles className="w-3 h-3 text-emerald-500 animate-pulse" />
            </div>
            <span className="text-[11px] font-medium text-emerald-700 bg-emerald-100/60 border border-emerald-200/50 rounded-md px-1.5 py-0.5 mt-2 self-start select-none">
              Fully Covered
            </span>
            <span className="text-[11px] text-emerald-600 font-normal mt-2 leading-normal line-clamp-2">
              Liabilities are 1.28x covered. Great job! Keep it up.
            </span>
          </div>
        </div>
      </div>
    </Card>
  );
}
