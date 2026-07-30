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
import {
  AdminDriverEfficiencyOptions,
  AdminDriverEfficiencyResponse,
} from '@/types/drivers';
import { AdminPayoutListResponse } from '@/types/payouts';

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
