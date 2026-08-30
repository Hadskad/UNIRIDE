export type DriverAccountRequestStatus = 'pending' | 'approved';
export type DriverAccountRequestFilter = DriverAccountRequestStatus | 'all';

export interface DriverAccountRequestReviewer {
  uid: string | null;
  email: string | null;
}

export interface DriverAccountRequestApprovalLease {
  operationId: string | null;
  startedAt: number | null;
  expiresAt: number | null;
}

export interface DriverAccountRequestApprovalFailure {
  code: string;
  at: number | null;
}

export interface AdminDriverAccountCreationRequest {
  requestId: string;
  uid: string;
  email: string | null;
  name: string | null;
  phone: string | null;
  plateNumber: string | null;
  status: DriverAccountRequestStatus;
  createdAt: number | null;
  updatedAt: number | null;
  approvedAt: number | null;
  approvedBy: DriverAccountRequestReviewer | null;
  approvalAttemptCount: number;
  approvalLease: DriverAccountRequestApprovalLease | null;
  lastApprovalFailure: DriverAccountRequestApprovalFailure | null;
}

export interface DriverAccountRequestListResponse {
  requests: AdminDriverAccountCreationRequest[];
  pageInfo: {
    hasMore: boolean;
    nextCursor: string | null;
  };
}

export interface DriverAccountRequestApprovalResponse {
  request: AdminDriverAccountCreationRequest;
  idempotent: boolean;
}
