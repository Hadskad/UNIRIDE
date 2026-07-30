export type OperationKey = 'deposits' | 'payments';

export interface AdminOperationSummary {
  total: number;
  checks: Record<string, number | null>;
  instrumentation?: Record<string, boolean>;
  classificationPending?: number;
}

export interface AdminOperationPageInfo {
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface AdminOperationListOptions {
  limit?: number;
  cursor?: string | null;
  bucket?: string | null;
  search?: string | null;
  userId?: string | null;
  studentId?: string | null;
  driverId?: string | null;
  from?: string | null;
  to?: string | null;
}

export interface OperationLabels {
  title: string;
  description: string;
  searchPlaceholder: string;
  refreshTitle: string;
  attemptsTitle: string;
  idHeader: string;
  partyHeader: string;
  providerHeader: string;
  checkHeader: string;
  referenceHeader: string;
  emptyMessage: string;
  detailTitle: string;
  detailEmptyMessage: string;
  referenceLabel: string;
  actionLabel: string;
}
