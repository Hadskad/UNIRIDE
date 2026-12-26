const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const API = 'https://uniride-api-staging.onrender.com';
const PROJECT = 'uniride-staging';
const RUN_ID = 'inspectonly';
const RELEASE_SHA = '0000000';

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function actor(role, index, openingBalanceNgn) {
  return {
    uid: `loadtest_${RUN_ID}_${role}_${String(index + 1).padStart(5, '0')}`,
    role,
    pin: '0000',
    token: 'offline-inspect-token',
    openingBalanceNgn,
  };
}

async function inspect({ script, profileFile, temporaryDirectory }) {
  const profilePath = path.resolve(__dirname, profileFile);
  const profileText = await readFile(profilePath, 'utf8');
  const profile = JSON.parse(profileText.replace(/^\uFEFF/, ''));
  const profileSha256 = sha256(profileText);
  const fixturePath = path.join(temporaryDirectory, `${path.basename(script)}-fixtures.json`);
  await writeFile(fixturePath, JSON.stringify({
    schemaVersion: 2,
    projectId: PROJECT,
    runId: RUN_ID,
    releaseSha: RELEASE_SHA,
    profileSha256,
    students: Array.from({ length: profile.minimumStudents }, (_, index) =>
      actor('student', index, profile.openingBalanceNgn)),
    drivers: Array.from({ length: profile.driverCount }, (_, index) => actor('driver', index, 0)),
  }), 'utf8');
  const result = spawnSync('k6', [
    'inspect', '--include-system-env-vars', path.resolve(__dirname, script),
  ], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      LOAD_TEST_TARGET_ENV: 'staging',
      RELEASE_ENV: 'staging',
      LOAD_TEST_CONFIRM_RELEASE_ENV: 'staging',
      API_BASE_URL: API,
      LOAD_TEST_CONFIRM_API_BASE_URL: API,
      LOAD_TEST_FIREBASE_PROJECT_ID: PROJECT,
      LOAD_TEST_CONFIRM_PROJECT: PROJECT,
      LOAD_TEST_RUN_ID: RUN_ID,
      LOAD_TEST_RELEASE_SHA: RELEASE_SHA,
      LOAD_TEST_CONFIRM_PROFILE_SHA256: profileSha256,
      LOAD_TEST_QR_PROFILE: profilePath,
      LOAD_TEST_WALLET_FIXTURES: fixturePath,
      ...(script.includes('reliability') ? { LOAD_TEST_RELIABILITY_MODE: 'timeout' } : {}),
    },
  });
  if (result.status !== 0) {
    throw new Error(`${script} failed k6 inspect:\n${result.stderr || result.stdout}`);
  }
  process.stdout.write(`${script}: k6 inspect passed.\n`);
}

async function inspectConnectionProbe() {
  const profilePath = path.resolve(__dirname, 'connection-admission-profile.json');
  const profileText = await readFile(profilePath, 'utf8');
  const profileSha256 = sha256(profileText);
  const result = spawnSync('k6', [
    'inspect', '--include-system-env-vars',
    path.resolve(__dirname, 'connection-admission-probe.js'),
  ], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      LOAD_TEST_TARGET_ENV: 'loopback',
      CONNECTION_PROBE_TARGET_KIND: 'loopback',
      CONNECTION_PROBE_BASE_URL: 'http://127.0.0.1:8787',
      CONNECTION_PROBE_CONFIRM_BASE_URL: 'http://127.0.0.1:8787',
      CONNECTION_PROBE_CONFIRM: 'loopback-only',
      CONNECTION_PROBE_RUN_ID: 'inspectonly',
      CONNECTION_PROBE_RELEASE_SHA: 'local',
      CONNECTION_PROBE_GENERATOR_ID: 'inspect-host',
      CONNECTION_PROBE_PROFILE: profilePath,
      CONNECTION_PROBE_PROFILE_SHA256: profileSha256,
      CONNECTION_PROBE_MODE: 'cold',
      CONNECTION_PROBE_CONCURRENCY: '2',
      CONNECTION_PROBE_REPETITION: '1',
      CONNECTION_PROBE_SUMMARY_PATH: path.resolve(__dirname, 'results/inspectonly.json'),
    },
  });
  if (result.status !== 0) {
    throw new Error(`connection-admission-probe.js failed k6 inspect:\n${result.stderr || result.stdout}`);
  }
  process.stdout.write('connection-admission-probe.js: k6 inspect passed.\n');
}

async function inspectPaymentAdmissionAb(temporaryDirectory) {
  const profilePath = path.resolve(__dirname, 'payment-admission-ab-profile.json');
  const profileText = await readFile(profilePath, 'utf8');
  const profileSha256 = sha256(profileText);
  const releaseSha = '0'.repeat(40);
  const cell = {
    ordinal: 0, cellId: 'i1-laptop-single-cold-u300-r1', apiInstances: 1,
    conditional: false, topology: 'laptop-single', mode: 'cold',
    phase: 'distributed_6', usersPerDriver: 6, totalUsers: 300, repetition: 1,
  };
  const shard = {
    schemaVersion: 1,
    manifestType: 'payment-admission-ab-secret-shard',
    projectId: PROJECT,
    apiBaseUrl: API,
    campaignId: RUN_ID,
    fixturePoolId: 'morning',
    releaseSha,
    profileSha256,
    cell,
    generatorIndex: 0,
    generatorCount: 1,
    payments: [{
      clientRequestId: `lt_${RUN_ID}_distributed_6_0`,
      requestId: `lt-${RUN_ID}-distributed_6-0`,
      globalSequence: 0,
      driverIndex: 0,
      driverId: 'loadtest_morning_driver_00001',
      amount: 50,
      driverAmount: 50,
      serviceChargeAmount: 10,
      walletDebitAmount: 60,
      studentToken: 'offline-inspect-token',
      studentPin: '1234',
    }],
  };
  const shardText = `${JSON.stringify(shard)}\n`;
  const shardPath = path.join(temporaryDirectory, 'payment-admission-ab-shard.json');
  await writeFile(shardPath, shardText, 'utf8');
  const result = spawnSync('k6', [
    'inspect', '--include-system-env-vars',
    path.resolve(__dirname, 'payment-admission-ab-flow.js'),
  ], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      LOAD_TEST_TARGET_ENV: 'staging',
      RELEASE_ENV: 'staging',
      LOAD_TEST_CONFIRM_RELEASE_ENV: 'staging',
      API_BASE_URL: API,
      LOAD_TEST_CONFIRM_API_BASE_URL: API,
      LOAD_TEST_FIREBASE_PROJECT_ID: PROJECT,
      LOAD_TEST_CONFIRM_PROJECT: PROJECT,
      LOAD_TEST_RUN_ID: RUN_ID,
      LOAD_TEST_RELEASE_SHA: releaseSha,
      LOAD_TEST_CONFIRM_PROFILE_SHA256: profileSha256,
      LOAD_TEST_AB_PROFILE: profilePath,
      LOAD_TEST_AB_SHARD: shardPath,
      LOAD_TEST_AB_CONFIRM_SHARD_SHA256: sha256(shardText),
      LOAD_TEST_AB_GENERATOR_ID: 'inspect-host',
      LOAD_TEST_AB_BURST_EPOCH_MS: String(Date.now() + 300000),
      LOAD_TEST_AB_CLOCK_OFFSET_MS: '0',
      LOAD_TEST_AB_SUMMARY_PATH: path.join(temporaryDirectory, 'ab-summary.json'),
    },
  });
  if (result.status !== 0) {
    throw new Error(`payment-admission-ab-flow.js failed k6 inspect:\n${result.stderr || result.stdout}`);
  }
  process.stdout.write('payment-admission-ab-flow.js: k6 inspect passed.\n');
}

async function main() {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'uniride-qr-k6-inspect-'));
  try {
    await inspect({
      script: 'qr-payment-flow.js',
      profileFile: 'qr-payment-profile.json',
      temporaryDirectory,
    });
    await inspect({
      script: 'qr-payment-reliability.js',
      profileFile: 'qr-payment-reliability-profile.json',
      temporaryDirectory,
    });
    await inspectConnectionProbe();
    await inspectPaymentAdmissionAb(temporaryDirectory);
  } finally {
    const resolved = path.resolve(temporaryDirectory);
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)) {
      throw new Error('Refusing to remove an unexpected temporary path.');
    }
    await rm(resolved, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
