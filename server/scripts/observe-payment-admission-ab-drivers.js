const { createHash } = require('node:crypto');
const { createWriteStream, existsSync } = require('node:fs');
const { mkdir, readFile } = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');

const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, signInWithEmailAndPassword, signOut } = require('firebase/auth');
const {
  collection,
  documentId,
  doc,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} = require('firebase/firestore');

const {
  assertStagingCampaignEnvironment,
  readProfile,
} = require('../loadTest/paymentAdmissionAb');
const { validateCampaignFixtures } = require('./prepare-payment-admission-ab-cell');

function shortHash(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function timestampMs(value) {
  return value && typeof value.toMillis === 'function' ? value.toMillis() : null;
}

async function main() {
  const { values } = parseArgs({ options: {
    profile: {
      type: 'string',
      default: path.resolve(__dirname, '../../load-tests/payment-admission-ab-profile.json'),
    },
    fixtures: { type: 'string' },
    expected: { type: 'string' },
    output: { type: 'string' },
    duration: { type: 'string', default: '180' },
  } });
  if (!values.fixtures || !values.expected) throw new Error('--fixtures and --expected are required.');
  const durationSeconds = Number(values.duration);
  if (!Number.isSafeInteger(durationSeconds) || durationSeconds < 30 || durationSeconds > 900) {
    throw new Error('--duration must be an integer from 30 to 900 seconds.');
  }
  const context = assertStagingCampaignEnvironment(process.env);
  const profileResult = await readProfile(path.resolve(values.profile));
  if (process.env.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileResult.sha256) {
    throw new Error('LOAD_TEST_CONFIRM_PROFILE_SHA256 must match the A/B profile.');
  }
  const fixtures = JSON.parse((await readFile(values.fixtures, 'utf8')).replace(/^\uFEFF/, ''));
  validateCampaignFixtures({
    fixtures,
    context,
    profile: profileResult.profile,
    profileSha256: profileResult.sha256,
  });
  const expectedText = await readFile(values.expected, 'utf8');
  const expectedManifestSha256 = createHash('sha256').update(expectedText).digest('hex');
  const expected = JSON.parse(expectedText.replace(/^\uFEFF/, ''));
  if (expected?.manifestType !== 'payment-admission-ab-expected-cell' ||
      expected.campaignId !== context.campaignId || expected.releaseSha !== context.releaseSha ||
      expected.profileSha256 !== profileResult.sha256 || !Array.isArray(expected.payments)) {
    throw new Error('Expected manifest does not match the confirmed observer campaign.');
  }
  const firebaseApiKey = String(process.env.FIREBASE_WEB_API_KEY ?? '').trim();
  if (!firebaseApiKey) throw new Error('FIREBASE_WEB_API_KEY is required.');
  const outputPath = path.resolve(values.output ?? path.join(
    __dirname,
    '../../load-tests/results',
    `payment-admission-ab-${context.campaignId}`,
    expected.cell.cellId,
    'driver-observer.ndjson'
  ));
  await mkdir(path.dirname(outputPath), { recursive: true });
  if (existsSync(outputPath)) throw new Error(`Observer evidence already exists: ${outputPath}`);
  const stream = createWriteStream(outputPath, { flags: 'wx', mode: 0o600 });
  await new Promise((resolve, reject) => {
    stream.once('open', resolve);
    stream.once('error', reject);
  });
  const write = (event) => stream.write(`${JSON.stringify({
    observedAt: new Date().toISOString(),
    observedAtMs: Date.now(),
    campaignId: context.campaignId,
    cellId: expected.cell.cellId,
    execution: expected.execution ?? 1,
    releaseSha: context.releaseSha,
    profileSha256: profileResult.sha256,
    expectedManifestSha256,
    ...event,
  })}\n`);
  const expectedByDriver = new Map();
  for (const payment of expected.payments) {
    if (!expectedByDriver.has(payment.driverId)) expectedByDriver.set(payment.driverId, new Set());
    expectedByDriver.get(payment.driverId).add(payment.clientRequestId);
  }
  const clients = [];
  let listenerFailure = null;
  let finish;
  const finishRequested = new Promise((resolve) => { finish = resolve; });
  process.once('SIGINT', () => finish('SIGINT'));
  process.once('SIGTERM', () => finish('SIGTERM'));
  function listenerError(kind, actor, error) {
    listenerFailure ??= { kind, driver: shortHash(actor.uid), code: error?.code ?? 'unknown' };
    write({ event: `${kind}_listener_error`, driver: shortHash(actor.uid), code: error?.code ?? 'unknown' });
    finish('listener_error');
  }
  try {
    for (let index = 0; index < profileResult.profile.observedDriverCount; index += 1) {
      const actor = fixtures.drivers[index];
      const app = initializeApp({
        apiKey: firebaseApiKey,
        authDomain: `${context.projectId}.firebaseapp.com`,
        projectId: context.projectId,
      }, `ab-observer-${context.campaignId}-${expected.cell.ordinal}-${index}`);
      const auth = getAuth(app);
      await signInWithEmailAndPassword(auth, actor.email, actor.password);
      const firestore = getFirestore(app);
      const unsubscribes = [];
      unsubscribes.push(onSnapshot(
        doc(firestore, 'wallets', actor.uid),
        { includeMetadataChanges: true },
        (snapshot) => {
          if (snapshot.metadata.hasPendingWrites || snapshot.metadata.fromCache) return;
          const data = snapshot.data() ?? {};
          write({
            event: 'driver_wallet_server_snapshot',
            driverIndex: index,
            driver: shortHash(actor.uid),
            availableBalance: data.availableBalance ?? null,
            walletVersion: data.walletVersion ?? null,
            updatedAtMs: timestampMs(data.updatedAt),
          });
        },
        (error) => listenerError('driver_wallet', actor, error)
      ));
      unsubscribes.push(onSnapshot(
        query(
          collection(firestore, 'wallet_transactions'),
          where('activityOwnerId', '==', actor.uid),
          orderBy('createdAt', 'desc'),
          orderBy(documentId(), 'desc'),
          limit(20)
        ),
        { includeMetadataChanges: true },
        (snapshot) => {
          if (snapshot.metadata.hasPendingWrites || snapshot.metadata.fromCache) return;
          const wanted = expectedByDriver.get(actor.uid) ?? new Set();
          const observed = snapshot.docs
            .map((row) => row.data()?.clientRequestId)
            .filter((id) => wanted.has(id));
          write({
            event: 'driver_activity_server_snapshot',
            driverIndex: index,
            driver: shortHash(actor.uid),
            expectedCount: wanted.size,
            observedCount: new Set(observed).size,
          });
        },
        (error) => listenerError('driver_activity', actor, error)
      ));
      clients.push({ actor, app, auth, firestore, unsubscribes });
    }
    write({ event: 'observer_ready', driverCount: clients.length });
    const stopReason = await Promise.race([
      finishRequested,
      new Promise((resolve) => setTimeout(() => resolve('duration_complete'), durationSeconds * 1000)),
    ]);
    const driverResults = [];
    for (const client of clients) {
      const wanted = expectedByDriver.get(client.actor.uid) ?? new Set();
      const history = await getDocs(query(
        collection(client.firestore, 'wallet_transactions'),
        where('activityOwnerId', '==', client.actor.uid),
        orderBy('createdAt', 'desc'),
        orderBy(documentId(), 'desc'),
        limit(50)
      ));
      const found = new Set(history.docs
        .map((row) => row.data()?.clientRequestId)
        .filter((id) => wanted.has(id)));
      const missing = [...wanted].filter((id) => !found.has(id));
      if (missing.length > 0) listenerFailure ??= {
        kind: 'driver_final_history', driver: shortHash(client.actor.uid),
        code: 'missing_expected_payments', missingCount: missing.length,
      };
      driverResults.push({
        driver: shortHash(client.actor.uid),
        expectedCount: wanted.size,
        foundCount: found.size,
        passed: missing.length === 0,
      });
    }
    write({
      event: 'observer_completed',
      stopReason,
      passed: listenerFailure == null,
      listenerFailure,
      driverResults,
    });
    if (listenerFailure != null) process.exitCode = 2;
  } finally {
    for (const client of clients) {
      for (const unsubscribe of client.unsubscribes) unsubscribe();
      await signOut(client.auth).catch(() => {});
      await deleteApp(client.app).catch(() => {});
    }
    await new Promise((resolve) => stream.end(resolve));
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
