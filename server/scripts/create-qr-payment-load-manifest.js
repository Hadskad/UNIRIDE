const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const {
  assertStagingEnvironment,
  buildExpectedPayments,
  readProfile,
  requiredOpeningBalances,
  validateFixtureManifest,
} = require('../loadTest/qrPaymentLoad');

async function main() {
  const { values } = parseArgs({ options: {
    profile: { type: 'string', default: path.resolve(__dirname, '../../load-tests/qr-payment-profile.json') },
    fixtures: { type: 'string' },
    output: { type: 'string' },
    'reliability-mode': { type: 'string' },
  } });
  const context = assertStagingEnvironment(process.env);
  if (!values.fixtures) throw new Error('--fixtures is required.');
  const { profile, sha256: profileSha256 } = await readProfile(values.profile);
  if (process.env.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileSha256) {
    throw new Error('LOAD_TEST_CONFIRM_PROFILE_SHA256 must match the selected profile.');
  }
  const fixtures = JSON.parse((await readFile(values.fixtures, 'utf8')).replace(/^\uFEFF/, ''));
  validateFixtureManifest({ fixtures, profile, context, profileSha256 });
  const reliabilityMode = values['reliability-mode'] ?? null;
  if (reliabilityMode != null && !['lost_response', 'timeout', 'restart'].includes(reliabilityMode)) {
    throw new Error('--reliability-mode must be lost_response, timeout, or restart.');
  }
  let payments;
  let clientRequestPrefix;
  if (reliabilityMode == null) {
    payments = buildExpectedPayments({ profile, fixtures, runId: context.runId });
    clientRequestPrefix = `lt_${context.runId}_`;
  } else {
    const reliability = profile.reliability;
    if (!reliability) throw new Error('The selected profile has no reliability configuration.');
    const count = reliabilityMode === 'lost_response' ? reliability.lostResponseCases
      : reliabilityMode === 'timeout' ? reliability.timeoutCases
        : reliability.restartRatePerSecond * reliability.restartDurationSeconds;
    payments = Array.from({ length: count }, (_, sequence) => {
      const amount = profile.paymentAmountsNgn[sequence % profile.paymentAmountsNgn.length];
      return {
        clientRequestId: `lt_${context.runId}_fault_${reliabilityMode}_${sequence}`,
        requestId: `lt_${context.runId}_fault_${reliabilityMode}_${sequence}`,
        phase: `fault_${reliabilityMode}`,
        measured: false,
        sequence,
        studentId: fixtures.students[sequence % fixtures.students.length].uid,
        studentDisplayName: fixtures.students[sequence % fixtures.students.length].displayName,
        driverId: fixtures.drivers[sequence % 10].uid,
        driverDisplayName: fixtures.drivers[sequence % 10].displayName,
        amount,
        serviceChargeAmount: profile.serviceChargeNgn,
        commissionAmount: 0,
        totalPlatformFeeAmount: profile.serviceChargeNgn,
        pricingPolicyVersion: profile.pricingPolicyVersion,
        walletDebitAmount: amount + profile.serviceChargeNgn,
        driverAmount: amount,
        expectedStatus: 'successful',
      };
    });
    clientRequestPrefix = `lt_${context.runId}_fault_${reliabilityMode}_`;
  }
  const required = requiredOpeningBalances(payments);
  for (const actor of fixtures.students) {
    if (actor.openingBalanceNgn < (required.get(actor.uid) ?? 0)) {
      throw new Error(`${actor.uid} does not have enough opening balance for this reliability group.`);
    }
  }
  const actorOpeningState = [...fixtures.students, ...fixtures.drivers].map((actor) => ({
    uid: actor.uid,
    role: actor.role,
    openingBalanceNgn: actor.openingBalanceNgn,
    openingPendingWithdrawalNgn: actor.openingPendingWithdrawalNgn,
    openingFractionalKobo: actor.openingFractionalKobo,
    openingWalletVersion: actor.openingWalletVersion,
    openingTotalSpentNgn: actor.openingTotalSpentNgn,
    openingTotalReceivedNgn: actor.openingTotalReceivedNgn,
    assignedDebitNgn: required.get(actor.uid) ?? 0,
  }));
  const manifest = {
    schemaVersion: 1,
    projectId: context.projectId,
    apiBaseUrl: context.apiBaseUrl,
    runId: context.runId,
    releaseSha: context.releaseSha,
    profileName: profile.profileName,
    profileMode: profile.mode,
    profileSha256,
    generatedAt: new Date().toISOString(),
    expectedPaymentCount: payments.length,
    clientRequestPrefix,
    reliabilityMode,
    actorOpeningState,
    payments,
  };
  const outputPath = path.resolve(
    values.output ?? path.join(__dirname, '../../load-tests/results', `${context.runId}-qr-payment-expected.json`)
  );
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  process.stdout.write(`Expected-payment manifest: ${outputPath}\n`);
  process.stdout.write(`Expected payments: ${payments.length}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
