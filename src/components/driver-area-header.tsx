'use client';

import { ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export type DriverAreaView = 'drivers' | 'accountRequests' | 'payouts';

const VIEW_CONTENT: Record<
  DriverAreaView,
  { title: string; description: string; href: string }
> = {
  drivers: {
    title: 'Drivers',
    description: 'Monitor accepted-ride cohorts and completion outcomes.',
    href: '/drivers',
  },
  payouts: {
    title: 'Payouts',
    description: 'Monitor driver withdrawals and provider payout outcomes.',
    href: '/payouts',
  },
  accountRequests: {
    title: 'Account Creation Requests',
    description: 'Review and approve new Keke Driver accounts.',
    href: '/driver-account-requests',
  },
};

interface DriverAreaHeaderProps {
  activeView: DriverAreaView;
  actions: ReactNode;
}

export function DriverAreaHeader({
  activeView,
  actions,
}: DriverAreaHeaderProps) {
  const router = useRouter();
  const content = VIEW_CONTENT[activeView];

  return (
    <header className="border-b border-slate-200 bg-white px-4 py-4 sm:px-6 xl:px-8">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <div className="min-w-0">
          <Select
            value={activeView}
            onValueChange={(value) => {
              if (!value || value === activeView) return;
              const nextView = value as DriverAreaView;
              const nextContent = VIEW_CONTENT[nextView];
              if (nextContent) router.push(nextContent.href);
            }}
          >
            <SelectTrigger
              aria-label="Select drivers view"
              className="h-auto border-0 bg-transparent p-0 text-xl font-semibold text-slate-900 shadow-none focus-visible:ring-0"
            >
              <SelectValue>{content.title}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start" className="min-w-48">
              <SelectItem value="drivers">Drivers</SelectItem>
              <SelectItem value="accountRequests">
                Account Creation Requests
              </SelectItem>
              <SelectItem value="payouts">Payouts</SelectItem>
            </SelectContent>
          </Select>
          <p className="mt-1 text-sm text-slate-500">{content.description}</p>
        </div>

        {actions}
      </div>
    </header>
  );
}
