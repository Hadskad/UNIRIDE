const assert = require('node:assert/strict');
const test = require('node:test');

const {
  buildAccountingPosting,
  platformAccountingLine,
  userAccountingLine,
} = require('../walletStore');
const {
  expectedWalletProjection,
  indexPaymentOperations,
  validatePaymentArtifacts,
  validateSuccessfulOperation,
  validateWalletProjection,
} = require('../loadTest/qrPaymentAudit');

const expectedPayment = {
  clientRequestId: 'lt_run_hot_6_0',
  studentId: 'loadtest_run_student_0000',
  studentDisplayName: 'Load Test student 1',
  driverId: 'loadtest_run_driver_0000',
  driverDisplayName: 'Load Test Driver 1',
  amount: 50,
  driverAmount: 50,
  serviceChargeAmount: 10,
  walletDebitAmount: 60,
  commissionAmount: 0,
  totalPlatformFeeAmount: 10,
  pricingPolicyVersion: 'qr_payment_v4',
};
const transactionId = 'qr_tx_123';

function validPosting() {
  return buildAccountingPosting({
    createdAt: 'test',
    journal: {
      journalId: `qr_${transactionId}`,
      sourceType: 'wallet_qr_payment',
      sourceId: transactionId,
      idempotencyKey: `qr_${transactionId}`,
      currency: 'NGN',
      occurredAt: 'test',
    },
    entries: [
      userAccountingLine('liability:user:student:available:NGN', expectedPayment.studentId, 6000, 0),
      userAccountingLine('liability:user:driver:available:NGN', expectedPayment.driverId, 0, 5000),
      platformAccountingLine('revenue:platform:qr_fee:NGN', 'revenue', 0, 1000),
    ],
  });
}

function validOperation() {
  return {
    ...expectedPayment,
    status: 'successful',
    currency: 'NGN',
    transactionId,
    posting: validPosting(),
  };
}

test('QR audit accepts a complete balanced payment', () => {
  assert.deepEqual(validateSuccessfulOperation({
    operation: validOperation(), expectedPayment, transactionId,
  }), []);
  assert.deepEqual(validatePaymentArtifacts({
    expectedPayment,
    transactionId,
    receipt: {
      status: 'successful', clientRequestId: expectedPayment.clientRequestId,
      fromUserId: expectedPayment.studentId, toUserId: expectedPayment.driverId, amount: 50,
      fromUserName: expectedPayment.studentDisplayName,
      toUserName: expectedPayment.driverDisplayName,
      driverAmount: 50, walletDebitAmount: 60, serviceChargeAmount: 10,
      commissionAmount: 0, totalPlatformFeeAmount: 10,
      pricingPolicyVersion: 'qr_payment_v4',
    },
    studentLedger: {
      transactionId, userId: expectedPayment.studentId, direction: 'debit', amount: 60,
      counterpartyUserId: expectedPayment.driverId, serviceChargeAmount: 10,
      counterpartyName: expectedPayment.driverDisplayName,
      commissionAmount: 0, totalPlatformFeeAmount: 10,
    },
    driverLedger: {
      transactionId, userId: expectedPayment.driverId, direction: 'credit', amount: 50,
      counterpartyUserId: expectedPayment.studentId, serviceChargeAmount: 10,
      counterpartyName: expectedPayment.studentDisplayName,
      commissionAmount: 0, totalPlatformFeeAmount: 10,
    },
  }), []);
});

test('QR audit detects incorrect fee and an unbalanced posting', () => {
  const operation = validOperation();
  operation.serviceChargeAmount = 11;
  operation.posting.entries[2].creditMinor = 900;
  const findings = validateSuccessfulOperation({ operation, expectedPayment, transactionId });
  assert.ok(findings.some((finding) => finding.startsWith('serviceChargeAmount=')));
  assert.ok(findings.some((finding) => finding.startsWith('invalid posting')));
});

test('QR audit detects missing receipt and ledger rows', () => {
  const findings = validatePaymentArtifacts({
    receipt: null,
    studentLedger: null,
    driverLedger: null,
    expectedPayment,
    transactionId,
  });
  assert.deepEqual(findings, [
    'receipt is missing or incorrect.',
    'student ledger row is missing or incorrect.',
    'driver ledger row is missing or incorrect.',
  ]);
});

test('QR audit detects missing, unexpected, and duplicate transaction records', () => {
  const second = { ...expectedPayment, clientRequestId: 'lt_run_hot_6_1' };
  const indexed = indexPaymentOperations({
    expectedPayments: [expectedPayment, second],
    actualRows: [
      { id: 'a', operation: validOperation() },
      { id: 'b', operation: { ...validOperation(), clientRequestId: 'lt_run_unexpected' } },
      { id: 'c', operation: { ...validOperation(), clientRequestId: expectedPayment.clientRequestId } },
    ],
  });
  assert.ok(indexed.findings.some((finding) => finding.includes('unexpected payment operation')));
  assert.ok(indexed.findings.some((finding) => finding.includes('duplicate clientRequestId')));
  assert.ok(indexed.findings.some((finding) => finding.includes('missing payment operation')));
  assert.ok(indexed.findings.some((finding) => finding.includes('duplicate transactionId')));
});

test('QR audit detects wrong wallet version and stale opening balances', () => {
  const opening = {
    uid: expectedPayment.studentId,
    openingBalanceNgn: 500,
    openingWalletVersion: 4,
    openingTotalSpentNgn: 100,
    openingTotalReceivedNgn: 0,
    openingPendingWithdrawalNgn: 0,
    openingFractionalKobo: 0,
  };
  const expected = expectedWalletProjection({ opening, payments: [expectedPayment] });
  assert.deepEqual(validateWalletProjection({
    expected,
    wallet: {
      currency: 'NGN', availableBalance: 440, walletVersion: 5,
      totalSpent: 160, totalReceived: 0,
      pendingWithdrawalBalance: 0, fractionalRemainderKobo: 0,
    },
  }), []);
  assert.notDeepEqual(validateWalletProjection({
    expected,
    wallet: {
      currency: 'NGN', availableBalance: 500, walletVersion: 4,
      totalSpent: 160, totalReceived: 0,
      pendingWithdrawalBalance: 0, fractionalRemainderKobo: 0,
    },
  }), []);
});
