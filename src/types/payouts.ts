export type AdminPayoutStatus =
  | 'processing'
  | 'review_required'
  | 'successful'
  | 'failed'
  | 'reversed'
  | string;

export interface AdminPayoutAttempt {
  attemptId: string;
  provider: string | null;
  providerTransferId: string | null;
  providerReference: string | null;
  providerStatus: string | null;
  status: string | null;
  dispatchStatus: string | null;
  failureReason: string | null;
  reviewReason: string | null;
  sentAt: unknown;
  verifiedAt: unknown;
}

export interface AdminPayout {
  withdrawalId: string;
  driverId: string;
  amount: number;
  currency: string;
  feeAmount: number;
  netAmount: number;
  status: AdminPayoutStatus;
  bankName: string | null;
  accountNumberLast4: string | null;
  accountName: string | null;
  flutterwaveReference: string | null;
  flutterwaveStatus: string | null;
  failureReason: string | null;
  reviewReason: string | null;
  retryCount: number;
  createdAt: unknown;
  updatedAt: unknown;
  completedAt: unknown;
  reversedAt: unknown;
  activeAttempt: AdminPayoutAttempt | null;
}

export interface AdminPayoutListResponse {
  withdrawals: AdminPayout[];
}
