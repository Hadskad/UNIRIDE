const { readFile, mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');

const {
  assertStagingCampaignEnvironment,
  buildCells,
  orderCellsForCampaign,
  readProfile,
  requiredBalancesForCampaign,
  sha256,
  validateFixturePool,
} = require('../loadTest/paymentAdmissionAb');
const {
  ensurePinViaApi,
  fixtureFundingPlan,
  mapWithConcurrency,
  signIn,
  waitForCreditedFunding,
} = require('./prepare-qr-payment-load-run');

const APPLY_CONFIRMATION = 'reuse-refresh-and-replenish-staging-fixtures';

function required(value, name) {
  const normalized = String(value ?? '').trim();
  if (!normalized) throw new Error(`${name} is required.`);
  return normalized;
}

function toMillis(value) {
  if (value == null) return null;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (Number.isFinite(Number(value))) return Number(value);
  return null;
}

function actorOpeningState(actor, data, projection) {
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

async function nonTerminalPaymentStudents(firestore) {
  const snapshots = await Promise.all(['received', 'authorized'].map((status) =>
    firestore.collection('wallet_payment_attempts').where('status', '==', status).get()));
  return new Set(snapshots.flatMap((snapshot) =>
    snapshot.docs.map((row) => row.data()?.studentId).filter(Boolean)));
}

async function ensureExistingActor({ actor, auth, firestore, wallets, fixturePoolId }) {
  const wantedRole = actor.role === 'driver' ? 'rider' : 'student';
  let record;
  let repaired = false;
  try {
    record = await auth.getUser(actor.uid);
    if (record.email !== actor.email || record.disabled) {
      throw new Error(`Existing fixture ${actor.uid} has an unexpected or disabled Auth identity.`);
    }
  } catch (error) {
    if (error?.code !== 'auth/user-not-found') throw error;
    const operationField = actor.role === 'driver' ? 'driverId' : 'studentId';
    const [existingUser, existingWallet, provisioningWitness, ledgerHistory, paymentHistory] =
      await Promise.all([
        firestore.collection('users').doc(actor.uid).get(),
        firestore.collection('wallets').doc(actor.uid).get(),
        firestore.collection('wallet_provisioning').doc(actor.uid).get(),
        firestore.collection('wallet_ledger').where('userId', '==', actor.uid).limit(1).get(),
        firestore.collection('wallet_payment_attempts')
          .where(operationField, '==', actor.uid).limit(1).get(),
      ]);
    if (existingUser.exists || existingWallet.exists || provisioningWitness.exists ||
        !ledgerHistory.empty || !paymentHistory.empty) {
      throw new Error(
        `Refusing to recreate missing Auth fixture ${actor.uid} over existing staging state.`
      );
    }
    record = await auth.createUser({
      uid: actor.uid,
      email: actor.email,
      password: actor.password,
      emailVerified: true,
      displayName: actor.displayName,
      disabled: false,
    });
    await auth.setCustomUserClaims(actor.uid, {
      app_role: wantedRole,
      load_test: true,
      load_test_run_id: fixturePoolId,
    });
    record = await auth.getUser(actor.uid);
    const userRef = firestore.collection('users').doc(actor.uid);
    await userRef.create({
      uid: actor.uid,
      email: actor.email,
      name: actor.displayName,
      role: wantedRole,
      loadTestRunId: fixturePoolId,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...(actor.role === 'driver' ? { plateNumber: `LT${actor.uid.slice(-4)}` } : {}),
    });
    await wallets.ensureWallet({ userId: actor.uid, role: wantedRole });
    if (actor.role === 'driver') {
      await wallets.ensureDriverPaymentProfile({
        driverId: actor.uid,
        displayName: actor.displayName,
        vehicleLabel: 'Load Test Vehicle',
        plateNumber: `LT${actor.uid.slice(-4)}`,
      });
    }
    repaired = true;
  }
  const claims = record.customClaims ?? (await auth.getUser(actor.uid)).customClaims ?? {};
  if (claims.app_role !== wantedRole || claims.load_test !== true ||
      claims.load_test_run_id !== fixturePoolId) {
    throw new Error(`Existing fixture ${actor.uid} has invalid staging load-test claims.`);
  }
  const user = await firestore.collection('users').doc(actor.uid).get();
  if (!user.exists || user.data()?.role !== wantedRole ||
      user.data()?.loadTestRunId !== fixturePoolId) {
    throw new Error(`Existing fixture ${actor.uid} has an invalid staging user profile.`);
  }
  return { repaired };
}

async function main() {
  const { values } = parseArgs({ options: {
    apply: { type: 'boolean', default: false },
    profile: {
      type: 'string',
      default: path.resolve(__dirname, '../../load-tests/payment-admission-ab-profile.json'),
    },
    'source-fixtures': { type: 'string' },
    output: { type: 'string' },
  } });
  const context = assertStagingCampaignEnvironment(process.env);
  if (!values['source-fixtures']) throw new Error('--source-fixtures is required.');
  const profileResult = await readProfile(path.resolve(values.profile));
  if (process.env.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileResult.sha256) {
    throw new Error('LOAD_TEST_CONFIRM_PROFILE_SHA256 must match the selected A/B profile.');
  }
  const sourcePath = path.resolve(values['source-fixtures']);
  const sourceText = (await readFile(sourcePath, 'utf8')).replace(/^\uFEFF/, '');
  const sourceFixtures = JSON.parse(sourceText);
  const pool = validateFixturePool({ fixtures: sourceFixtures, profile: profileResult.profile });
  const cells = buildCells(profileResult.profile);
  const execution = orderCellsForCampaign(profileResult.profile, context.campaignId);
  const requiredBalances = requiredBalancesForCampaign({
    profile: profileResult.profile,
    cells,
  });
  const outputPath = path.resolve(values.output ?? path.join(
    __dirname,
    '../../load-tests/.secrets',
    `${context.campaignId}-payment-admission-ab-fixtures.json`
  ));
  const dryRun = {
    schemaVersion: 1,
    dryRun: true,
    projectId: context.projectId,
    apiBaseUrl: context.apiBaseUrl,
    campaignId: context.campaignId,
    fixturePoolId: profileResult.profile.fixturePoolId,
    releaseSha: context.releaseSha,
    profileSha256: profileResult.sha256,
    sourceFixtureSha256: sha256(sourceText),
    reusedStudents: pool.students.length,
    reusedDrivers: pool.drivers.length,
    maximumRequiredBalanceNgn: Math.max(...requiredBalances.values()),
    executionOrderSeed: execution.seed,
    executionOrder: execution.cells.map((cell) => cell.cellId),
    outputPath,
    applyCommandRequirement: `--apply and LOAD_TEST_AB_PREPARE_CONFIRM=${APPLY_CONFIRMATION}`,
  };
  if (!values.apply) {
    process.stdout.write(`${JSON.stringify(dryRun, null, 2)}\n`);
    return;
  }
  if (process.env.LOAD_TEST_AB_PREPARE_CONFIRM !== APPLY_CONFIRMATION) {
    throw new Error(`LOAD_TEST_AB_PREPARE_CONFIRM must be exactly ${APPLY_CONFIRMATION}.`);
  }
  const firebaseApiKey = required(process.env.FIREBASE_WEB_API_KEY, 'FIREBASE_WEB_API_KEY');
  const firebase = require('../firebase');
  const auth = firebase.auth();
  const firestore = firebase.firestore();
  if (firestore.projectId !== context.projectId) {
    throw new Error('Firebase Admin is not connected to confirmed uniride-staging.');
  }
  const { createWalletStore } = require('../walletStore');
  const { loadWalletSeal } = require('../walletSeal');
  const { verifyWalletPin } = require('../walletController');
  const wallets = createWalletStore({ firestore });
  const seal = loadWalletSeal(context.projectId);
  const actors = [...pool.students, ...pool.drivers];
  const repairs = [];
  await mapWithConcurrency(actors, 10, async (actor) => {
    const result = await ensureExistingActor({
      actor,
      auth,
      firestore,
      wallets,
      fixturePoolId: profileResult.profile.fixturePoolId,
    });
    if (result.repaired) repairs.push(actor.uid);
  });
  const pendingStudents = await nonTerminalPaymentStudents(firestore);
  const affected = pool.students.filter((actor) => pendingStudents.has(actor.uid));
  if (affected.length > 0) {
    throw new Error(`${affected.length} reusable students have unresolved payment attempts.`);
  }
  const authenticated = await mapWithConcurrency(actors, 20, async (actor) => ({
    ...actor,
    token: await signIn({
      apiKey: firebaseApiKey,
      email: actor.email,
      password: actor.password,
    }),
  }));
  await mapWithConcurrency(authenticated, 10, async (actor) => {
    await ensurePinViaApi({
      baseUrl: context.apiBaseUrl,
      token: actor.token,
      pin: actor.pin,
      actor,
      wallets,
      verifyPin: verifyWalletPin,
    });
    const security = await wallets.getWalletSecurity(actor.uid);
    const lockedUntilMs = toMillis(security?.pinLockedUntil);
    if (lockedUntilMs != null && lockedUntilMs > Date.now()) {
      throw new Error(`Reusable fixture ${actor.uid} has a locked wallet PIN.`);
    }
    if (actor.role === 'driver') {
      const profile = await wallets.getDriverPaymentProfile(actor.uid);
      if (!profile || profile.isActive !== true || profile.canReceivePayment !== true) {
        throw new Error(`Reusable driver ${actor.uid} cannot receive payments.`);
      }
    }
  });
  const startsPerMinute = Number(process.env.LOAD_TEST_FUNDING_STARTS_PER_MINUTE ?? 30);
  if (!Number.isSafeInteger(startsPerMinute) || startsPerMinute < 1 || startsPerMinute > 60) {
    throw new Error('LOAD_TEST_FUNDING_STARTS_PER_MINUTE must be from 1 to 60.');
  }
  const students = authenticated.filter((actor) => actor.role === 'student');
  const fundingEvidence = await Promise.all(students.map(async (actor, index) => {
    const walletSnapshot = await firestore.collection('wallets').doc(actor.uid).get();
    const data = walletSnapshot.data();
    const projection = seal.readWallet(actor.uid, data);
    if (!walletSnapshot.exists || projection == null) {
      throw new Error(`Reusable student ${actor.uid} failed wallet integrity validation.`);
    }
    if (projection.heldKobo !== 0) {
      throw new Error(`Reusable student ${actor.uid} has funds held for a withdrawal.`);
    }
    const requiredBalance = requiredBalances.get(index);
    const fundingPlan = fixtureFundingPlan({
      availableBalance: projection.availableKobo / 100,
      walletVersion: projection.walletVersion,
    }, requiredBalance);
    if (!fundingPlan.required) {
      return { actorIndex: index, requiredBalance, amount: 0, skipped: true };
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.floor(index * 60000 / startsPerMinute)));
    return {
      actorIndex: index,
      requiredBalance,
      amount: fundingPlan.amount,
      ...(await waitForCreditedFunding({
        baseUrl: context.apiBaseUrl,
        token: actor.token,
        runId: context.campaignId,
        actorIndex: index,
        amount: fundingPlan.amount,
        fundingSequence: fundingPlan.fundingSequence,
      })),
    };
  }));
  const refreshed = await mapWithConcurrency(actors, 20, async (actor) => {
    const token = await signIn({
      apiKey: firebaseApiKey,
      email: actor.email,
      password: actor.password,
    });
    const snapshot = await firestore.collection('wallets').doc(actor.uid).get();
    const data = snapshot.data();
    const projection = seal.readWallet(actor.uid, data);
    if (!snapshot.exists || projection == null) {
      throw new Error(`Reusable fixture ${actor.uid} failed final wallet integrity validation.`);
    }
    if (projection.heldKobo !== 0) {
      throw new Error(`Reusable fixture ${actor.uid} has funds held for a withdrawal.`);
    }
    const index = actor.role === 'student'
      ? pool.students.findIndex((candidate) => candidate.uid === actor.uid)
      : -1;
    if (index >= 0 && projection.availableKobo / 100 < requiredBalances.get(index)) {
      throw new Error(`Reusable student ${actor.uid} was not replenished to its requirement.`);
    }
    return {
      uid: actor.uid,
      displayName: actor.displayName,
      email: actor.email,
      password: actor.password,
      pin: actor.pin,
      token,
      role: actor.role,
      ...actorOpeningState(actor, data, projection),
    };
  });
  const manifest = {
    schemaVersion: 1,
    manifestType: 'payment-admission-ab-fixtures',
    projectId: context.projectId,
    apiBaseUrl: context.apiBaseUrl,
    campaignId: context.campaignId,
    fixturePoolId: profileResult.profile.fixturePoolId,
    releaseSha: context.releaseSha,
    profileSha256: profileResult.sha256,
    sourceFixtureSha256: sha256(sourceText),
    createdAt: new Date().toISOString(),
    students: refreshed.filter((actor) => actor.role === 'student'),
    drivers: refreshed.filter((actor) => actor.role === 'driver'),
    fundingEvidence,
    repairedActors: repairs,
    executionOrderSeed: execution.seed,
    executionOrder: execution.cells.map((cell) => cell.cellId),
  };
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  });
  process.stdout.write(`Reused ${pool.students.length} students and ${pool.drivers.length} drivers in confirmed staging.\n`);
  process.stdout.write(`Repaired actors: ${repairs.length}; replenished students: ${fundingEvidence.filter((item) => !item.skipped).length}.\n`);
  process.stdout.write(`Secret campaign fixture snapshot: ${outputPath}\n`);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  APPLY_CONFIRMATION,
  actorOpeningState,
  ensureExistingActor,
  nonTerminalPaymentStudents,
};
