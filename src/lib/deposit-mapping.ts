import { TransactionAttempt } from '@/data/mock-data';
import { AdminDeposit, DEPOSIT_BUCKET_LABELS } from '@/types/deposits';

function asDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (value && typeof value === 'object') {
    const timestamp = value as {
      _seconds?: number;
      seconds?: number;
      _nanoseconds?: number;
      nanoseconds?: number;
    };
    const seconds = timestamp._seconds ?? timestamp.seconds;
    if (typeof seconds === 'number') {
      const nanos = timestamp._nanoseconds ?? timestamp.nanoseconds ?? 0;
      return new Date(seconds * 1000 + Math.floor(nanos / 1_000_000));
    }
  }
  return null;
}

export function formatTimestamp(value: unknown) {
  const date = asDate(value);
  return date
    ? date.toLocaleString('en-NG', {
        dateStyle: 'medium',
        timeStyle: 'medium',
      })
    : '-';
}

function attemptStatus(deposit: AdminDeposit): TransactionAttempt['status'] {
  if (deposit.credited && deposit.status === 'successful') return 'Success';
  if (
    deposit.status === 'failed' ||
    deposit.status === 'abandoned' ||
    deposit.status === 'review_required'
  ) {
    return 'Failed';
  }
  return 'Pending';
}

export function mapDepositToAttempt(
  deposit: AdminDeposit
): TransactionAttempt {
  const creditedAmount = deposit.creditedAmount ?? deposit.amount;
  const providerConfirmed = deposit.providerStatus === 'successful';
  const created = formatTimestamp(deposit.createdAt);
  const providerChecked = formatTimestamp(deposit.lastProviderVerifiedAt);
  const credited = formatTimestamp(deposit.creditedAt);

  return {
    operation: 'deposits',
    id: deposit.txId,
    time: created,
    type: 'Deposit',
    userOrDriver: deposit.user.name ?? deposit.userId,
    userType: 'Rider',
    userName: deposit.user.name ?? deposit.userId,
    userId: deposit.userId,
    amount: deposit.amount,
    channel: 'Flutterwave',
    status: attemptStatus(deposit),
    finalState: DEPOSIT_BUCKET_LABELS[deposit.resolutionBucket],
    reference: deposit.txRef,
    linkedRecords: deposit.ledger?.ledgerId ?? '-',
    flutterwaveTxId:
      deposit.flutterwaveTransactionId == null
        ? undefined
        : String(deposit.flutterwaveTransactionId),
    walletImpact: deposit.credited
      ? `NGN ${creditedAmount.toLocaleString()} credited`
      : 'No wallet credit',
    notes: deposit.failureReason ?? deposit.recommendedAction,
    resolutionBucket: deposit.resolutionBucket,
    providerStatus: deposit.providerStatus,
    recommendedAction: deposit.recommendedAction,
    walletBalance: deposit.wallet?.availableBalance,
    ledgerId: deposit.ledger?.ledgerId,
    lifecycle: [
      { name: 'Initiated', timestamp: created, completed: true },
      {
        name: 'Provider checked',
        timestamp: providerChecked,
        completed: deposit.lastProviderVerifiedAt != null,
      },
      {
        name: 'Provider confirmed',
        timestamp: providerConfirmed ? providerChecked : '-',
        completed: providerConfirmed,
      },
      {
        name: 'Wallet updated',
        timestamp: deposit.credited ? credited : '-',
        completed: deposit.credited,
      },
      {
        name: 'Ledger recorded',
        timestamp: deposit.ledger ? formatTimestamp(deposit.ledger.createdAt) : '-',
        completed: Boolean(deposit.ledger),
      },
    ],
  };
}
