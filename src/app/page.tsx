'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Sidebar } from '@/components/sidebar';
import { Header } from '@/components/header';
import { MetricCards } from '@/components/metric-cards';
import { MoneyFlow } from '@/components/money-flow';
import { AttemptsLedger } from '@/components/attempts-ledger';
import { AttemptDetails } from '@/components/attempt-details';
import { Reconciliation } from '@/components/reconciliation';
import { BalancesCoverage } from '@/components/balances-coverage';
import { allMockAttempts, AttemptType } from '@/data/mock-data';

export default function DashboardPage() {
  // Global filter / selection states
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState<AttemptType | 'All'>('All');
  const [selectedAttemptId, setSelectedAttemptId] = useState('ATT-20250518-0012'); // Pre-select first attempt from design image
  const [simulateFailures, setSimulateFailures] = useState(false);
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(false);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    const syncSidebarToViewport = () => setIsSidebarExpanded(mediaQuery.matches);

    syncSidebarToViewport();
    mediaQuery.addEventListener('change', syncSidebarToViewport);

    return () => mediaQuery.removeEventListener('change', syncSidebarToViewport);
  }, []);

  // Retrieve selected attempt data
  const selectedAttempt = useMemo(() => {
    return allMockAttempts.find((att) => att.id === selectedAttemptId);
  }, [selectedAttemptId]);

  return (
    <div className="flex min-h-screen bg-slate-50/30 text-slate-800 antialiased font-sans">
      {/* Collapsible Left Sidebar */}
      <Sidebar
        expanded={isSidebarExpanded}
        onExpandedChange={setIsSidebarExpanded}
      />

      {/* Main Content Space */}
      <div className="flex-1 flex flex-col min-w-0 overflow-x-hidden">
        {/* Header */}
        <Header
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          simulateFailures={simulateFailures}
          setSimulateFailures={setSimulateFailures}
        />

        {/* Dash Content */}
        <main className="flex-1 py-4 space-y-4">
          {/* Top Cards Grid */}
          <MetricCards />

          {/* Money Flow Diagram */}
          <MoneyFlow
            selectedType={selectedType}
            setSelectedType={setSelectedType}
          />

          {/* Ledger Table and Details Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 px-4 sm:px-6 xl:px-8 py-2">
            {/* Table (Ledger) */}
            <div className={selectedAttempt ? "lg:col-span-7 2xl:col-span-8 flex flex-col min-w-0" : "lg:col-span-12 flex flex-col min-w-0"}>
              <AttemptsLedger
                attempts={allMockAttempts}
                searchQuery={searchQuery}
                selectedType={selectedType}
                setSelectedType={setSelectedType}
                selectedAttemptId={selectedAttemptId}
                setSelectedAttemptId={setSelectedAttemptId}
                simulateFailures={simulateFailures}
              />
            </div>

            {/* Selected Details Side Drawer */}
            {selectedAttempt && (
              <div className="lg:col-span-5 2xl:col-span-4 h-full min-w-0">
                <div className="lg:sticky lg:top-24 lg:h-[calc(100vh-7rem)]">
                  <AttemptDetails
                    attempt={selectedAttempt}
                    onClose={() => setSelectedAttemptId('')}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Bottom Row: Reconciliation & Reserves */}
          <div className="grid grid-cols-1 2xl:grid-cols-2 gap-5 sm:gap-6 px-4 sm:px-6 xl:px-8 py-2 pb-8">
            <Reconciliation simulateFailures={simulateFailures} />
            <BalancesCoverage />
          </div>
        </main>
      </div>
    </div>
  );
}
