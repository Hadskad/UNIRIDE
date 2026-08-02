import { Skeleton } from '@/components/ui/skeleton';

export function ObservabilitySkeleton() {
  return <div className="space-y-5" aria-label="Loading observability data">{[1, 2, 3].map((row) => <Skeleton key={row} className="h-36 w-full rounded-xl" />)}</div>;
}
