export type DepositResolutionBucket =
  | 'user_did_not_complete_payment'
  | 'paid_provider_not_confirmed'
  | 'provider_confirmed_not_credited'
  | 'credited_app_stale'
  | 'unsafe_to_auto_credit'
  | 'healthy';

export interface AdminDepositSummary {
  total: number;
  checks: Record<DepositResolutionBucket, number | null>;
  instrumentation: Partial<Record<DepositResolutionBucket, boolean>>;
  classificationPending?: number;
}

export interface AdminDeposit {
  txId: string;
  userId: string;
  amount: number;
  grossAmount: number;
  creditedAmount: number | null;
  currency: string;
  status: string;
  credited: boolean;
  provider: string;
  txRef: string;
  flutterwaveTransactionId: number | string | null;
  providerStatus: string | null;
  providerAmount: number | null;
  providerCurrency: string | null;
  providerTxRef: string | null;
  resolutionBucket: DepositResolutionBucket;
  recommendedAction: string;
  failureReason: string | null;
  createdAt: unknown;
  updatedAt: unknown;
  verifiedAt: unknown;
  creditedAt: unknown;
  failedAt: unknown;
  lastProviderVerifiedAt: unknown;
  user: {
    userId: string;
    name: string | null;
    phone: string | null;
    role: string | null;
  };
  wallet: {
    userId: string;
    currency: string;
    availableBalance: number;
    totalDeposited: number;
    updatedAt: unknown;
  } | null;
  ledger?: {
    ledgerId: string;
    amount?: number;
    balanceBefore?: number | null;
    balanceAfter?: number | null;
    createdAt?: unknown;
  } | null;
}

export interface AdminDepositListResponse {
  deposits: AdminDeposit[];
  summary: AdminDepositSummary;
  pageInfo?: import('./operations').AdminOperationPageInfo;
}

export interface AdminDepositDetailResponse {
  deposit: AdminDeposit;
  verification?: {
    status: string;
    message: string | null;
  };
}

export const DEPOSIT_BUCKET_LABELS: Record<DepositResolutionBucket, string> = {
  user_did_not_complete_payment: 'User did not complete',
  paid_provider_not_confirmed: 'Paid, provider pending',
  provider_confirmed_not_credited: 'Confirmed, not credited',
  credited_app_stale: 'App balance stale',
  unsafe_to_auto_credit: 'Unsafe to credit',
  healthy: 'Credited normally',
};
