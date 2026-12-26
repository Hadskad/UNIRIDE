const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');

const { assertStagingEnvironment } = require('../loadTest/qrPaymentLoad');
const {
  indexPaymentOperations,
  validatePaymentArtifacts,
  validateSuccessfulOperation,
  validateWalletProjection,
} = require('../loadTest/qrPaymentAudit');
const money = require('../money');

function add(map, key, delta) {
  const next = money.add(map.get(key) ?? 0, delta);
  map.set(key, next);
}

function chunks(values, size) {
  const result = [];
  for (let offset = 0; offset < values.length; offset += size) {
    result.push(values.slice(offset, offset + size));
  }
  return result;
}

async function main() {
  const { values } = parseArgs({ options: {
    expected: { type: 'string' },
    output: { type: 'string' },
  } });
  const context = assertStagingEnvironment(process.env);
  if (!values.expected) throw new Error('--expected is required.');
  const expected = JSON.parse((await readFile(values.expected, 'utf8')).replace(/^\uFEFF/, ''));
  if (expected.schemaVersion !== 1 || expected.projectId !== context.projectId ||
      expected.apiBaseUrl !== context.apiBaseUrl || expected.runId !== context.runId ||
      expected.releaseSha !== context.releaseSha ||
      typeof expected.clientRequestPrefix !== 'string' ||
      !expected.clientRequestPrefix.startsWith(`lt_${context.runId}_`) ||
      !Array.isArray(expected.payments) || !Array.isArray(expected.actorOpeningState)) {
    throw new Error('Expected-payment manifest does not match the confirmed staging run.');
  }
  const firebase = require('../firebase');
  const firestore = firebase.firestore();
  if (firestore.projectId !== context.projectId) {
    throw new Error('Firebase Admin is not connected to the confirmed staging project.');
  }
  const prefix = expected.clientRequestPrefix;
  const operationSnapshot = await firestore.collection('wallet_payment_attempts')
    .where('clientRequestId', '>=', prefix)
    .where('clientRequestId', '<', `${prefix}\uf8ff`)
    .get();
  const receiptSetSnapshot = await firestore.collection('wallet_transactions')
    .where('clientRequestId', '>=', prefix)
    .where('clientRequestId', '<', `${prefix}\uf8ff`)
    .get();
  const indexed = indexPaymentOperations({
    expectedPayments: expected.payments,
    actualRows: operationSnapshot.docs.map((row) => ({ id: row.id, row, operation: row.data() })),
  });
  const { actualByRequest, expectedByRequest, findings, transactionIds } = indexed;
  const receiptsByRequest = new Map();
  for (const row of receiptSetSnapshot.docs) {
    const requestId = row.data()?.clientRequestId;
    if (!expectedByRequest.has(requestId)) findings.push(`${row.id}: unexpected payment receipt.`);
    if (receiptsByRequest.has(requestId)) findings.push(`${row.id}: duplicate payment receipt.`);
    receiptsByRequest.set(requestId, row);
  }
  for (const requestId of expectedByRequest.keys()) {
    if (!receiptsByRequest.has(requestId)) findings.push(`${requestId}: missing payment receipt.`);
  }
  const records = [];
  for (const [requestId, expectedPayment] of expectedByRequest) {
    const actual = actualByRequest.get(requestId);
    if (!actual) continue;
    const { row, operation } = actual;
    const transactionId = operation.transactionId;
    findings.push(...validateSuccessfulOperation({ operation, expectedPayment, transactionId })
      .map((finding) => `${row.id}: ${finding}`));
    records.push({ expectedPayment, operation, transactionId });
  }
  for (const batch of chunks(records, 100)) {
    const snapshots = await firestore.getAll(...batch.flatMap(({ transactionId }) => [
      firestore.doc(`wallet_transactions/${transactionId}`),
      firestore.doc(`wallet_ledger/ledger_${transactionId}_student`),
      firestore.doc(`wallet_ledger/ledger_${transactionId}_driver`),
    ]));
    for (let index = 0; index < batch.length; index += 1) {
      const { expectedPayment, transactionId } = batch[index];
      const receipt = snapshots[index * 3];
      const debit = snapshots[index * 3 + 1];
      const credit = snapshots[index * 3 + 2];
      findings.push(...validatePaymentArtifacts({
        receipt: receipt.exists ? receipt.data() : null,
        studentLedger: debit.exists ? debit.data() : null,
        driverLedger: credit.exists ? credit.data() : null,
        expectedPayment,
        transactionId,
      }).map((finding) => `${transactionId}: ${finding}`));
    }
  }
  for (const idBatch of chunks([...transactionIds], 30)) {
    const ledgerSnapshot = await firestore.collection('wallet_ledger')
      .where('transactionId', 'in', idBatch).get();
    const counts = new Map();
    for (const row of ledgerSnapshot.docs) {
      const transactionId = row.data()?.transactionId;
      counts.set(transactionId, (counts.get(transactionId) ?? 0) + 1);
    }
    for (const transactionId of idBatch) {
      if (counts.get(transactionId) !== 2) {
        findings.push(`${transactionId}: expected exactly two ledger rows, found ${counts.get(transactionId) ?? 0}.`);
      }
    }
  }
  const balances = new Map();
  const versions = new Map();
  const totalSpent = new Map();
  const totalReceived = new Map();
  const openingByUid = new Map();
  for (const actor of expected.actorOpeningState) {
    openingByUid.set(actor.uid, actor);
    balances.set(actor.uid, actor.openingBalanceNgn);
    versions.set(actor.uid, actor.openingWalletVersion);
    totalSpent.set(actor.uid, actor.openingTotalSpentNgn);
    totalReceived.set(actor.uid, actor.openingTotalReceivedNgn);
  }
  for (const payment of expected.payments) {
    add(balances, payment.studentId, -payment.walletDebitAmount);
    add(balances, payment.driverId, payment.driverAmount);
    add(versions, payment.studentId, 1);
    add(versions, payment.driverId, 1);
    add(totalSpent, payment.studentId, payment.walletDebitAmount);
    add(totalReceived, payment.driverId, payment.driverAmount);
  }
  const actors = expected.actorOpeningState;
  for (const batch of chunks(actors, 100)) {
    const snapshots = await firestore.getAll(...batch.map((actor) => firestore.doc(`wallets/${actor.uid}`)));
    for (const snapshot of snapshots) {
      const wallet = snapshot.data();
      const opening = openingByUid.get(snapshot.id);
      findings.push(...validateWalletProjection({
        wallet: snapshot.exists ? wallet : null,
        expected: {
          availableBalance: balances.get(snapshot.id),
          pendingWithdrawalBalance: opening.openingPendingWithdrawalNgn,
          fractionalRemainderKobo: opening.openingFractionalKobo,
          walletVersion: versions.get(snapshot.id),
          totalSpent: totalSpent.get(snapshot.id),
          totalReceived: totalReceived.get(snapshot.id),
        },
      }).map((finding) => `${snapshot.id}: ${finding}`));
    }
  }
  const report = {
    schemaVersion: 1,
    runId: context.runId,
    releaseSha: context.releaseSha,
    projectId: context.projectId,
    expectedPayments: expected.payments.length,
    actualOperations: operationSnapshot.size,
    actualReceipts: receiptSetSnapshot.size,
    uniqueTransactions: transactionIds.size,
    passed: findings.length === 0,
    findings,
    auditedAt: new Date().toISOString(),
  };
  const outputPath = path.resolve(
    values.output ?? path.join(__dirname, '../../load-tests/results', `${context.runId}-qr-payment-audit.json`)
  );
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (!report.passed) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
