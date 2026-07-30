export interface DriverEfficiencyMetrics {
  accepted: number;
  completed: number;
  completionRate: number | null;
  driverCancellations: number;
}

export interface AdminDriverEfficiencyRow {
  driverId: string;
  name: string | null;
  phone: string | null;
  plateNumber: string | null;
  metrics: DriverEfficiencyMetrics;
}

export interface AdminDriverEfficiencySummary extends DriverEfficiencyMetrics {
  trackingCompleteFrom: number | null;
}

export interface AdminDriverEfficiencyResponse {
  range: {
    from: number;
    to: number;
    cohort: 'accepted_at';
  };
  summary: AdminDriverEfficiencySummary;
  drivers: AdminDriverEfficiencyRow[];
  pageInfo: {
    hasMore: boolean;
    nextCursor: string | null;
  };
}

export interface AdminDriverEfficiencyOptions {
  from: number;
  to: number;
  limit?: number;
  cursor?: string | null;
}
