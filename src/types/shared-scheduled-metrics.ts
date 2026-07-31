export interface SharedScheduledMetricsSummary {
  totalRideRequests: number;
  served: number;
  grouped: number;
  groupingFailures: number;
  batchFullErrors: number;
  notGrouped: number;
  trackingCompleteFrom: number;
  coverageComplete: boolean;
  calculatedAt: number;
}

export interface SharedScheduledMetricsRange {
  from: number;
  to: number;
  effectiveFrom: number;
  cohort: 'attempted_at';
}

export interface AdminSharedScheduledMetricsResponse {
  range: SharedScheduledMetricsRange;
  summary: SharedScheduledMetricsSummary;
  demandByRoute: SharedScheduledDemandByRouteRow[];
  demandByTime: SharedScheduledDemandByTimeRow[];
  unattributedRequestCount: number;
  routePage: SharedScheduledRoutePage;
}

export interface AdminSharedScheduledMetricsOptions {
  from: number;
  to: number;
  routeOffset?: number;
  routeLimit?: number;
}

export interface SharedScheduledDemandByRouteRow {
  weekday: number;
  slotMinutes: number;
  pickupId: string;
  pickupName: string;
  destinationId: string;
  destinationName: string;
  requested: number;
  grouped: number;
  assigningDriver: number;
  driverAssigned: number;
  notGrouped: number;
}

export interface SharedScheduledDemandByTimeRow {
  weekday: number;
  slotMinutes: number;
  requested: number;
  served: number;
  batchFull: number;
}

export interface SharedScheduledRoutePage {
  offset: number;
  limit: number;
  totalRows: number;
  hasPrevious: boolean;
  hasNext: boolean;
}
