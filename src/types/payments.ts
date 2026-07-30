export type PaymentResolutionBucket =
  | 'payment_not_completed'
  | 'payment_outcome_unknown'
  | 'debit_credit_mismatch'
  | 'payment_audit_mismatch'
  | 'possible_duplicate'
  | 'healthy';

export interface AdminPaymentLedger {
  ledgerId: string;
  userId: string | null;
  transactionId: string | null;
  direction: string | null;
  type: string | null;
  amount: number;
  grossAmount: number | null;
  commissionAmount: number | null;
  balanceBefore: number | null;
  balanceAfter: number | null;
  createdAt: unknown;
}

export interface AdminPayment {
  attemptId: string;
  clientRequestId: string | null;
  studentId: string | null;
  driverId: string | null;
  amount: number;
  driverAmount: number | null;
  commissionAmount: number | null;
  currency: string;
  status: string;
  failureCode: string | null;
  failureMessage: string | null;
  transactionId: string | null;
  requestCount: number;
  idempotentRetryCount: number;
  createdAt: unknown;
  receivedAt: unknown;
  authorizedAt: unknown;
  completedAt: unknown;
  failedAt: unknown;
  lastReconciledAt: unknown;
  resolutionBucket: PaymentResolutionBucket;
  recommendedAction: string;
  legacy?: boolean;
  checks: {
    amountMath: boolean;
    transaction: boolean;
    studentDebit: boolean;
    driverCredit: boolean;
    idempotency: boolean;
  };
  transaction: {
    txId: string;
    createdAt: unknown;
  } | null;
  studentLedger: AdminPaymentLedger | null;
  driverLedger: AdminPaymentLedger | null;
  idempotency: {
    idempotencyId: string;
  } | null;
  student: {
    userId: string | null;
    name: string | null;
    phone: string | null;
  };
  driver: {
    userId: string | null;
    name: string | null;
    phone: string | null;
  };
  studentWallet: {
    availableBalance: number;
    updatedAt: unknown;
  } | null;
  driverWallet: {
    availableBalance: number;
    updatedAt: unknown;
  } | null;
}

export interface AdminPaymentListResponse {
  payments: AdminPayment[];
  summary: {
    total: number;
    checks: Record<PaymentResolutionBucket, number>;
    classificationPending?: number;
  };
  pageInfo?: import('./operations').AdminOperationPageInfo;
}

export interface AdminPaymentDetailResponse {
  payment: AdminPayment;
  reconciliation?: {
    status: string;
    message: string;
  };
}

export const PAYMENT_BUCKET_LABELS: Record<PaymentResolutionBucket, string> = {
  payment_not_completed: 'Payment not completed',
  payment_outcome_unknown: 'Outcome unknown',
  debit_credit_mismatch: 'Debit / credit mismatch',
  payment_audit_mismatch: 'Audit mismatch',
  possible_duplicate: 'Possible duplicate',
  healthy: 'Completed normally',
};
