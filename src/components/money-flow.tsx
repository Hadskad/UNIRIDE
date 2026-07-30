'use client';

import React from 'react';
import { Card } from '@/components/ui/card';
import {
  Download,
  Wallet,
  Car,
  Gavel,
  User,
  Landmark,
  CheckCircle2,
  ChevronRight
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { AttemptType } from '@/data/mock-data';

interface MoneyFlowProps {
  selectedType: AttemptType | 'All';
  setSelectedType: (type: AttemptType | 'All') => void;
  className?: string;
}

interface FlowNode {
  type: AttemptType;
  label: string;
  count: string;
  icon: React.ComponentType<{ className?: string }>;
  color: 'blue' | 'red' | 'green';
  bgClass: string;
  iconClass: string;
  badgeClass: string;
}

export function MoneyFlow({ selectedType, setSelectedType, className }: MoneyFlowProps) {
  const nodes: FlowNode[] = [
    {
      type: 'Deposit',
      label: 'Deposit',
      count: '1,243',
      icon: Download,
      color: 'blue',
      bgClass: 'bg-blue-50/50 hover:bg-blue-50 border-blue-100 hover:border-blue-200',
      iconClass: 'bg-blue-500 text-white shadow-sm shadow-blue-100',
      badgeClass: 'bg-blue-100 text-blue-800'
    },
    {
      type: 'Wallet Credit',
      label: 'Wallet Credit',
      count: '1,201',
      icon: Wallet,
      color: 'blue',
      bgClass: 'bg-blue-50/50 hover:bg-blue-50 border-blue-100 hover:border-blue-200',
      iconClass: 'bg-blue-500 text-white shadow-sm shadow-blue-100',
      badgeClass: 'bg-blue-100 text-blue-800'
    },
    {
      type: 'Ride Payment',
      label: 'Ride Payment',
      count: '3,842',
      icon: Car,
      color: 'blue',
      bgClass: 'bg-blue-50/50 hover:bg-blue-50 border-blue-100 hover:border-blue-200',
      iconClass: 'bg-blue-500 text-white shadow-sm shadow-blue-100',
      badgeClass: 'bg-blue-100 text-blue-800'
    },
    {
      type: 'Penalty Charge',
      label: 'Penalty Charge',
      count: '412',
      icon: Gavel,
      color: 'red',
      bgClass: 'bg-rose-50/30 hover:bg-rose-50/60 border-rose-100/50 hover:border-rose-200',
      iconClass: 'bg-rose-500 text-white shadow-sm shadow-rose-100',
      badgeClass: 'bg-rose-100 text-rose-800'
    },
    {
      type: 'Driver Wallet',
      label: 'Driver Wallet',
      count: '2,103',
      icon: User,
      color: 'blue',
      bgClass: 'bg-blue-50/50 hover:bg-blue-50 border-blue-100 hover:border-blue-200',
      iconClass: 'bg-blue-500 text-white shadow-sm shadow-blue-100',
      badgeClass: 'bg-blue-100 text-blue-800'
    },
    {
      type: 'Withdrawal',
      label: 'Withdrawal',
      count: '1,156',
      icon: Landmark,
      color: 'blue',
      bgClass: 'bg-blue-50/50 hover:bg-blue-50 border-blue-100 hover:border-blue-200',
      iconClass: 'bg-blue-500 text-white shadow-sm shadow-blue-100',
      badgeClass: 'bg-blue-100 text-blue-800'
    },
    {
      type: 'Settlement',
      label: 'Settlement',
      count: '1,098',
      icon: CheckCircle2,
      color: 'green',
      bgClass: 'bg-emerald-50/50 hover:bg-emerald-50 border-emerald-100 hover:border-emerald-200',
      iconClass: 'bg-emerald-500 text-white shadow-sm shadow-emerald-100',
      badgeClass: 'bg-emerald-100 text-emerald-800'
    }
  ];

  return (
    <Card className={cn("p-4 sm:p-5 lg:p-6 bg-white border border-slate-100 shadow-sm mx-4 sm:mx-6 xl:mx-8 my-2 rounded-xl", className)}>
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between mb-6">
        <h2 className="text-base font-medium text-slate-800">End-to-End Money Flow</h2>
        <span className="text-xs text-slate-400 font-normal">Click node to filter table</span>
      </div>

      <div className="overflow-x-auto pb-2 md:pb-1">
        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 md:gap-2 select-none relative md:min-w-[920px]">
          {nodes.map((node, index) => {
            const Icon = node.icon;
            const isActive = selectedType === node.type;

            return (
              <React.Fragment key={node.type}>
                {/* Node Card */}
                <div
                  onClick={() => setSelectedType(isActive ? 'All' : node.type)}
                  className={cn(
                    "flex flex-col items-center p-3 rounded-2xl border min-w-[110px] cursor-pointer transition-all duration-300 relative group",
                    node.bgClass,
                    isActive
                      ? "ring-2 ring-blue-500 scale-[1.03] shadow-md border-blue-300 bg-white"
                      : "shadow-sm hover:scale-[1.02]"
                  )}
                >
                  {/* Icon */}
                  <div className={cn("w-10 h-10 rounded-full flex items-center justify-center mb-2 transition-transform group-hover:scale-105 duration-200", node.iconClass)}>
                    <Icon className="w-5 h-5" />
                  </div>

                  {/* Label */}
                  <span className={cn(
                    "text-xs font-medium mb-2 transition-colors",
                    node.color === 'blue' ? "text-slate-600 group-hover:text-blue-600" :
                    node.color === 'red' ? "text-slate-600 group-hover:text-rose-600" :
                    "text-slate-600 group-hover:text-emerald-600",
                    isActive && "text-slate-900"
                  )}>
                    {node.label}
                  </span>

                  {/* Badge */}
                  <span className={cn("text-[11px] font-medium px-2 py-0.5 rounded-full font-mono", node.badgeClass)}>
                    {node.count}
                  </span>
                </div>

                {/* Connecting Line */}
                {index < nodes.length - 1 && (
                  <div className="hidden md:flex items-center justify-center flex-1 mx-1">
                    <div className="h-[2px] border-t-2 border-dashed border-slate-100 w-full relative">
                      <ChevronRight className="w-4 h-4 text-slate-300 absolute -top-[7px] right-0 translate-x-1/2" />
                    </div>
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </Card>
  );
}
