const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');

const {
  assertStagingCampaignEnvironment,
  readProfile,
  sha256,
} = require('../loadTest/paymentAdmissionAb');
const {
  indexPaymentOperations,
  validatePaymentArtifacts,
  validateSuccessfulOperation,
  validateWalletProjection,
} = require('../loadTest/qrPaymentAudit');
const money = require('../money');

function chunks(values, size) {
  const output = [];
  for (let offset = 0; offset < values.length; offset += size) {
    output.push(values.slice(offset, offset + size));
  }
  return output;
}

function add(map, key, value) {
  map.set(key, money.add(map.get(key) ?? 0, value));
}

async function exactQuery(collection, field, values, size = 30) {
  const documents = [];
  for (const batch of chunks(values, size)) {
    const snapshot = await collection.where(field, 'in', batch).get();
    documents.push(...snapshot.docs);
  }
  return documents;
}

async function boundedQuery(collection, field, values) {
  const sorted = values.slice().sort();
  if (sorted.length === 0) return [];
  const snapshot = await collection.orderBy(field).startAt(sorted[0]).endAt(sorted.at(-1)).get();
  return snapshot.docs;
}

async function main() {
  const { values } = parseArgs({ options: {
    profile: {
      type: 'string',
      default: path.resolve(__dirname, '../../load-tests/payment-admission-ab-profile.json'),
    },
    expected: { type: 'string' },
    output: { type: 'string' },
  } });
  if (!values.expected) throw new Error('--expected is required.');
  const context = assertStagingCampaignEnvironment(process.env);
  const profileResult = await readProfile(path.resolve(values.profile));
  if (process.env.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileResult.sha256) {
    throw new Error('LOAD_TEST_CONFIRM_PROFILE_SHA256 must match the A/B profile.');
  }
  const expectedText = await readFile(values.expected, 'utf8');
  const expected = JSON.parse(expectedText.replace(/^\uFEFF/, ''));
  if (expected?.schemaVersion !== 1 ||
      expected.manifestType !== 'payment-admission-ab-expected-cell' ||
      expected.projectId !== context.projectId || expected.apiBaseUrl !== context.apiBaseUrl ||
      expected.campaignId !== context.campaignId || expected.runId !== context.campaignId ||
      expected.releaseSha !== context.releaseSha || expected.profileSha256 !== profileResult.sha256 ||
      !Array.isArray(expected.payments) ||
      !Array.isArray(expected.actorOpeningState) || expected.payments.length === 0) {
    throw new Error('Expected cell manifest does not match the confirmed staging campaign.');
  }
  const firebase = require('../firebase');
  const firestore = firebase.firestore();
  if (firestore.projectId !== context.projectId) {
    throw new Error('Firebase Admin is not connected to confirmed staging.');
  }
  const { loadWalletSeal } = require('../walletSeal');
  const seal = loadWalletSeal(context.projectId);
  const ids = expected.payments.map((payment) => payment.clientRequestId);
  if (new Set(ids).size !== ids.length) throw new Error('Expected cell contains duplicate request IDs.');
  const [operationDocs, receiptDocs, boundedOperationDocs, boundedReceiptDocs] = await Promise.all([
    exactQuery(firestore.collection('wallet_payment_attempts'), 'clientRequestId', ids),
    exactQuery(firestore.collection('wallet_transactions'), 'clientRequestId', ids),
    boundedQuery(firestore.collection('wallet_payment_attempts'), 'clientRequestId', ids),
    boundedQuery(firestore.collection('wallet_transactions'), 'clientRequestId', ids),
  ]);
  const indexed = indexPaymentOperations({
    expectedPayments: expected.payments,
    actualRows: operationDocs.map((row) => ({ id: row.id, row, operation: row.data() })),
  });
  const { actualByRequest, expectedByRequest, transactionIds } = indexed;
  const safetyFindings = [];
  const completionFindings = [];
  for (const finding of indexed.findings) {
    if (finding.endsWith(': missing payment operation.')) completionFindings.push(finding);
    else safetyFindings.push(finding);
  }
  const expectedIds = new Set(ids);
  for (const row of boundedOperationDocs) {
    if (!expectedIds.has(row.data()?.clientRequestId)) {
      safetyFindings.push(`${row.id}: unexpected operation inside the cell request-ID range.`);
    }
  }
  for (const row of boundedReceiptDocs) {
    if (!expectedIds.has(row.data()?.clientRequestId)) {
      safetyFindings.push(`${row.id}: unexpected receipt inside the cell request-ID range.`);
    }
  }
  const receiptsByRequest = new Map();
  for (const row of receiptDocs) {
    const requestId = row.data()?.clientRequestId;
    if (!expectedByRequest.has(requestId)) safetyFindings.push(`${row.id}: unexpected payment receipt.`);
    if (receiptsByRequest.has(requestId)) safetyFindings.push(`${row.id}: duplicate payment receipt.`);
    receiptsByRequest.set(requestId, row);
  }
  for (const requestId of expectedByRequest.keys()) {
    if (!actualByRequest.has(requestId) && receiptsByRequest.has(requestId)) {
      safetyFindings.push(`${requestId}: payment receipt exists without its operation.`);
    }
    if (!receiptsByRequest.has(requestId)) {
      const target = actualByRequest.has(requestId) ? safetyFindings : completionFindings;
      target.push(`${requestId}: missing payment receipt.`);
    }
  }
  const records = [];
  const committedPayments = [];
  for (const [requestId, expectedPayment] of expectedByRequest) {
    const actual = actualByRequest.get(requestId);
    if (!actual) continue;
    const transactionId = actual.operation.transactionId;
    const operationFindings = validateSuccessfulOperation({
      operation: actual.operation,
      expectedPayment,
      transactionId,
    }).map((finding) => `${actual.id}: ${finding}`);
    safetyFindings.push(...operationFindings);
    if (operationFindings.length === 0 && transactionIds.has(transactionId)) {
      records.push({ expectedPayment, transactionId });
      committedPayments.push(expectedPayment);
    }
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
      safetyFindings.push(...validatePaymentArtifacts({
        receipt: receipt.exists ? receipt.data() : null,
        studentLedger: debit.exists ? debit.data() : null,
        driverLedger: credit.exists ? credit.data() : null,
        expectedPayment,
        transactionId,
      }).map((finding) => `${transactionId}: ${finding}`));
    }
  }
  for (const transactionBatch of chunks([...transactionIds], 30)) {
    if (transactionBatch.length === 0) continue;
    const ledger = await firestore.collection('wallet_ledger')
      .where('transactionId', 'in', transactionBatch).get();
    const counts = new Map();
    for (const row of ledger.docs) {
      const transactionId = row.data()?.transactionId;
      counts.set(transactionId, (counts.get(transactionId) ?? 0) + 1);
    }
    for (const transactionId of transactionBatch) {
      if (counts.get(transactionId) !== 2) {
        safetyFindings.push(
          `${transactionId}: expected two ledger rows, found ${counts.get(transactionId) ?? 0}.`
        );
      }
    }
  }
  const openingByUid = new Map(expected.actorOpeningState.map((actor) => [actor.uid, actor]));
  const balances = new Map();
  const versions = new Map();
  const spent = new Map();
  const received = new Map();
  for (const actor of expected.actorOpeningState) {
    balances.set(actor.uid, actor.openingBalanceNgn);
    versions.set(actor.uid, actor.openingWalletVersion);
    spent.set(actor.uid, actor.openingTotalSpentNgn);
    received.set(actor.uid, actor.openingTotalReceivedNgn);
  }
  for (const payment of committedPayments) {
    add(balances, payment.studentId, -payment.walletDebitAmount);
    add(balances, payment.driverId, payment.driverAmount);
    add(versions, payment.studentId, 1);
    add(versions, payment.driverId, 1);
    add(spent, payment.studentId, payment.walletDebitAmount);
    add(received, payment.driverId, payment.driverAmount);
  }
  for (const batch of chunks(expected.actorOpeningState, 100)) {
    const snapshots = await firestore.getAll(...batch.map((actor) =>
      firestore.doc(`wallets/${actor.uid}`)));
    for (const snapshot of snapshots) {
      const opening = openingByUid.get(snapshot.id);
      if (!snapshot.exists || seal.readWallet(snapshot.id, snapshot.data()) == null) {
        safetyFindings.push(`${snapshot.id}: final wallet seal or projection is invalid.`);
      }
      safetyFindings.push(...validateWalletProjection({
        wallet: snapshot.exists ? snapshot.data() : null,
        expected: {
          availableBalance: balances.get(snapshot.id),
          pendingWithdrawalBalance: opening.openingPendingWithdrawalNgn,
          fractionalRemainderKobo: opening.openingFractionalKobo,
          walletVersion: versions.get(snapshot.id),
          totalSpent: spent.get(snapshot.id),
          totalReceived: received.get(snapshot.id),
        },
      }).map((finding) => `${snapshot.id}: ${finding}`));
    }
  }
  const findings = [...safetyFindings, ...completionFindings];
  const report = {
    schemaVersion: 1,
    manifestType: 'payment-admission-ab-cell-audit',
    campaignId: context.campaignId,
    cellId: expected.cell?.cellId ?? null,
    execution: expected.execution ?? 1,
    releaseSha: context.releaseSha,
    profileSha256: profileResult.sha256,
    expectedManifestSha256: sha256(expectedText),
    projectId: context.projectId,
    expectedPayments: expected.payments.length,
    actualOperations: operationDocs.length,
    actualReceipts: receiptDocs.length,
    uniqueTransactions: transactionIds.size,
    committedPayments: committedPayments.length,
    financialSafetyPassed: safetyFindings.length === 0,
    passed: findings.length === 0,
    safetyFindings,
    completionFindings,
    findings,
    auditedAt: new Date().toISOString(),
  };
  const outputPath = path.resolve(values.output ?? path.join(
    __dirname,
    '../../load-tests/results',
    `payment-admission-ab-${context.campaignId}`,
    expected.cell.cellId,
    'audit.json'
  ));
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, {
    encoding: 'utf8', flag: 'wx',
  });
  process.stdout.write(`A/B audit ${report.cellId}: ${report.passed ? 'PASS' : 'FAIL'}; ` +
    `${report.actualOperations}/${report.expectedPayments} operations, ${findings.length} findings.\n`);
  if (!report.passed) process.exitCode = 2;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { boundedQuery, exactQuery };
