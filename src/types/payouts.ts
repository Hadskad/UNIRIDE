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
  channel?: string | null;
  manualPayoutIntentId?: string | null;
  manualTransferReference?: string | null;
}

export interface AdminPayoutListResponse {
  withdrawals: AdminPayout[];
}
export interface ManualPayoutBankAccount {
  bankAccountId: string;
  bankName: string | null;
  bankCode: string | null;
  accountName: string | null;
  accountNumberLast4: string | null;
  isDefault: boolean;
  isVerified: boolean;
}

export interface PayoutBankOption {
  id: string | null;
  name: string;
  code: string;
}

export interface PayoutBankListResponse {
  banks: PayoutBankOption[];
}

export interface DriverBankAccountSaveResponse {
  account: ManualPayoutBankAccount;
}

export interface ManualPayoutCandidate {
  driverId: string;
  name: string | null;
  phone: string | null;
  plateNumber: string | null;
  wallet: {
    currency: string;
    availableBalance: number;
    pendingWithdrawalBalance: number;
  } | null;
  bankAccounts: ManualPayoutBankAccount[];
  activeIntentId: string | null;
  eligible: boolean;
  ineligibilityReasons: string[];
}

export interface ManualPayoutCandidatesResponse {
  drivers: ManualPayoutCandidate[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
}

export interface ManualPayoutIntent {
  intentId: string;
  driverId: string;
  bankAccountId: string;
  amount: number;
  currency: string;
  status: 'pending' | 'confirmed' | 'cancelled' | 'review_required' | string;
  bankName: string | null;
  bankCode: string | null;
  accountNumberLast4: string | null;
  accountName: string | null;
  withdrawalId: string | null;
  reviewReason: string | null;
  hasTransferReference: boolean;
  transferReference: string | null;
  createdAt: unknown;
  updatedAt: unknown;
  confirmedAt: unknown;
  cancelledAt: unknown;
}

export interface ManualPayoutDestination extends ManualPayoutBankAccount {
  accountNumber: string;
}

export interface ManualPayoutIntentResponse {
  intent: ManualPayoutIntent;
  destination: ManualPayoutDestination;
  idempotent?: boolean;
}

export interface ManualPayoutConfirmationResponse {
  intent: ManualPayoutIntent;
  withdrawal: Pick<
    AdminPayout,
    'withdrawalId' | 'driverId' | 'amount' | 'currency' | 'status'
  > | null;
  reviewRequired: boolean;
  idempotent: boolean;
}
