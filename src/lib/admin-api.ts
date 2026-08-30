import { User } from 'firebase/auth';
import {
  AdminDepositDetailResponse,
  AdminDepositListResponse,
} from '@/types/deposits';
import {
  AdminPaymentDetailResponse,
  AdminPaymentListResponse,
} from '@/types/payments';
import { AdminOperationListOptions } from '@/types/operations';
import { AdminWalletFinancialSummaryResponse } from '@/types/wallets';
import {
  AdminSharedScheduledMetricsOptions,
  AdminSharedScheduledMetricsResponse,
} from '@/types/shared-scheduled-metrics';
import {
  AdminDriverEfficiencyOptions,
  AdminDriverEfficiencyResponse,
} from '@/types/drivers';
import {
  AdminPayoutDetailResponse,
  AdminPayoutListResponse,
  AdminPayoutReturnFundsResponse,
  DriverBankAccountSaveResponse,
  ManualPayoutCandidatesResponse,
  PayoutBankListResponse,
  ManualPayoutConfirmationResponse,
  ManualPayoutIntentResponse,
} from '@/types/payouts';
import { DeepHealthResponse } from '@/types/observability';

function apiBaseUrl() {
  const value = process.env.NEXT_PUBLIC_UNIRIDE_API_BASE_URL?.trim();
  if (!value) {
    throw new Error('NEXT_PUBLIC_UNIRIDE_API_BASE_URL is not configured.');
  }
  return value.replace(/\/+$/, '');
}

async function authorizedRequest<T>(
  user: User,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const token = await user.getIdToken();
  const response = await fetch(`${apiBaseUrl()}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });

  const body = (await response.json().catch(() => ({}))) as {
    error?: string;
  };
  if (!response.ok) {
    throw new Error(body.error || `Request failed with status ${response.status}.`);
  }
  return body as T;
}

function operationListQuery(
  optionsOrLimit: AdminOperationListOptions | number
) {
  const options =
    typeof optionsOrLimit === 'number'
      ? { limit: optionsOrLimit }
      : optionsOrLimit;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(options)) {
    if (value != null && value !== '') query.set(key, String(value));
  }
  return query.toString();
}

export function getAdminWalletFinancialSummary(user: User) {
  return authorizedRequest<AdminWalletFinancialSummaryResponse>(
    user,
    '/admin/wallet-summary'
  );
}

export async function getDeepHealth(user: User, signal?: AbortSignal): Promise<DeepHealthResponse> {
  const token = await user.getIdToken();
  const response = await fetch(`${apiBaseUrl()}/health/deep`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  });

  const body = await response.json().catch(() => null);
  if (!body) {
    // Only throw when there's truly no JSON to work with (network error, non-JSON response).
    throw new Error(`Request failed with status ${response.status}.`);
  }
  return body as DeepHealthResponse;
}

export function getAdminSharedScheduledMetrics(
  user: User,
  options: AdminSharedScheduledMetricsOptions,
  signal?: AbortSignal
) {
  const query = new URLSearchParams({
    from: String(options.from),
    to: String(options.to),
    routeOffset: String(options.routeOffset ?? 0),
    routeLimit: String(options.routeLimit ?? 50),
  });
  return authorizedRequest<AdminSharedScheduledMetricsResponse>(
    user,
    `/admin/shared-scheduled-metrics?${query.toString()}`,
    { signal }
  );
}
export function listAdminDeposits(
  user: User,
  options: AdminOperationListOptions | number = { limit: 50 }
) {
  return authorizedRequest<AdminDepositListResponse>(
    user,
    `/admin/deposits?${operationListQuery(options)}`
  );
}

export function getAdminDeposit(user: User, txId: string) {
  return authorizedRequest<AdminDepositDetailResponse>(
    user,
    `/admin/deposits/${encodeURIComponent(txId)}`
  );
}

export function reverifyAdminDeposit(user: User, txId: string) {
  return authorizedRequest<AdminDepositDetailResponse>(
    user,
    `/admin/deposits/${encodeURIComponent(txId)}/reverify`,
    { method: 'POST' }
  );
}

export function listAdminPayments(
  user: User,
  options: AdminOperationListOptions | number = { limit: 50 }
) {
  return authorizedRequest<AdminPaymentListResponse>(
    user,
    `/admin/payments?${operationListQuery(options)}`
  );
}

export function getAdminPayment(user: User, paymentId: string) {
  return authorizedRequest<AdminPaymentDetailResponse>(
    user,
    `/admin/payments/${encodeURIComponent(paymentId)}`
  );
}

export function reconcileAdminPayment(user: User, paymentId: string) {
  return authorizedRequest<AdminPaymentDetailResponse>(
    user,
    `/admin/payments/${encodeURIComponent(paymentId)}/reconcile`,
    { method: 'POST' }
  );
}

export function listAdminDriverEfficiency(
  user: User,
  options: AdminDriverEfficiencyOptions
) {
  const query = new URLSearchParams();
  query.set('from', String(options.from));
  query.set('to', String(options.to));
  query.set('limit', String(options.limit ?? 50));
  if (options.cursor) query.set('cursor', options.cursor);
  return authorizedRequest<AdminDriverEfficiencyResponse>(
    user,
    `/admin/driver-efficiency?${query.toString()}`
  );
}

export function listAdminPayouts(
  user: User,
  options: { limit?: number; status?: string | null } = {}
) {
  const query = new URLSearchParams();
  query.set('limit', String(options.limit ?? 50));
  if (options.status) query.set('status', options.status);
  return authorizedRequest<AdminPayoutListResponse>(
    user,
    `/admin/withdrawals?${query.toString()}`
  );
}

export function getAdminPayout(user: User, withdrawalId: string) {
  return authorizedRequest<AdminPayoutDetailResponse>(
    user,
    `/admin/withdrawals/${encodeURIComponent(withdrawalId)}`
  );
}

export function returnAdminWithdrawalFunds(user: User, withdrawalId: string) {
  return authorizedRequest<AdminPayoutReturnFundsResponse>(
    user,
    `/admin/withdrawals/${encodeURIComponent(withdrawalId)}/return-funds`,
    {
      method: 'POST',
      body: JSON.stringify({
        reason: 'Funds returned from admin console after review.',
        failureReason: 'Withdrawal failed and funds were returned to wallet.',
      }),
    }
  );
}

export function listManualPayoutCandidates(
  user: User,
  options: { limit?: number; cursor?: string | null } = {}
) {
  const query = new URLSearchParams();
  query.set('limit', String(options.limit ?? 25));
  if (options.cursor) query.set('cursor', options.cursor);
  return authorizedRequest<ManualPayoutCandidatesResponse>(
    user,
    `/admin/manual-payout-candidates?${query.toString()}`
  );
}

export function listPayoutBanks(user: User) {
  return authorizedRequest<PayoutBankListResponse>(user, '/admin/payout-banks');
}

export function saveDriverBankAccount(
  user: User,
  driverId: string,
  input: { bankAccountId?: string; bankCode: string; accountNumber: string }
) {
  return authorizedRequest<DriverBankAccountSaveResponse>(
    user,
    `/admin/drivers/${encodeURIComponent(driverId)}/bank-account`,
    { method: 'POST', body: JSON.stringify(input) }
  );
}

export function startManualPayout(
  user: User,
  input: { driverId: string; bankAccountId: string; clientRequestId: string }
) {
  return authorizedRequest<ManualPayoutIntentResponse>(
    user,
    '/admin/manual-payout-intents',
    { method: 'POST', body: JSON.stringify(input) }
  );
}

export function getManualPayout(user: User, intentId: string) {
  return authorizedRequest<ManualPayoutIntentResponse>(
    user,
    `/admin/manual-payout-intents/${encodeURIComponent(intentId)}`
  );
}

export function confirmManualPayout(
  user: User,
  intentId: string,
  transferReference: string
) {
  return authorizedRequest<ManualPayoutConfirmationResponse>(
    user,
    `/admin/manual-payout-intents/${encodeURIComponent(intentId)}/confirm`,
    { method: 'POST', body: JSON.stringify({ transferReference }) }
  );
}

export function cancelManualPayout(
  user: User,
  intentId: string,
  reason: string
) {
  return authorizedRequest<{ intent: ManualPayoutIntentResponse['intent']; idempotent: boolean }>(
    user,
    `/admin/manual-payout-intents/${encodeURIComponent(intentId)}/cancel`,
    {
      method: 'POST',
      body: JSON.stringify({ noTransferMade: true, reason }),
    }
  );
}
