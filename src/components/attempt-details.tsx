'use client';

import React from 'react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  X,
  User,
  Info,
  Calendar,
  Layers,
  ArrowRightLeft,
  FileText,
  CheckCircle2,
  Clock
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { TransactionAttempt, AttemptType, AttemptStatus } from '@/data/mock-data';

interface AttemptDetailsProps {
  attempt: TransactionAttempt | undefined;
  onClose?: () => void;
  className?: string;
}

export function AttemptDetails({ attempt, onClose, className }: AttemptDetailsProps) {
  if (!attempt) {
    return (
      <Card className={cn("p-6 sm:p-8 bg-white border border-slate-100 shadow-sm flex flex-col items-center justify-center text-center rounded-xl min-h-[400px] h-full", className)}>
        <div className="w-12 h-12 rounded-full bg-slate-50 border border-slate-100 flex items-center justify-center mb-4 text-slate-400">
          <Layers className="w-6 h-6 animate-pulse" />
        </div>
        <h3 className="text-base font-medium text-slate-700 mb-1">No Attempt Selected</h3>
        <p className="text-xs text-slate-400 font-normal max-w-[240px]">
          Select any transaction attempt from the ledger to view metadata, gateway lifecycles, and wallet impact logs.
        </p>
      </Card>
    );
  }

  // Define icon helper for type badge
  let TypeIcon = Info;
  let typeClass = 'bg-blue-50 text-blue-700 border-blue-100';
  if (attempt.type === 'Ride Payment') TypeIcon = ArrowRightLeft;
  else if (attempt.type === 'Penalty Charge') {
    TypeIcon = Info;
    typeClass = 'bg-rose-50 text-rose-700 border-rose-100';
  } else if (attempt.type === 'Withdrawal') {
    TypeIcon = ArrowRightLeft;
  } else if (attempt.type === 'Settlement') {
    TypeIcon = CheckCircle2;
    typeClass = 'bg-emerald-50 text-emerald-700 border-emerald-100';
  }

  // Define status badge helper
  let statusClass = 'bg-emerald-50 border-emerald-200 text-emerald-700';
  if (attempt.status === 'Pending') {
    statusClass = 'bg-amber-50 border-amber-200 text-amber-700';
  } else if (attempt.status === 'Failed') {
    statusClass = 'bg-rose-50 border-rose-200 text-rose-700';
  } else if (attempt.status === 'Reversed') {
    statusClass = 'bg-purple-50 border-purple-200 text-purple-700';
  }

  return (
    <Card className={cn("bg-white border border-slate-100 shadow-sm flex flex-col h-full rounded-xl overflow-hidden text-left font-sans", className)}>
      {/* Header */}
      <div className="flex items-center justify-between p-4 sm:p-5 border-b border-slate-50">
        <h2 className="text-base font-medium text-slate-800">Attempt Details</h2>
        {onClose && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-slate-50 text-slate-400 hover:text-slate-600"
          >
            <X className="w-4 h-4" />
          </Button>
        )}
      </div>

      {/* Details Scroll Area */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-6">
        {/* Key Info */}
        <div className="space-y-4">
          {/* Row: Attempt ID */}
          <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="font-normal text-slate-400">Attempt ID</span>
            <span className="font-medium text-slate-700 font-mono break-all sm:text-right">{attempt.id}</span>
          </div>

          {/* Row: Type */}
          <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="font-normal text-slate-400">Type</span>
            <div className={cn("inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-medium border self-start sm:self-auto", typeClass)}>
              <TypeIcon className="w-3 h-3" />
              <span>{attempt.type}</span>
            </div>
          </div>

          {/* Row: Amount */}
          <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="font-normal text-slate-400">Amount</span>
            <span className="font-medium text-slate-800 text-sm font-mono">
              ₦{attempt.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>

          {/* Row: Status */}
          <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="font-normal text-slate-400">Status</span>
            <Badge variant="outline" className={cn("text-[9px] font-medium px-1.5 py-0.5 rounded-md shadow-none self-start sm:self-auto", statusClass)}>
              {attempt.status}
            </Badge>
          </div>

          {/* Row: Final State */}
          <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="font-normal text-slate-400">Final State</span>
            <span className="font-medium text-slate-700 bg-slate-50 border border-slate-100 rounded-md px-2 py-0.5 text-[11px] self-start sm:self-auto">
              {attempt.finalState}
            </span>
          </div>

          {/* Row: User */}
          <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="font-normal text-slate-400">User</span>
            <span className="font-medium text-blue-500 cursor-pointer hover:underline break-words sm:text-right">
              {attempt.userName} {attempt.userId && `(${attempt.userId})`}
            </span>
          </div>

          {/* Row: Driver / Counterparty */}
          <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="font-normal text-slate-400">Driver / Counterparty</span>
            <span className="font-medium text-slate-700 break-words sm:text-right">
              {attempt.driverName ? `${attempt.driverName} (${attempt.driverId})` : '—'}
            </span>
          </div>

          {/* Row: Created At */}
          <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="font-normal text-slate-400">Created At</span>
            <span className="font-medium text-slate-700 flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-slate-400" />
              {attempt.time}
            </span>
          </div>

          {/* Row: Flutterwave Transaction ID */}
          {attempt.flutterwaveTxId && (
            <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between">
              <span className="font-normal text-slate-400">Flutterwave Transaction ID</span>
              <span className="font-medium text-slate-600 font-mono text-[11px] truncate max-w-full sm:max-w-[220px]" title={attempt.flutterwaveTxId}>
                {attempt.flutterwaveTxId}
              </span>
            </div>
          )}

          {/* Row: Tx_ref */}
          <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="font-normal text-slate-400">Tx_ref</span>
            <span className="font-medium text-slate-600 font-mono text-[11px] truncate max-w-full sm:max-w-[220px]" title={attempt.reference}>
              {attempt.reference}
            </span>
          </div>

          {/* Row: Wallet Impact */}
          {attempt.walletImpact && (
            <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between">
              <span className="font-normal text-slate-400">Wallet Impact</span>
              <span className="font-medium text-emerald-600 font-mono text-[11px]">
                {attempt.walletImpact}
              </span>
            </div>
          )}

          {/* Row: Notes */}
          {attempt.notes && (
            <div className="flex flex-col gap-1.5 pt-2 border-t border-slate-50 text-xs">
              <span className="font-normal text-slate-400 flex items-center gap-1">
                <FileText className="w-3.5 h-3.5" /> Notes
              </span>
              <p className="bg-slate-50 border border-slate-100 rounded-lg p-2.5 text-slate-600 leading-relaxed font-normal text-[11px]">
                {attempt.notes}
              </p>
            </div>
          )}
        </div>

        {/* Lifecycle Steps Vertical Timeline */}
        <div className="pt-4 border-t border-slate-50 space-y-4">
          <h3 className="text-xs font-medium text-slate-700">Lifecycle</h3>
          
          <div className="relative pl-6 space-y-5">
            {/* Vertical connector line */}
            <div className="absolute left-[7px] top-[8px] bottom-[8px] w-[2px] bg-slate-100" />

            {attempt.lifecycle.map((step, idx) => {
              const isDone = step.completed;
              return (
                <div key={idx} className="relative flex items-start justify-between text-xs group">
                  {/* Step dot */}
                  <div
                    className={cn(
                      "absolute -left-6 top-[2px] w-4 h-4 rounded-full flex items-center justify-center border-2 z-10 transition-colors",
                      isDone
                        ? "bg-emerald-500 border-emerald-500 text-white"
                        : "bg-white border-slate-200"
                    )}
                  >
                    {isDone && <CheckCircle2 className="w-3.5 h-3.5 text-white" />}
                  </div>

                  {/* Step label */}
                  <div className="flex flex-col text-left">
                    <span className={cn("font-medium text-slate-700", !isDone && "text-slate-400")}>
                      {step.name}
                    </span>
                  </div>

                  {/* Step time */}
                  <span className="text-[11px] text-slate-400 font-medium font-mono">
                    {step.timestamp !== '-' ? step.timestamp.split(' ').slice(3).join(' ') : '—'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </Card>
  );
}
