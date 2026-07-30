'use client';

import { LogOut, RefreshCw, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { OperationKey, OperationLabels } from '@/types/operations';

interface HeaderProps {
  operation: OperationKey;
  labels: OperationLabels;
  onOperationChange: (operation: OperationKey) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  loading: boolean;
  adminEmail?: string | null;
  onRefresh: () => void;
  onSignOut: () => void;
}

export function Header({
  operation,
  labels,
  onOperationChange,
  searchQuery,
  setSearchQuery,
  loading,
  adminEmail,
  onRefresh,
  onSignOut,
}: HeaderProps) {
  return (
    <header className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(280px,0.8fr)_minmax(320px,1fr)_auto] xl:items-center py-5 px-4 sm:px-6 xl:px-8 bg-white border-b border-slate-200">
      <div className="min-w-0">
        <Select
          value={operation}
          onValueChange={(value) => onOperationChange(value as OperationKey)}
        >
          <SelectTrigger
            aria-label="Select operations view"
            className="h-auto border-0 bg-transparent p-0 text-2xl font-semibold text-slate-900 shadow-none focus-visible:ring-0"
          >
            <SelectValue>{labels.title}</SelectValue>
          </SelectTrigger>
          <SelectContent align="start" className="min-w-56">
            <SelectItem value="deposits">Deposit Operations</SelectItem>
            <SelectItem value="payments">Payment Operations</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-sm text-slate-500 mt-1">
          {labels.description}
        </p>
      </div>

      <div className="relative w-full">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
        <Input
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          placeholder={labels.searchPlaceholder}
          className="h-10 pl-10 bg-slate-50 border-slate-200"
        />
      </div>

      <div className="flex items-center gap-2 xl:justify-end">
        <span className="hidden 2xl:block text-xs text-slate-500 max-w-48 truncate">
          {adminEmail}
        </span>
        <Button
          variant="outline"
          onClick={onRefresh}
          disabled={loading}
          className="h-9"
          title={labels.refreshTitle}
        >
          <RefreshCw className={loading ? 'animate-spin' : ''} />
          Refresh
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={onSignOut}
          title="Sign out"
          aria-label="Sign out"
        >
          <LogOut />
        </Button>
      </div>
    </header>
  );
}
