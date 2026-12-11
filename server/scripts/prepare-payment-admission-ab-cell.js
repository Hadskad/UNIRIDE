const { mkdir, readFile, writeFile } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

const {
  assertStagingCampaignEnvironment,
  buildCellPayments,
  buildCells,
  readProfile,
  sha256,
  shardPayments,
} = require('../loadTest/paymentAdmissionAb');
const { mapWithConcurrency, signIn } = require('./prepare-qr-payment-load-run');

function decodeJwtPayload(token) {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3) throw new Error('Refreshed fixture token is malformed.');
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
}

function validateCampaignFixtures({ fixtures, context, profile, profileSha256 }) {
  if (fixtures?.schemaVersion !== 1 ||
      fixtures.manifestType !== 'payment-admission-ab-fixtures' ||
      fixtures.projectId !== context.projectId || fixtures.apiBaseUrl !== context.apiBaseUrl ||
      fixtures.campaignId !== context.campaignId ||
      fixtures.fixturePoolId !== profile.fixturePoolId ||
      fixtures.releaseSha !== context.releaseSha || fixtures.profileSha256 !== profileSha256 ||
      !Array.isArray(fixtures.students) || fixtures.students.length !== profile.studentCount ||
      !Array.isArray(fixtures.drivers) || fixtures.drivers.length !== profile.driverCount) {
    throw new Error('Campaign fixtures do not match the confirmed staging campaign.');
  }
}

function openingState(actor, data, projection) {
  return {
    uid: actor.uid,
    role: actor.role,
    openingBalanceNgn: projection.availableKobo / 100,
    openingPendingWithdrawalNgn: projection.heldKobo / 100,
    openingFractionalKobo: projection.fractionalKobo,
    openingWalletVersion: projection.walletVersion,
    openingTotalSpentNgn: Number(data.totalSpent ?? 0),
    openingTotalReceivedNgn: Number(data.totalReceived ?? 0),
  };
}

async function validateExceptionalExecution({ cell, execution, values, context, profileResult }) {
  if (cell.apiInstances === profileResult.profile.conditionalApiInstanceStage) {
    if (!values['stage-2-failure-evidence']) {
      throw new Error('Stage 3 requires --stage-2-failure-evidence.');
    }
    const evidence = JSON.parse((await readFile(
      path.resolve(values['stage-2-failure-evidence']), 'utf8'
    )).replace(/^\uFEFF/, ''));
    const capacityFailure = evidence?.counts?.admitted < evidence?.counts?.expected ||
      evidence?.counts?.succeeded < evidence?.counts?.expected ||
      evidence?.latencyMs?.max > profileResult.profile.requestTimeoutSeconds * 1000;
    if (evidence?.manifestType !== 'payment-admission-ab-cell-analysis' ||
        evidence.campaignId !== context.campaignId ||
        evidence.releaseSha !== context.releaseSha ||
        evidence.profileSha256 !== profileResult.sha256 ||
        evidence.cell?.apiInstances !== 2 || evidence.audit?.financialSafetyPassed !== true ||
        evidence.complete !== true || evidence.harnessValid !== true ||
        evidence.passed !== false || !capacityFailure) {
      throw new Error('Stage-2 evidence does not authorize a financially safe stage 3.');
    }
  }
  if (execution === 1) return;
  if (!values['prior-audit'] || !values['prior-analysis']) {
    throw new Error('A replacement execution requires --prior-audit and --prior-analysis.');
  }
  const [audit, analysis] = await Promise.all([
    readFile(path.resolve(values['prior-audit']), 'utf8').then((text) => JSON.parse(text.replace(/^\uFEFF/, ''))),
    readFile(path.resolve(values['prior-analysis']), 'utf8').then((text) => JSON.parse(text.replace(/^\uFEFF/, ''))),
  ]);
  if (audit?.manifestType !== 'payment-admission-ab-cell-audit' ||
      audit.campaignId !== context.campaignId || audit.cellId !== cell.cellId ||
      audit.releaseSha !== context.releaseSha ||
      audit.profileSha256 !== profileResult.sha256 ||
      audit.execution !== execution - 1 ||
      audit.financialSafetyPassed !== true ||
      analysis?.manifestType !== 'payment-admission-ab-cell-analysis' ||
      analysis.campaignId !== context.campaignId || analysis.cell?.cellId !== cell.cellId ||
      analysis.releaseSha !== context.releaseSha ||
      analysis.profileSha256 !== profileResult.sha256 ||
      analysis.execution !== execution - 1 ||
      analysis.expectedManifestSha256 !== audit.expectedManifestSha256 ||
      analysis.audit?.financialSafetyPassed !== true ||
      analysis.passed !== false || analysis.harnessValid !== false) {
    throw new Error('Prior evidence does not authorize a financially clean replacement execution.');
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    profile: {
      type: 'string',
      default: path.resolve(__dirname, '../../load-tests/payment-admission-ab-profile.json'),
    },
    fixtures: { type: 'string' },
    cell: { type: 'string' },
    execution: { type: 'string', default: '1' },
    'prior-audit': { type: 'string' },
    'prior-analysis': { type: 'string' },
    'stage-2-failure-evidence': { type: 'string' },
    output: { type: 'string' },
  } });
  if (!values.fixtures || !values.cell) throw new Error('--fixtures and --cell are required.');
  const context = assertStagingCampaignEnvironment(process.env);
  const profileResult = await readProfile(path.resolve(values.profile));
  if (process.env.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileResult.sha256) {
    throw new Error('LOAD_TEST_CONFIRM_PROFILE_SHA256 must match the A/B profile.');
  }
  const fixturesText = (await readFile(path.resolve(values.fixtures), 'utf8')).replace(/^\uFEFF/, '');
  const fixtures = JSON.parse(fixturesText);
  validateCampaignFixtures({
    fixtures,
    context,
    profile: profileResult.profile,
    profileSha256: profileResult.sha256,
  });
  const cell = buildCells(profileResult.profile).find((candidate) => candidate.cellId === values.cell);
  if (!cell) throw new Error('The requested cell is not present in the frozen A/B profile.');
  const execution = Number(values.execution);
  if (!Number.isSafeInteger(execution) || execution < 1 ||
      execution > 1 + profileResult.profile.replacementExecutionsPerCell) {
    throw new Error('--execution is outside the profile replacement allowance.');
  }
  await validateExceptionalExecution({ cell, execution, values, context, profileResult });
  const outputDirectory = path.resolve(values.output ?? path.join(
    __dirname,
    '../../load-tests/.secrets',
    context.campaignId,
    execution === 1 ? cell.cellId : `${cell.cellId}-x${execution}`
  ));
  if (existsSync(outputDirectory)) {
    throw new Error(`Secret cell directory already exists: ${outputDirectory}`);
  }
  const firebaseApiKey = String(process.env.FIREBASE_WEB_API_KEY ?? '').trim();
  if (!firebaseApiKey) throw new Error('FIREBASE_WEB_API_KEY is required.');
  const firebase = require('../firebase');
  const firestore = firebase.firestore();
  if (firestore.projectId !== context.projectId) {
    throw new Error('Firebase Admin is not connected to confirmed staging.');
  }
  const { loadWalletSeal } = require('../walletSeal');
  const seal = loadWalletSeal(context.projectId);
  const payments = buildCellPayments({
    profile: profileResult.profile,
    fixtures,
    campaignId: context.campaignId,
    cell,
    execution,
  });
  const participantIds = new Set(payments.flatMap((payment) =>
    [payment.studentId, payment.driverId]));
  const participants = [...fixtures.students, ...fixtures.drivers]
    .filter((actor) => participantIds.has(actor.uid));
  const snapshots = await firestore.getAll(...participants.map((actor) =>
    firestore.doc(`wallets/${actor.uid}`)));
  const actorOpeningState = snapshots.map((snapshot, index) => {
    const actor = participants[index];
    const data = snapshot.data();
    const projection = seal.readWallet(actor.uid, data);
    if (!snapshot.exists || projection == null) {
      throw new Error(`Participant ${actor.uid} failed wallet integrity validation.`);
    }
    if (projection.heldKobo !== 0) {
      throw new Error(`Participant ${actor.uid} has funds held for a withdrawal.`);
    }
    if (actor.role === 'student' &&
        projection.availableKobo < (profileResult.profile.paymentAmountNgn +
          profileResult.profile.serviceChargeNgn +
          profileResult.profile.balanceSafetyReserveNgn) * 100) {
      throw new Error(`Participant ${actor.uid} cannot fund the payment while preserving its reserve.`);
    }
    return openingState(actor, data, projection);
  });
  const participatingStudents = fixtures.students.slice(0, cell.totalUsers);
  const refreshedStudents = await mapWithConcurrency(participatingStudents, 20, async (actor) => {
    const token = await signIn({
      apiKey: firebaseApiKey,
      email: actor.email,
      password: actor.password,
    });
    const claims = decodeJwtPayload(token);
    const validThrough = Date.now() +
      (profileResult.profile.rendezvousLeadSeconds +
        profileResult.profile.requestTimeoutSeconds + 300) * 1000;
    if (claims.aud !== context.projectId || claims.sub !== actor.uid ||
        claims.app_role !== 'student' || claims.load_test !== true ||
        claims.load_test_run_id !== profileResult.profile.fixturePoolId ||
        !Number.isSafeInteger(claims.exp) || claims.exp * 1000 < validThrough) {
      throw new Error(`Refreshed token has invalid staging fixture-pool claims for ${actor.uid}.`);
    }
    return { ...actor, token };
  });
  const studentsById = new Map(refreshedStudents.map((actor) => [actor.uid, actor]));
  const driversById = new Map(fixtures.drivers.map((actor) => [actor.uid, actor]));
  await mkdir(path.dirname(outputDirectory), { recursive: true });
  await mkdir(outputDirectory, { recursive: false });
  const expectedPath = path.join(outputDirectory, 'expected.json');
  const expected = {
    schemaVersion: 1,
    manifestType: 'payment-admission-ab-expected-cell',
    projectId: context.projectId,
    apiBaseUrl: context.apiBaseUrl,
    campaignId: context.campaignId,
    runId: context.campaignId,
    fixturePoolId: profileResult.profile.fixturePoolId,
    releaseSha: context.releaseSha,
    profileSha256: profileResult.sha256,
    cell,
    execution,
    gates: {
      requestTimeoutMs: profileResult.profile.requestTimeoutSeconds * 1000,
      burstStartSkewP95Ms: profileResult.profile.burstStartSkewP95Ms,
      burstStartSkewMaxMs: profileResult.profile.burstStartSkewMaxMs,
      warmConnectionReuseMinimumRate:
        profileResult.profile.warmConnectionReuseMinimumRate,
    },
    payments,
    actorOpeningState,
    createdAt: new Date().toISOString(),
  };
  await writeFile(expectedPath, `${JSON.stringify(expected, null, 2)}\n`, {
    encoding: 'utf8', mode: 0o600, flag: 'wx',
  });
  const shardCount = cell.topology === 'laptop-single' ? 1 : 2;
  const shardFiles = [];
  for (let generatorIndex = 0; generatorIndex < shardCount; generatorIndex += 1) {
    const assigned = shardPayments(payments, cell.topology, generatorIndex);
    const secretPayments = assigned.map((payment) => ({
      ...payment,
      studentToken: studentsById.get(payment.studentId).token,
      studentPin: studentsById.get(payment.studentId).pin,
      driverId: driversById.get(payment.driverId).uid,
    }));
    const shard = {
      schemaVersion: 1,
      manifestType: 'payment-admission-ab-secret-shard',
      projectId: context.projectId,
      apiBaseUrl: context.apiBaseUrl,
      campaignId: context.campaignId,
      fixturePoolId: profileResult.profile.fixturePoolId,
      releaseSha: context.releaseSha,
      profileSha256: profileResult.sha256,
      cell,
      execution,
      generatorIndex,
      generatorCount: shardCount,
      payments: secretPayments,
    };
    const shardFile = `shard-${generatorIndex}.json`;
    const shardText = `${JSON.stringify(shard)}\n`;
    await writeFile(path.join(outputDirectory, shardFile), shardText, {
      encoding: 'utf8', mode: 0o600, flag: 'wx',
    });
    shardFiles.push({
      generatorIndex,
      file: shardFile,
      paymentCount: secretPayments.length,
      sha256: sha256(shardText),
    });
  }
  const plan = {
    schemaVersion: 1,
    manifestType: 'payment-admission-ab-cell-plan',
    projectId: context.projectId,
    apiBaseUrl: context.apiBaseUrl,
    campaignId: context.campaignId,
    fixturePoolId: profileResult.profile.fixturePoolId,
    releaseSha: context.releaseSha,
    profileSha256: profileResult.sha256,
    fixtureManifestSha256: sha256(fixturesText),
    expectedManifestSha256: sha256(`${JSON.stringify(expected, null, 2)}\n`),
    cell,
    execution,
    expectedFile: 'expected.json',
    shardFiles,
    preparedAt: new Date().toISOString(),
  };
  await writeFile(path.join(outputDirectory, 'cell-plan.json'), `${JSON.stringify(plan, null, 2)}\n`, {
    encoding: 'utf8', mode: 0o600, flag: 'wx',
  });
  process.stdout.write(`Prepared ${cell.cellId} execution ${execution}: ${payments.length} payments across ${shardCount} generator(s).\n`);
  process.stdout.write(`Secret cell directory: ${outputDirectory}\n`);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  decodeJwtPayload,
  openingState,
  validateCampaignFixtures,
  validateExceptionalExecution,
};
