const { createHash } = require('node:crypto');
const { createWriteStream } = require('node:fs');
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
  assertStagingEnvironment,
  readProfile,
  validateFixtureManifest,
} = require('../loadTest/qrPaymentLoad');

function hash(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function timestampMs(value) {
  return value && typeof value.toMillis === 'function' ? value.toMillis() : null;
}

async function main() {
  const { values } = parseArgs({ options: {
    fixtures: { type: 'string' },
    profile: { type: 'string', default: path.resolve(__dirname, '../../load-tests/qr-payment-profile.json') },
    output: { type: 'string' },
    duration: { type: 'string', default: '3600' },
  } });
  const context = assertStagingEnvironment(process.env);
  if (!values.fixtures) throw new Error('--fixtures is required.');
  const durationSeconds = Number(values.duration);
  if (!Number.isSafeInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 14400) {
    throw new Error('--duration must be from 1 to 14400 seconds.');
  }
  const apiKey = String(process.env.FIREBASE_WEB_API_KEY ?? '').trim();
  if (!apiKey) throw new Error('FIREBASE_WEB_API_KEY is required.');
  const { profile, sha256: profileSha256 } = await readProfile(values.profile);
  if (process.env.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileSha256) {
    throw new Error('LOAD_TEST_CONFIRM_PROFILE_SHA256 must match the selected profile.');
  }
  const fixtures = JSON.parse((await readFile(values.fixtures, 'utf8')).replace(/^\uFEFF/, ''));
  validateFixtureManifest({ fixtures, profile, context, profileSha256 });
  const outputPath = path.resolve(
    values.output ?? path.join(__dirname, '../../load-tests/results', `${context.runId}-driver-observer.ndjson`)
  );
  await mkdir(path.dirname(outputPath), { recursive: true });
  const stream = createWriteStream(outputPath, { flags: 'wx', mode: 0o600 });
  const write = (event) => stream.write(`${JSON.stringify({
    observedAt: new Date().toISOString(),
    observedAtMs: Date.now(),
    runId: context.runId,
    ...event,
  })}\n`);
  const clients = [];
  const historyCheckpointPromises = [];
  let stopping = false;
  let listenerFailure = null;
  let requestFinish;
  const finishRequested = new Promise((resolve) => { requestFinish = resolve; });
  async function stop(reason) {
    if (stopping) return;
    stopping = true;
    write({ event: 'observer_stopping', reason });
    for (const client of clients) {
      for (const unsubscribe of client.unsubscribes) unsubscribe();
      await signOut(client.auth).catch(() => {});
      await deleteApp(client.app).catch(() => {});
    }
    await new Promise((resolve) => stream.end(resolve));
  }
  process.once('SIGINT', () => requestFinish('SIGINT'));
  process.once('SIGTERM', () => requestFinish('SIGTERM'));
  function failListener(kind, driver, error) {
    listenerFailure ??= { kind, driverIndex: driver.index, code: error?.code ?? 'unknown' };
    write({ event: `${kind}_listener_error`, driverIndex: driver.index,
      driverUidSha256: driver.hash, code: error?.code ?? 'unknown' });
    requestFinish('listener_error');
  }
  function scheduleDistributedTenHistoryCheckpoint({ firestore, actor, driver }) {
    if (!profile.distributedUsersPerDriver.includes(10) ||
        driver.distributedTenCheckpointScheduled) return;
    driver.distributedTenCheckpointScheduled = true;
    const promise = (async () => {
      await new Promise((resolve) => setTimeout(
        resolve,
        (profile.requestTimeoutSeconds + 5) * 1000
      ));
      const history = await getDocs(query(
        collection(firestore, 'wallet_transactions'),
        where('activityOwnerId', '==', actor.uid),
        orderBy('createdAt', 'desc'),
        orderBy(documentId(), 'desc'),
        limit(20)
      ));
      const phasePrefix = `lt_${context.runId}_distributed_10_`;
      const phaseTransactions = history.docs.filter((row) =>
        String(row.data()?.clientRequestId ?? '').startsWith(phasePrefix));
      const passed = phaseTransactions.length === 10;
      write({
        event: 'driver_distributed_10_history_checkpoint',
        driverIndex: driver.index,
        driverUidSha256: driver.hash,
        expected: 10,
        found: phaseTransactions.length,
        passed,
        transactions: phaseTransactions.map((row) => ({
          txId: row.id,
          clientRequestId: row.data().clientRequestId,
          createdAtMs: timestampMs(row.data().createdAt),
        })),
      });
      if (!passed) {
        listenerFailure ??= {
          kind: 'driver_distributed_10_history',
          driverIndex: driver.index,
          code: 'incomplete_history',
        };
        requestFinish('history_checkpoint_failed');
      }
    })().catch((error) => failListener('driver_distributed_10_history', driver, error));
    historyCheckpointPromises.push(promise);
  }
  const observedDrivers = fixtures.drivers.slice(0, profile.observedDriverCount);
  try {
    for (let index = 0; index < observedDrivers.length; index += 1) {
      const actor = observedDrivers[index];
      const app = initializeApp({
        apiKey,
        authDomain: `${context.projectId}.firebaseapp.com`,
        projectId: context.projectId,
      }, `qr-load-observer-${context.runId}-${index}`);
      const auth = getAuth(app);
      await signInWithEmailAndPassword(auth, actor.email, actor.password);
      const firestore = getFirestore(app);
      const driver = { index, hash: hash(actor.uid), walletFromCache: false,
        activityFromCache: false, distributedTenCheckpointScheduled: false };
      const unsubscribes = [];
      unsubscribes.push(onSnapshot(
        doc(firestore, 'wallets', actor.uid),
        { includeMetadataChanges: true },
        (snapshot) => {
          if (snapshot.metadata.hasPendingWrites) return;
          if (snapshot.metadata.fromCache) {
            if (!driver.walletFromCache) write({ event: 'driver_wallet_cache_entered',
              driverIndex: driver.index, driverUidSha256: driver.hash });
            driver.walletFromCache = true;
            return;
          }
          if (driver.walletFromCache) write({ event: 'driver_wallet_server_resumed',
            driverIndex: driver.index, driverUidSha256: driver.hash });
          driver.walletFromCache = false;
          const data = snapshot.data() ?? {};
          const updatedAtMs = timestampMs(data.updatedAt);
          write({
            event: 'driver_wallet_server_snapshot', driverIndex: driver.index,
            driverUidSha256: driver.hash, availableBalance: data.availableBalance ?? null,
            walletVersion: data.walletVersion ?? null, updatedAtMs,
            listenerDelayMs: updatedAtMs == null ? null : Math.max(0, Date.now() - updatedAtMs),
          });
        },
        (error) => failListener('driver_wallet', driver, error)
      ));
      const activityQuery = query(
        collection(firestore, 'wallet_transactions'),
        where('activityOwnerId', '==', actor.uid),
        orderBy('createdAt', 'desc'),
        orderBy(documentId(), 'desc'),
        limit(6)
      );
      unsubscribes.push(onSnapshot(
        activityQuery,
        { includeMetadataChanges: true },
        (snapshot) => {
          if (snapshot.metadata.hasPendingWrites) return;
          if (snapshot.metadata.fromCache) {
            if (!driver.activityFromCache) write({ event: 'driver_activity_cache_entered',
              driverIndex: driver.index, driverUidSha256: driver.hash });
            driver.activityFromCache = true;
            return;
          }
          if (driver.activityFromCache) write({ event: 'driver_activity_server_resumed',
            driverIndex: driver.index, driverUidSha256: driver.hash });
          driver.activityFromCache = false;
          const transactions = snapshot.docs.map((row) => ({
            txId: row.id,
            clientRequestId: row.data().clientRequestId ?? null,
            createdAtMs: timestampMs(row.data().createdAt),
            listenerDelayMs: timestampMs(row.data().createdAt) == null
              ? null : Math.max(0, Date.now() - timestampMs(row.data().createdAt)),
          }));
          write({
            event: 'driver_activity_server_snapshot', driverIndex: driver.index,
            driverUidSha256: driver.hash,
            transactions,
          });
          if (transactions.some((transaction) => String(transaction.clientRequestId ?? '')
            .startsWith(`lt_${context.runId}_distributed_10_`))) {
            scheduleDistributedTenHistoryCheckpoint({ firestore, actor, driver });
          }
        },
        (error) => failListener('driver_activity', driver, error)
      ));
      clients.push({ app, auth, firestore, actor, driver, unsubscribes });
    }
    write({ event: 'observer_ready', driverCount: clients.length, profileSha256 });
    const reason = await Promise.race([
      finishRequested,
      new Promise((resolve) =>
        setTimeout(() => resolve('duration_complete'), durationSeconds * 1000)),
    ]);
    await Promise.all(historyCheckpointPromises);
    if (profile.distributedUsersPerDriver.includes(10)) {
      const missingCheckpoint = clients.find((client) =>
        !client.driver.distributedTenCheckpointScheduled);
      if (missingCheckpoint) {
        listenerFailure ??= {
          kind: 'driver_distributed_10_history',
          driverIndex: missingCheckpoint.driver.index,
          code: 'checkpoint_not_observed',
        };
      }
    }
    for (const client of clients) {
      try {
        const history = await getDocs(query(
          collection(client.firestore, 'wallet_transactions'),
          where('activityOwnerId', '==', client.actor.uid),
          orderBy('createdAt', 'desc'),
          orderBy(documentId(), 'desc'),
          limit(50)
        ));
        write({
          event: 'driver_final_history', driverIndex: client.driver.index,
          driverUidSha256: client.driver.hash,
          transactions: history.docs.map((row) => ({
            txId: row.id,
            clientRequestId: row.data().clientRequestId ?? null,
            createdAtMs: timestampMs(row.data().createdAt),
          })),
        });
      } catch (error) {
        listenerFailure ??= { kind: 'driver_final_history', driverIndex: client.driver.index,
          code: error?.code ?? 'unknown' };
        write({ event: 'driver_final_history_error', driverIndex: client.driver.index,
          driverUidSha256: client.driver.hash, code: error?.code ?? 'unknown' });
      }
    }
    write({ event: 'observer_completed', driverCount: clients.length,
      passed: listenerFailure == null, listenerFailure });
    await stop(reason);
    if (listenerFailure != null) process.exitCode = 1;
  } catch (error) {
    await stop('fatal_error');
    throw error;
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
