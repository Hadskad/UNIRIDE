import { TransactionAttempt } from '@/data/mock-data';
import { formatTimestamp } from '@/lib/deposit-mapping';
import { AdminPayment, PAYMENT_BUCKET_LABELS } from '@/types/payments';

function paymentStatus(payment: AdminPayment): TransactionAttempt['status'] {
  if (
    payment.resolutionBucket === 'healthy' ||
    payment.resolutionBucket === 'possible_duplicate'
  ) {
    return 'Success';
  }
  if (
    payment.resolutionBucket === 'payment_not_completed' ||
    payment.resolutionBucket === 'debit_credit_mismatch' ||
    payment.resolutionBucket === 'payment_audit_mismatch'
  ) {
    return 'Failed';
  }
  return 'Pending';
}

export function mapPaymentToAttempt(
  payment: AdminPayment
): TransactionAttempt {
  const studentName = payment.student.name ?? payment.studentId ?? 'Unknown student';
  const driverName = payment.driver.name ?? payment.driverId ?? 'Unknown driver';
  const driverAmount = payment.driverAmount ?? 0;
  const commissionAmount = payment.commissionAmount ?? 0;
  const transactionTime =
    payment.transaction?.createdAt ?? payment.completedAt ?? payment.createdAt;

  return {
    operation: 'payments',
    id: payment.attemptId,
    time: formatTimestamp(payment.createdAt),
    type: 'Ride Payment',
    userOrDriver: `${studentName} / ${driverName}`,
    userType: 'Mixed',
    userName: studentName,
    driverName,
    userId: payment.studentId ?? undefined,
    driverId: payment.driverId ?? undefined,
    amount: payment.amount,
    driverAmount,
    commissionAmount,
    channel: 'UniRide wallet',
    status: paymentStatus(payment),
    finalState: PAYMENT_BUCKET_LABELS[payment.resolutionBucket],
    reference: payment.clientRequestId ?? payment.transactionId ?? payment.attemptId,
    linkedRecords: [
      payment.studentLedger?.ledgerId,
      payment.driverLedger?.ledgerId,
    ]
      .filter(Boolean)
      .join(', ') || '-',
    walletImpact:
      payment.transaction == null
        ? 'No committed wallet transfer'
        : `Student -NGN ${payment.amount.toLocaleString('en-NG')}; driver +NGN ${driverAmount.toLocaleString('en-NG')}`,
    notes: payment.failureMessage ?? payment.recommendedAction,
    resolutionBucket: payment.resolutionBucket,
    providerStatus: payment.status,
    recommendedAction: payment.recommendedAction,
    walletBalance: payment.studentWallet?.availableBalance,
    driverWalletBalance: payment.driverWallet?.availableBalance,
    clientRequestId: payment.clientRequestId ?? undefined,
    transactionId: payment.transactionId ?? payment.transaction?.txId,
    studentLedgerId: payment.studentLedger?.ledgerId,
    driverLedgerId: payment.driverLedger?.ledgerId,
    idempotencyId: payment.idempotency?.idempotencyId,
    ledgerId: payment.studentLedger?.ledgerId,
    failureCode: payment.failureCode ?? undefined,
    integrityChecks: [
      { label: 'Amount math', passed: payment.checks.amountMath },
      { label: 'Transaction record', passed: payment.checks.transaction },
      { label: 'Student debit', passed: payment.checks.studentDebit },
      { label: 'Driver credit', passed: payment.checks.driverCredit },
      { label: 'Idempotency record', passed: payment.checks.idempotency },
    ],
    lifecycle: [
      {
        name: 'Request received',
        timestamp: formatTimestamp(payment.receivedAt ?? payment.createdAt),
        completed: payment.receivedAt != null || payment.createdAt != null,
      },
      {
        name: 'Wallet PIN authorized',
        timestamp: formatTimestamp(payment.authorizedAt),
        completed: payment.authorizedAt != null || payment.transaction != null,
      },
      {
        name: 'Transfer committed',
        timestamp: formatTimestamp(transactionTime),
        completed: payment.transaction != null,
      },
      {
        name: 'Student debit recorded',
        timestamp: formatTimestamp(payment.studentLedger?.createdAt),
        completed: payment.studentLedger != null,
      },
      {
        name: 'Driver credit recorded',
        timestamp: formatTimestamp(payment.driverLedger?.createdAt),
        completed: payment.driverLedger != null,
      },
      {
        name: 'Idempotency recorded',
        timestamp: formatTimestamp(payment.completedAt),
        completed: payment.idempotency != null,
      },
    ],
  };
}
