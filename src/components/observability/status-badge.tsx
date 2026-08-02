import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { HealthStatus } from '@/types/observability';

const statusClass: Record<HealthStatus, string> = {
  healthy: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  operational: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  warning: 'bg-amber-50 text-amber-700 ring-amber-200',
  degraded: 'bg-rose-50 text-rose-700 ring-rose-200',
  unhealthy: 'bg-rose-50 text-rose-700 ring-rose-200',
  unknown: 'bg-slate-100 text-slate-600 ring-slate-200',
};

export function statusLabel(status: HealthStatus) {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function StatusBadge({ status, className }: { status: HealthStatus; className?: string }) {
  return <Badge className={cn('border-0 ring-1', statusClass[status], className)}>{statusLabel(status)}</Badge>;
}
