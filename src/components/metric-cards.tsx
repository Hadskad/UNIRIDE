'use client';

import React from 'react';
import { Card } from '@/components/ui/card';
import {
  TrendingUp,
  TrendingDown,
  Clock,
  AlertCircle,
  Wallet,
  Coins
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface MetricCardsProps {
  className?: string;
}

export function MetricCards({ className }: MetricCardsProps) {
  const cards = [
    {
      title: 'Total Inflows',
      value: '₦25,430,600.00',
      change: '12.4%',
      changeType: 'up',
      changeText: 'vs previous 7 days',
      icon: TrendingUp,
      iconClass: 'bg-emerald-50 text-emerald-600 border border-emerald-100',
      changeClass: 'text-emerald-600 bg-emerald-50/50'
    },
    {
      title: 'Total Outflows',
      value: '₦17,892,350.00',
      change: '8.7%',
      changeType: 'up',
      changeText: 'vs previous 7 days',
      icon: TrendingDown,
      iconClass: 'bg-rose-50 text-rose-600 border border-rose-100',
      changeClass: 'text-emerald-600 bg-emerald-50/50' // Wait, in image it shows green arrow up, meaning outflow increased by 8.7%.
    },
    {
      title: 'Pending Attempts',
      value: '38',
      changeText: 'Across all attempt types',
      icon: Clock,
      iconClass: 'bg-amber-50 text-amber-600 border border-amber-100'
    },
    {
      title: 'Failed Attempts',
      value: '22',
      changeText: 'Needs attention',
      icon: AlertCircle,
      iconClass: 'bg-rose-50 text-rose-600 border border-rose-100',
      textClass: 'text-rose-600 font-medium'
    },
    {
      title: 'Wallet Liability',
      value: '₦12,845,200.00',
      changeText: 'To users & drivers',
      icon: Wallet,
      iconClass: 'bg-blue-50 text-blue-600 border border-blue-100'
    },
    {
      title: 'Net Collected Funds',
      value: '₦7,538,250.00',
      changeText: 'Inflows – Outflows',
      icon: Coins,
      iconClass: 'bg-teal-50 text-teal-600 border border-teal-100'
    }
  ];

  return (
    <div className={cn("grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 px-4 sm:px-6 xl:px-8 py-2", className)}>
      {cards.map((card, idx) => {
        const Icon = card.icon;
        return (
          <Card key={idx} className="p-4 bg-white border border-slate-100 shadow-sm hover:shadow-md hover:border-slate-200 transition-all duration-200 rounded-xl flex flex-col justify-between min-h-[125px] group">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-medium text-slate-400 group-hover:text-slate-600 transition-colors">{card.title}</span>
              <div className={cn("w-7 h-7 rounded-lg flex items-center justify-center transition-transform group-hover:scale-105 duration-200", card.iconClass)}>
                <Icon className="w-4 h-4" />
              </div>
            </div>

            <div className="flex flex-col items-start gap-1">
              <span className="text-base 2xl:text-lg font-medium text-slate-800 font-mono break-words">{card.value}</span>
              <div className="flex items-center gap-1.5 text-xs text-slate-400 font-medium">
                {card.change && (
                  <span className={cn("px-1.5 py-0.5 rounded-md font-medium text-[10px] flex items-center gap-0.5", card.changeClass)}>
                    {card.changeType === 'up' ? '↑' : '↓'} {card.change}
                  </span>
                )}
                <span className={cn(card.textClass)}>{card.changeText}</span>
              </div>
            </div>
          </Card>
        );
      })}
    </div>
  );
}
