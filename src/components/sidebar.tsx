'use client';

import React from 'react';
import {
  LayoutDashboard,
  ArrowUpDown,
  FileSpreadsheet,
  Wallet,
  Users,
  Car,
  FileCode,
  Activity,
  Settings,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useRouter } from 'next/navigation';

interface SidebarProps {
  className?: string;
  activeItem?: 'dashboard' | 'money-movement' | 'wallets' | 'drivers' | 'observability';
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}

const navItems = [
  { id: 'dashboard', name: 'Dashboard', icon: LayoutDashboard, href: '/dashboard' },
  { id: 'money-movement', name: 'Money Movement', icon: ArrowUpDown, href: '/' },
  { id: 'reconciliation', name: 'Reconciliation', icon: FileSpreadsheet, href: '#' },
  { id: 'wallets', name: 'Wallets', icon: Wallet, href: '/wallets' },
  { id: 'users', name: 'Users', icon: Users, href: '#' },
  { id: 'drivers', name: 'Drivers', icon: Car, href: '/drivers' },
  { id: 'audit-logs', name: 'Audit Logs', icon: FileCode, href: '#' },
  { id: 'observability', name: 'Observability', icon: Activity, href: '/observability' },
  { id: 'settings', name: 'Settings', icon: Settings, href: '#' },
];

export function Sidebar({
  className,
  activeItem = 'money-movement',
  expanded = true,
  onExpandedChange
}: SidebarProps) {
  const router = useRouter()
  return (
    <aside
      className={cn(
        "border-r border-slate-100 bg-white flex flex-col justify-between h-screen sticky top-0 font-sans select-none shrink-0 overflow-hidden transition-[width] duration-300 ease-out",
        expanded ? "w-64" : "w-[76px]",
        className
      )}
    >
      <div className="flex flex-col flex-1 py-6">
        {/* Logo */}
        <div
          className={cn(
            "flex mb-8 px-3",
            expanded ? "items-center justify-between" : "flex-col items-center gap-3"
          )}
        >
          <div className={cn("flex items-center gap-3 min-w-0", !expanded && "justify-center")}>
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center shadow-md shadow-blue-200 shrink-0">
              <span className="text-white font-medium text-lg">U</span>
            </div>
            {expanded && (
              <span className="text-xl font-medium text-slate-800 truncate">UniRide</span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onExpandedChange?.(!expanded)}
            aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-expanded={expanded}
            className="w-8 h-8 rounded-lg border border-slate-100 bg-white text-slate-500 hover:bg-slate-50 hover:text-slate-800 flex items-center justify-center transition-colors"
          >
            {expanded ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          </button>
        </div>

        {/* Navigation */}
        <nav className="flex-1 px-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = item.id === activeItem;
            return (
              <button
                key={item.name}
                onClick={() => router.push(item.href)}
                title={!expanded ? item.name : undefined}
                className={cn(
                  "flex items-center py-3 text-sm font-medium rounded-xl transition-all duration-200 w-full",
                  expanded ? "gap-3 px-4" : "justify-center px-0",
                  active
                    ? cn(
                        "bg-blue-50 text-blue-600 shadow-sm shadow-blue-50/50",
                        expanded && "border-l-4 border-blue-600 pl-3"
                      )
                    : "text-slate-500 hover:bg-slate-50 hover:text-slate-800"
                )}
                aria-current={active ? 'page' : undefined}
              >
                <Icon className={cn("w-5 h-5 shrink-0", active ? "text-blue-600" : "text-slate-400")} />
                {expanded && <span className="truncate">{item.name}</span>}
              </button>
            );
          })}
        </nav>
      </div>

      {/* User profile footer */}
      <div className={cn("border-t border-slate-50", expanded ? "p-4" : "p-3")}>
        <div
          className={cn(
            "flex items-center rounded-xl hover:bg-slate-50 cursor-pointer transition-all duration-200",
            expanded ? "justify-between p-2" : "justify-center p-1.5"
          )}
          title={!expanded ? 'Finance Admin' : undefined}
        >
          <div className={cn("flex items-center min-w-0", expanded && "gap-3")}>
            <div className="w-10 h-10 rounded-full bg-blue-600 flex items-center justify-center text-white font-medium shadow-sm shrink-0">
              FA
            </div>
            {expanded && (
              <div className="flex flex-col text-left min-w-0">
                <span className="text-sm font-medium text-slate-800">Finance Admin</span>
                <span className="text-xs text-slate-400 font-normal truncate max-w-[130px]">finance@uniride.com</span>
              </div>
            )}
          </div>
          {expanded && <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />}
        </div>
      </div>
    </aside>
  );
}
