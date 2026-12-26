const { createHmac } = require('node:crypto');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');

const {
  assertStagingEnvironment,
  readProfile,
  validateFixtureManifest,
} = require('../loadTest/qrPaymentLoad');

const APPLY_CONFIRMATION = 'provision-and-fund-staging-fixtures';

function required(value, name) {
  const normalized = String(value ?? '').trim();
  if (!normalized) throw new Error(`${name} is required.`);
  return normalized;
}

function actorSecret(secret, runId, role, index, kind) {
  return createHmac('sha256', secret)
    .update(`${runId}:${role}:${index}:${kind}`)
    .digest();
}

function actorPin(secret, runId, role, index) {
  const bytes = actorSecret(secret, runId, role, index, 'pin');
  return String(bytes.readUInt32BE(0) % 10000).padStart(4, '0');
}

function actorPassword(secret, runId, role, index) {
  return `Lt!${actorSecret(secret, runId, role, index, 'password').toString('base64url').slice(0, 28)}`;
}

function fixtureFundingPlan(wallet, requiredOpeningBalanceNgn) {
  const availableBalance = wallet?.availableBalance ?? 0;
  const walletVersion = wallet?.walletVersion ?? 0;
  if (!Number.isSafeInteger(availableBalance) || availableBalance < 0 ||
      !Number.isSafeInteger(walletVersion) || walletVersion < 0) {
    throw new Error('Fixture wallet has invalid funding state.');
  }
  if (availableBalance >= requiredOpeningBalanceNgn) {
    return { required: false, amount: 0, fundingSequence: walletVersion };
  }
  return {
    required: true,
    amount: Math.max(110, requiredOpeningBalanceNgn - availableBalance),
    fundingSequence: walletVersion,
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mapWithConcurrency(values, concurrency, callback) {
  let cursor = 0;
  const results = new Array(values.length);
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor++;
      results[index] = await callback(values[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function fetchJson(url, { method = 'GET', token = null, body = null, timeoutMs = 25000 } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      accept: 'application/json',
      ...(body == null ? {} : { 'content-type': 'application/json' }),
      ...(token == null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: body == null ? undefined : JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let value = null;
  try { value = text ? JSON.parse(text) : null; } catch { /* reported below */ }
  return { response, value };
}

async function signIn({ apiKey, email, password }) {
  const { response, value } = await fetchJson(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
    { method: 'POST', body: { email, password, returnSecureToken: true }, timeoutMs: 20000 }
  );
  if (response.status !== 200 || !value?.idToken) {
    throw new Error(`Staging Firebase sign-in failed for a fixture (${response.status}).`);
  }
  return value.idToken;
}

async function ensurePinViaApi({ baseUrl, token, pin, actor, wallets, verifyPin }) {
  if (typeof verifyPin !== 'function') throw new Error('verifyPin is required.');
  const status = await fetchJson(`${baseUrl}/wallet/pin/status`, {
    token,
    timeoutMs: 10000,
  });
  if (status.response.status !== 200 || typeof status.value?.pinSet !== 'boolean') {
    throw new Error(`Wallet PIN status failed for fixture ${actor.uid} (${status.response.status}).`);
  }
  if (!status.value.pinSet) {
    const setup = await fetchJson(`${baseUrl}/wallet/pin/setup`, {
      method: 'POST',
      token,
      body: { pin },
      timeoutMs: 20000,
    });
    if (setup.response.status !== 200 || setup.value?.pinSet !== true) {
      throw new Error(`Wallet PIN setup failed for fixture ${actor.uid} (${setup.response.status}).`);
    }
  }
  const security = await wallets.getWalletSecurity(actor.uid);
  if (!await verifyPin(pin, security)) {
    throw new Error(`Fixture ${actor.uid} does not have the deterministic wallet PIN.`);
  }
}

async function waitForCreditedFunding({
  baseUrl, token, runId, actorIndex, amount, fundingSequence,
}) {
  const clientRequestId = `ltfund_${runId}_${String(actorIndex).padStart(5, '0')}_${fundingSequence}`;
  const created = await fetchJson(`${baseUrl}/wallet/funding/intents`, {
    method: 'POST', token, timeoutMs: 30000,
    body: {
      amount,
      currency: 'NGN',
      method: 'bank_transfer',
      clientRequestId,
      contactEmail: `loadtest.${runId}.${actorIndex}@example.com`,
    },
  });
  if (![200, 201, 202].includes(created.response.status) || !created.value?.intent?.intentId) {
    throw new Error(`Funding initiation failed for fixture ${actorIndex} (${created.response.status}).`);
  }
  let intent = created.value.intent;
  const intentId = intent.intentId;
  if (intent.status !== 'CREDITED') {
    await delay(15000);
    const checked = await fetchJson(
      `${baseUrl}/wallet/funding/intents/${encodeURIComponent(intentId)}/check`,
      { method: 'POST', token, body: {}, timeoutMs: 15000 }
    );
    if (![200, 202].includes(checked.response.status)) {
      throw new Error(`Funding verification failed for fixture ${actorIndex} (${checked.response.status}).`);
    }
    intent = checked.value?.intent ?? intent;
  }
  const deadline = Date.now() + 120000;
  while (intent.status !== 'CREDITED' && Date.now() < deadline) {
    if (['FAILED', 'REVIEW_REQUIRED'].includes(intent.status)) {
      throw new Error(`Funding entered ${intent.status} for fixture ${actorIndex}.`);
    }
    await delay(5000);
    const status = await fetchJson(
      `${baseUrl}/wallet/funding/intents/${encodeURIComponent(intentId)}`,
      { token, timeoutMs: 10000 }
    );
    if (status.response.status !== 200 || !status.value?.intent) {
      throw new Error(`Funding status failed for fixture ${actorIndex} (${status.response.status}).`);
    }
    intent = status.value.intent;
  }
  if (intent.status !== 'CREDITED') throw new Error(`Funding timed out for fixture ${actorIndex}.`);
  return { intentId, clientRequestId, creditedAmount: intent.creditedAmount };
}

async function main() {
  const { values } = parseArgs({ options: {
    apply: { type: 'boolean', default: false },
    profile: { type: 'string', default: path.resolve(__dirname, '../../load-tests/qr-payment-profile.json') },
    output: { type: 'string' },
  } });
  const context = assertStagingEnvironment(process.env);
  const { profile, sha256: profileSha256 } = await readProfile(values.profile);
  if (process.env.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileSha256) {
    throw new Error('LOAD_TEST_CONFIRM_PROFILE_SHA256 must match the selected profile.');
  }
  const studentCount = profile.minimumStudents;
  const driverCount = profile.driverCount;
  const outputPath = path.resolve(
    values.output ?? path.join(__dirname, '../../load-tests/.secrets', `${context.runId}-qr-payment-fixtures.json`)
  );
  if (!values.apply) {
    process.stdout.write(JSON.stringify({
      dryRun: true,
      projectId: context.projectId,
      apiBaseUrl: context.apiBaseUrl,
      runId: context.runId,
      releaseSha: context.releaseSha,
      profileSha256,
      studentsToProvisionAndFund: studentCount,
      driversToProvision: driverCount,
      fundingAmountPerStudentNgn: profile.openingBalanceNgn,
      outputPath,
      applyCommandRequirement: `--apply and LOAD_TEST_PREPARE_CONFIRM=${APPLY_CONFIRMATION}`,
    }, null, 2) + '\n');
    return;
  }
  if (process.env.LOAD_TEST_PREPARE_CONFIRM !== APPLY_CONFIRMATION) {
    throw new Error(`LOAD_TEST_PREPARE_CONFIRM must be exactly ${APPLY_CONFIRMATION}.`);
  }
  const fixtureSecret = required(process.env.LOAD_TEST_FIXTURE_SECRET, 'LOAD_TEST_FIXTURE_SECRET');
  if (fixtureSecret.length < 32) throw new Error('LOAD_TEST_FIXTURE_SECRET must contain at least 32 characters.');
  const firebaseApiKey = required(process.env.FIREBASE_WEB_API_KEY, 'FIREBASE_WEB_API_KEY');
  const firebase = require('../firebase');
  const auth = firebase.auth();
  const firestore = firebase.firestore();
  if (firestore.projectId !== context.projectId) {
    throw new Error('Firebase Admin is not connected to the confirmed staging project.');
  }
  const { createWalletStore } = require('../walletStore');
  const { verifyWalletPin } = require('../walletController');
  const wallets = createWalletStore({ firestore });
  const actors = [
    ...Array.from({ length: studentCount }, (_, index) => ({ role: 'student', index })),
    ...Array.from({ length: driverCount }, (_, index) => ({ role: 'driver', index })),
  ];
  const provisioned = await mapWithConcurrency(actors, 10, async ({ role, index }) => {
    const suffix = `${role}_${String(index + 1).padStart(5, '0')}`;
    const uid = `loadtest_${context.runId}_${suffix}`;
    const email = `digicamp.loadtest+${context.runId}.${suffix}@example.com`;
    const password = actorPassword(fixtureSecret, context.runId, role, index);
    const pin = actorPin(fixtureSecret, context.runId, role, index);
    const appRole = role === 'driver' ? 'rider' : 'student';
    let record;
    try {
      record = await auth.getUser(uid);
      if (record.email !== email) throw new Error(`Existing fixture ${uid} has an unexpected email.`);
      record = await auth.updateUser(uid, { password, emailVerified: true, disabled: false });
    } catch (error) {
      if (error?.code !== 'auth/user-not-found') throw error;
      record = await auth.createUser({ uid, email, password, emailVerified: true,
        displayName: `Load Test ${role} ${index + 1}` });
    }
    await auth.setCustomUserClaims(uid, {
      ...(record.customClaims ?? {}), app_role: appRole, load_test: true,
      load_test_run_id: context.runId,
    });
    await firestore.collection('users').doc(uid).set({
      uid, email, name: `Load Test ${role} ${index + 1}`, role: appRole,
      loadTestRunId: context.runId, updatedAt: new Date(),
      ...(role === 'driver' ? { plateNumber: `LT${String(index + 1).padStart(4, '0')}` } : {}),
    }, { merge: true });
    await wallets.ensureWallet({ userId: uid, role: appRole });
    if (role === 'driver') {
      await wallets.ensureDriverPaymentProfile({
        driverId: uid,
        displayName: `Load Test Driver ${index + 1}`,
        vehicleLabel: 'Load Test Vehicle',
        plateNumber: `LT${String(index + 1).padStart(4, '0')}`,
      });
      const profile = await wallets.getDriverPaymentProfile(uid);
      if (profile?.isActive !== true || profile?.canReceivePayment !== true) {
        throw new Error(`Fixture driver ${uid} is not active for QR payments.`);
      }
    }
    return { uid, email, password, pin, role, index };
  });
  const students = provisioned.filter((actor) => actor.role === 'student');
  const drivers = provisioned.filter((actor) => actor.role === 'driver');
  const authenticatedActors = await mapWithConcurrency(provisioned, 20, async (actor) => ({
    ...actor,
    token: await signIn({ apiKey: firebaseApiKey, email: actor.email, password: actor.password }),
  }));
  await mapWithConcurrency(authenticatedActors, 10, async (actor) => ensurePinViaApi({
    baseUrl: context.apiBaseUrl,
    token: actor.token,
    pin: actor.pin,
    actor,
    wallets,
    verifyPin: verifyWalletPin,
  }));
  const initialTokens = authenticatedActors.filter((actor) => actor.role === 'student');
  const startsPerMinute = Number(process.env.LOAD_TEST_FUNDING_STARTS_PER_MINUTE ?? 30);
  if (!Number.isSafeInteger(startsPerMinute) || startsPerMinute < 1 || startsPerMinute > 60) {
    throw new Error('LOAD_TEST_FUNDING_STARTS_PER_MINUTE must be from 1 to 60.');
  }
  const fundingEvidence = await Promise.all(initialTokens.map(async (actor, index) => {
    await delay(Math.floor(index * 60000 / startsPerMinute));
    const wallet = await wallets.getWallet(actor.uid);
    const fundingPlan = fixtureFundingPlan(wallet, profile.openingBalanceNgn);
    if (!fundingPlan.required) {
      return { skipped: true, reason: 'already_funded', actorIndex: index };
    }
    return waitForCreditedFunding({
      baseUrl: context.apiBaseUrl,
      token: actor.token,
      runId: context.runId,
      actorIndex: index,
      amount: fundingPlan.amount,
      fundingSequence: fundingPlan.fundingSequence,
    });
  }));
  const finalActors = await mapWithConcurrency([...students, ...drivers], 20, async (actor) => {
    const token = await signIn({ apiKey: firebaseApiKey, email: actor.email, password: actor.password });
    const wallet = await wallets.getWallet(actor.uid);
    const expectedRole = actor.role === 'driver' ? 'rider' : 'student';
    if (!wallet || wallet.currency !== 'NGN' || wallet.role !== expectedRole) {
      throw new Error(`Fixture wallet is missing or has the wrong role for ${actor.uid}.`);
    }
    if (actor.role === 'student' && wallet.availableBalance < profile.openingBalanceNgn) {
      throw new Error(`Fixture student ${actor.uid} was not fully funded.`);
    }
    return {
      uid: actor.uid,
      displayName: actor.role === 'driver'
        ? `Load Test Driver ${actor.index + 1}`
        : `Load Test student ${actor.index + 1}`,
      email: actor.email,
      password: actor.password,
      pin: actor.pin,
      token,
      role: actor.role,
      openingBalanceNgn: wallet.availableBalance,
      openingPendingWithdrawalNgn: wallet.pendingWithdrawalBalance ?? 0,
      openingFractionalKobo: wallet.fractionalRemainderKobo ?? 0,
      openingWalletVersion: wallet.walletVersion ?? 0,
      openingTotalSpentNgn: wallet.totalSpent ?? 0,
      openingTotalReceivedNgn: wallet.totalReceived ?? 0,
    };
  });
  const manifest = {
    schemaVersion: 2,
    projectId: context.projectId,
    apiBaseUrl: context.apiBaseUrl,
    runId: context.runId,
    releaseSha: context.releaseSha,
    profileSha256,
    createdAt: new Date().toISOString(),
    students: finalActors.filter((actor) => actor.role === 'student'),
    drivers: finalActors.filter((actor) => actor.role === 'driver'),
    fundingEvidence,
  };
  validateFixtureManifest({ fixtures: manifest, profile, context, profileSha256 });
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  process.stdout.write(`Prepared ${students.length} students and ${drivers.length} drivers in confirmed staging.\n`);
  process.stdout.write(`Secret fixture manifest: ${outputPath}\n`);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  actorPassword,
  actorPin,
  ensurePinViaApi,
  fetchJson,
  fixtureFundingPlan,
  mapWithConcurrency,
  signIn,
  waitForCreditedFunding,
};
