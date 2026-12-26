const money = require('../money');
const { buildAccountingPosting } = require('../walletStore');

function indexPaymentOperations({ expectedPayments, actualRows }) {
  const findings = [];
  const expectedByRequest = new Map(expectedPayments.map((payment) => [payment.clientRequestId, payment]));
  if (expectedByRequest.size !== expectedPayments.length) {
    findings.push('expected-payment manifest contains duplicate request IDs.');
  }
  const actualByRequest = new Map();
  for (const row of actualRows) {
    const requestId = row.operation?.clientRequestId;
    if (!expectedByRequest.has(requestId)) findings.push(`${row.id}: unexpected payment operation.`);
    if (actualByRequest.has(requestId)) findings.push(`${row.id}: duplicate clientRequestId.`);
    actualByRequest.set(requestId, row);
  }
  for (const requestId of expectedByRequest.keys()) {
    if (!actualByRequest.has(requestId)) findings.push(`${requestId}: missing payment operation.`);
  }
  const transactionIds = new Set();
  for (const row of actualByRequest.values()) {
    const transactionId = row.operation?.transactionId;
    if (!transactionId || transactionIds.has(transactionId)) {
      findings.push(`${row.id}: missing or duplicate transactionId.`);
    } else {
      transactionIds.add(transactionId);
    }
  }
  return { actualByRequest, expectedByRequest, findings, transactionIds };
}

function validateSuccessfulOperation({ operation, expectedPayment, transactionId }) {
  const findings = [];
  for (const [field, wanted] of Object.entries({
    status: 'successful',
    studentId: expectedPayment.studentId,
    studentDisplayName: expectedPayment.studentDisplayName,
    driverId: expectedPayment.driverId,
    driverDisplayName: expectedPayment.driverDisplayName,
    amount: expectedPayment.amount,
    driverAmount: expectedPayment.driverAmount,
    serviceChargeAmount: expectedPayment.serviceChargeAmount,
    walletDebitAmount: expectedPayment.walletDebitAmount,
    commissionAmount: expectedPayment.commissionAmount,
    totalPlatformFeeAmount: expectedPayment.totalPlatformFeeAmount,
    pricingPolicyVersion: expectedPayment.pricingPolicyVersion,
    currency: 'NGN',
  })) {
    if (operation?.[field] !== wanted) {
      findings.push(`${field}=${JSON.stringify(operation?.[field])}, expected ${JSON.stringify(wanted)}.`);
    }
  }
  try {
    const posting = buildAccountingPosting({
      journal: operation?.posting,
      entries: operation?.posting?.entries,
    });
    const debitKobo = money.wholeNairaToKobo(expectedPayment.walletDebitAmount);
    const creditKobo = money.wholeNairaToKobo(expectedPayment.driverAmount);
    const feeKobo = money.wholeNairaToKobo(expectedPayment.serviceChargeAmount);
    if (posting.sourceId !== transactionId || posting.journalId !== `qr_${transactionId}` ||
        posting.totalDebitsMinor !== debitKobo || posting.totalCreditsMinor !== debitKobo ||
        posting.entries.find((line) => line.userId === expectedPayment.studentId)?.debitMinor !== debitKobo ||
        posting.entries.find((line) => line.userId === expectedPayment.driverId)?.creditMinor !== creditKobo ||
        posting.entries.filter((line) => line.accountType === 'revenue')
          .reduce((total, line) => money.add(total, line.creditMinor), 0) !== feeKobo) {
      findings.push('posting does not match the expected balanced movement.');
    }
  } catch (error) {
    findings.push(`invalid posting (${error.message}).`);
  }
  return findings;
}

function validatePaymentArtifacts({ receipt, studentLedger, driverLedger, expectedPayment, transactionId }) {
  const findings = [];
  if (!receipt || receipt.status !== 'successful' ||
      receipt.clientRequestId !== expectedPayment.clientRequestId ||
      receipt.fromUserId !== expectedPayment.studentId ||
      receipt.fromUserName !== expectedPayment.studentDisplayName ||
      receipt.toUserId !== expectedPayment.driverId ||
      receipt.toUserName !== expectedPayment.driverDisplayName ||
      receipt.amount !== expectedPayment.amount ||
      receipt.driverAmount !== expectedPayment.driverAmount ||
      receipt.walletDebitAmount !== expectedPayment.walletDebitAmount ||
      receipt.serviceChargeAmount !== expectedPayment.serviceChargeAmount ||
      receipt.commissionAmount !== expectedPayment.commissionAmount ||
      receipt.totalPlatformFeeAmount !== expectedPayment.totalPlatformFeeAmount ||
      receipt.pricingPolicyVersion !== expectedPayment.pricingPolicyVersion) {
    findings.push('receipt is missing or incorrect.');
  }
  if (!studentLedger || studentLedger.transactionId !== transactionId ||
      studentLedger.userId !== expectedPayment.studentId || studentLedger.direction !== 'debit' ||
      studentLedger.amount !== expectedPayment.walletDebitAmount ||
      studentLedger.counterpartyUserId !== expectedPayment.driverId ||
      studentLedger.counterpartyName !== expectedPayment.driverDisplayName ||
      studentLedger.serviceChargeAmount !== expectedPayment.serviceChargeAmount ||
      studentLedger.commissionAmount !== expectedPayment.commissionAmount ||
      studentLedger.totalPlatformFeeAmount !== expectedPayment.totalPlatformFeeAmount) {
    findings.push('student ledger row is missing or incorrect.');
  }
  if (!driverLedger || driverLedger.transactionId !== transactionId ||
      driverLedger.userId !== expectedPayment.driverId || driverLedger.direction !== 'credit' ||
      driverLedger.amount !== expectedPayment.driverAmount ||
      driverLedger.counterpartyUserId !== expectedPayment.studentId ||
      driverLedger.counterpartyName !== expectedPayment.studentDisplayName ||
      driverLedger.serviceChargeAmount !== expectedPayment.serviceChargeAmount ||
      driverLedger.commissionAmount !== expectedPayment.commissionAmount ||
      driverLedger.totalPlatformFeeAmount !== expectedPayment.totalPlatformFeeAmount) {
    findings.push('driver ledger row is missing or incorrect.');
  }
  return findings;
}

function expectedWalletProjection({ opening, payments }) {
  let availableBalance = opening.openingBalanceNgn;
  let walletVersion = opening.openingWalletVersion;
  let totalSpent = opening.openingTotalSpentNgn;
  let totalReceived = opening.openingTotalReceivedNgn;
  for (const payment of payments) {
    if (payment.studentId === opening.uid) {
      availableBalance = money.subtract(availableBalance, payment.walletDebitAmount);
      totalSpent = money.add(totalSpent, payment.walletDebitAmount);
      walletVersion += 1;
    }
    if (payment.driverId === opening.uid) {
      availableBalance = money.add(availableBalance, payment.driverAmount);
      totalReceived = money.add(totalReceived, payment.driverAmount);
      walletVersion += 1;
    }
  }
  return {
    availableBalance,
    walletVersion,
    totalSpent,
    totalReceived,
    pendingWithdrawalBalance: opening.openingPendingWithdrawalNgn,
    fractionalRemainderKobo: opening.openingFractionalKobo,
  };
}

function validateWalletProjection({ wallet, expected }) {
  if (!wallet || wallet.currency !== 'NGN' ||
      wallet.availableBalance !== expected.availableBalance ||
      (wallet.pendingWithdrawalBalance ?? 0) !== expected.pendingWithdrawalBalance ||
      (wallet.fractionalRemainderKobo ?? 0) !== expected.fractionalRemainderKobo ||
      wallet.walletVersion !== expected.walletVersion ||
      (wallet.totalSpent ?? 0) !== expected.totalSpent ||
      (wallet.totalReceived ?? 0) !== expected.totalReceived) {
    return ['final wallet projection does not match expected movements.'];
  }
  return [];
}

module.exports = {
  expectedWalletProjection,
  indexPaymentOperations,
  validatePaymentArtifacts,
  validateSuccessfulOperation,
  validateWalletProjection,
};
