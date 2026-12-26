import { fail, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { SharedArray } from 'k6/data';
import { Counter, Rate, Trend } from 'k6/metrics';
import crypto from 'k6/crypto';

const STAGING_API = 'https://uniride-api-staging.onrender.com';
const STAGING_PROJECT = 'uniride-staging';
const RUN_ID_PATTERN = /^[a-z0-9]{1,20}$/;
const SHA_PATTERN = /^[a-f0-9]{7,40}$/;
const profilePath = __ENV.LOAD_TEST_QR_PROFILE || './qr-payment-profile.json';
const fixturesPath = __ENV.LOAD_TEST_WALLET_FIXTURES || './.secrets/qr-payment-fixtures.json';
const profileText = open(profilePath);
const profile = JSON.parse(profileText);
const profileSha256 = crypto.sha256(profileText, 'hex');
const base = __ENV.API_BASE_URL;
const project = __ENV.LOAD_TEST_FIREBASE_PROJECT_ID;
const runId = __ENV.LOAD_TEST_RUN_ID;
const releaseSha = __ENV.LOAD_TEST_RELEASE_SHA;

function integer(value, name, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}.`);
  }
  return value;
}

function positiveIntegerArray(value, name, maximum) {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${name} must not be empty.`);
  const seen = new Set();
  for (const item of value) {
    integer(item, `${name} item`, 1, maximum);
    if (seen.has(item)) throw new Error(`${name} must not contain duplicates.`);
    seen.add(item);
  }
  return value;
}

function validateProfile(value) {
  if (value?.schemaVersion !== 1) throw new Error('Unsupported QR load profile schemaVersion.');
  if (!['characterization', 'certification'].includes(value.mode)) {
    throw new Error('QR profile mode must be characterization or certification.');
  }
  positiveIntegerArray(value.hotDriverConcurrentUsers, 'hotDriverConcurrentUsers', 500);
  positiveIntegerArray(value.distributedUsersPerDriver, 'distributedUsersPerDriver', 100);
  positiveIntegerArray(value.paymentAmountsNgn, 'paymentAmountsNgn', 5000);
  if (value.paymentAmountsNgn.some((amount) => amount < 50)) {
    throw new Error('Every payment amount must be between 50 and 5000 NGN.');
  }
  integer(value.serviceChargeNgn, 'serviceChargeNgn', 0, 1000);
  if (value.pricingPolicyVersion !== 'qr_payment_v4' || value.serviceChargeNgn !== 10) {
    throw new Error('Profile pricing must match the server-authoritative qr_payment_v4 policy.');
  }
  integer(value.driverCount, 'driverCount', 1, 500);
  integer(value.minimumStudents, 'minimumStudents', 1, 5000);
  integer(value.observedDriverCount, 'observedDriverCount', 1, value.driverCount);
  integer(value.smokeIterations, 'smokeIterations', 1, 100);
  integer(value.warmupRatePerSecond, 'warmupRatePerSecond', 1, 1000);
  integer(value.warmupDurationSeconds, 'warmupDurationSeconds', 1, 3600);
  integer(value.steadyRatePerSecond, 'steadyRatePerSecond', 1, 1000);
  integer(value.steadyDurationSeconds, 'steadyDurationSeconds', 1, 86400);
  integer(value.phaseGapSeconds, 'phaseGapSeconds', 10, 3600);
  integer(value.burstRendezvousDelayMs, 'burstRendezvousDelayMs', 250, 10000);
  integer(value.requestTimeoutSeconds, 'requestTimeoutSeconds', 1, 120);
  integer(value.cooldownSeconds, 'cooldownSeconds', 10, 600);
  integer(value.burstStartSkewP95Ms, 'burstStartSkewP95Ms', 1, 5000);
  integer(value.burstStartSkewMaxMs, 'burstStartSkewMaxMs', value.burstStartSkewP95Ms, 10000);
  integer(value.openingBalanceNgn, 'openingBalanceNgn', 1, 20000);
  integer(value.formalRuns, 'formalRuns', 1, 10);
  const largestWave = value.driverCount * Math.max(...value.distributedUsersPerDriver);
  const minimumActorPool = Math.max(520, largestWave);
  if (value.minimumStudents < minimumActorPool || value.driverCount < 50) {
    throw new Error(`Clean load requires at least ${minimumActorPool} students and 50 drivers.`);
  }
  if (value.mode === 'certification' && !value.latencyThresholds) {
    throw new Error('Certification mode requires frozen latencyThresholds.');
  }
}

validateProfile(profile);

const guardFailures = [
  [__ENV.LOAD_TEST_TARGET_ENV === 'staging', 'target environment'],
  [base === STAGING_API, 'API URL'],
  [__ENV.LOAD_TEST_CONFIRM_API_BASE_URL === base, 'API confirmation'],
  [project === STAGING_PROJECT, 'Firebase project'],
  [__ENV.LOAD_TEST_CONFIRM_PROJECT === project, 'project confirmation'],
  [RUN_ID_PATTERN.test(runId || ''), 'run ID'],
  [SHA_PATTERN.test(releaseSha || ''), 'release SHA'],
  [__ENV.LOAD_TEST_CONFIRM_PROFILE_SHA256 === profileSha256, 'profile hash'],
].filter(([passed]) => !passed).map(([, name]) => name);
if (guardFailures.length) {
  throw new Error(
    `Refusing to run: invalid ${guardFailures.join(', ')}. Confirm the exact staging target and configuration.`
  );
}

function readFixtures() {
  const data = JSON.parse(open(fixturesPath));
  if (
    data.schemaVersion !== 2 ||
    data.projectId !== project ||
    data.runId !== runId ||
    data.releaseSha !== releaseSha ||
    data.profileSha256 !== profileSha256 ||
    !Array.isArray(data.students) ||
    !Array.isArray(data.drivers) ||
    data.students.length < profile.minimumStudents ||
    data.drivers.length < profile.driverCount
  ) {
    throw new Error('Fixture manifest does not match this confirmed staging run.');
  }
  const seen = new Set();
  for (const [kind, actors] of [['student', data.students], ['driver', data.drivers]]) {
    for (const actor of actors) {
      if (
        !actor.uid?.startsWith(`loadtest_${runId}_`) ||
        !actor.token ||
        !/^\d{4}$/.test(actor.pin || '') ||
        actor.role !== kind ||
        seen.has(actor.uid) ||
        !Number.isSafeInteger(actor.openingBalanceNgn) ||
        actor.openingBalanceNgn < 0
      ) {
        throw new Error(`Invalid or duplicate ${kind} fixture actor.`);
      }
      if (kind === 'student' && actor.openingBalanceNgn < profile.openingBalanceNgn) {
        throw new Error('A student fixture is below the required opening balance.');
      }
      seen.add(actor.uid);
    }
  }
  return data;
}

const fixtureData = new SharedArray('QR payment load fixtures', () => [readFixtures()]);
const students = fixtureData[0].students;
const drivers = fixtureData[0].drivers;

const requiredDebitByStudent = Array(students.length).fill(0);
function allocateStudentDebits(count, actorOffset) {
  for (let sequence = 0; sequence < count; sequence += 1) {
    const studentIndex = (actorOffset + sequence) % students.length;
    requiredDebitByStudent[studentIndex] += amountFor(sequence) + profile.serviceChargeNgn;
  }
}
allocateStudentDebits(profile.smokeIterations, 0);
allocateStudentDebits(profile.warmupRatePerSecond * profile.warmupDurationSeconds, 20);
let fundingActorOffset = 100;
for (const concurrency of profile.hotDriverConcurrentUsers) {
  allocateStudentDebits(concurrency, fundingActorOffset);
  fundingActorOffset += concurrency;
}
for (const perDriver of profile.distributedUsersPerDriver) {
  allocateStudentDebits(profile.driverCount * perDriver, 0);
}
allocateStudentDebits(profile.steadyRatePerSecond * profile.steadyDurationSeconds, 0);
for (let index = 0; index < students.length; index += 1) {
  if (students[index].openingBalanceNgn < requiredDebitByStudent[index]) {
    throw new Error(`Fixture student ${index} has insufficient assigned opening balance.`);
  }
}

const successCount = new Counter('qr_payment_success_count');
const failureCount = new Counter('qr_payment_failure_count');
const successRate = new Rate('qr_payment_success_rate');
const receiptLatency = new Trend('qr_payment_receipt_ms', true);
const startSkew = new Trend('qr_burst_start_skew_ms', true);

function seconds(value) {
  return `${value}s`;
}

function burstScenario(name, count, startSeconds, kind, perDriver, actorOffset) {
  return {
    executor: 'per-vu-iterations',
    exec: 'burstPayment',
    vus: count,
    iterations: 1,
    startTime: seconds(startSeconds),
    maxDuration: seconds(profile.requestTimeoutSeconds + 15),
    gracefulStop: '5s',
    env: {
      QR_PHASE: name,
      QR_KIND: kind,
      QR_PER_DRIVER: String(perDriver),
      QR_ACTOR_OFFSET: String(actorOffset),
    },
    tags: { payment_phase: name, measured: 'true' },
  };
}

let cursorSeconds = 0;
const scenarios = {
  smoke: {
    executor: 'shared-iterations', exec: 'smokePayment', vus: 1,
    iterations: profile.smokeIterations, maxDuration: '30s',
    tags: { payment_phase: 'smoke', measured: 'false' },
  },
};
cursorSeconds += 30;
scenarios.warmup = {
  executor: 'constant-arrival-rate', exec: 'steadyPayment',
  rate: profile.warmupRatePerSecond, timeUnit: '1s',
  duration: seconds(profile.warmupDurationSeconds), startTime: seconds(cursorSeconds),
  preAllocatedVUs: profile.warmupRatePerSecond * profile.requestTimeoutSeconds + 10,
  gracefulStop: seconds(profile.requestTimeoutSeconds + 5),
  env: { QR_PHASE: 'warmup', QR_ACTOR_OFFSET: '20' },
  tags: { payment_phase: 'warmup', measured: 'false' },
};
cursorSeconds += profile.warmupDurationSeconds + profile.phaseGapSeconds;

let actorOffset = 100;
for (const concurrency of profile.hotDriverConcurrentUsers) {
  const name = `hot_${concurrency}`;
  scenarios[name] = burstScenario(name, concurrency, cursorSeconds, 'hot', concurrency, actorOffset);
  actorOffset += concurrency;
  cursorSeconds += profile.requestTimeoutSeconds + 15 + profile.phaseGapSeconds;
}
for (const perDriver of profile.distributedUsersPerDriver) {
  const name = `distributed_${perDriver}`;
  scenarios[name] = burstScenario(
    name,
    profile.driverCount * perDriver,
    cursorSeconds,
    'distributed',
    perDriver,
    0
  );
  cursorSeconds += profile.requestTimeoutSeconds + 15 + profile.phaseGapSeconds;
}

scenarios.steady = {
  executor: 'constant-arrival-rate', exec: 'steadyPayment',
  rate: profile.steadyRatePerSecond, timeUnit: '1s',
  duration: seconds(profile.steadyDurationSeconds), startTime: seconds(cursorSeconds),
  preAllocatedVUs: profile.steadyRatePerSecond * profile.requestTimeoutSeconds + 20,
  gracefulStop: seconds(profile.requestTimeoutSeconds + 10),
  env: { QR_PHASE: 'steady', QR_ACTOR_OFFSET: '0' },
  tags: { payment_phase: 'steady', measured: 'true' },
};

const expectedCount =
  profile.smokeIterations +
  profile.warmupRatePerSecond * profile.warmupDurationSeconds +
  profile.hotDriverConcurrentUsers.reduce((total, value) => total + value, 0) +
  profile.driverCount * profile.distributedUsersPerDriver.reduce((total, value) => total + value, 0) +
  profile.steadyRatePerSecond * profile.steadyDurationSeconds;

const thresholds = {
  dropped_iterations: ['count==0'],
  qr_payment_failure_count: ['count==0'],
  qr_payment_success_rate: ['rate==1'],
  qr_payment_success_count: [`count==${expectedCount}`],
  'qr_burst_start_skew_ms{measured:true}': [
    `p(95)<${profile.burstStartSkewP95Ms}`,
    `max<${profile.burstStartSkewMaxMs}`,
  ],
};
if (profile.mode === 'certification') {
  const frozen = profile.latencyThresholds;
  if (frozen.apiReceiptP99Ms < frozen.apiReceiptP95Ms) {
    throw new Error('apiReceiptP99Ms must be at least apiReceiptP95Ms.');
  }
  thresholds['qr_payment_receipt_ms{measured:true}'] = [
    `p(95)<${integer(frozen.apiReceiptP95Ms, 'apiReceiptP95Ms', 1, 120000)}`,
    `p(99)<${integer(frozen.apiReceiptP99Ms, 'apiReceiptP99Ms', 1, 120000)}`,
  ];
}

export const options = {
  scenarios,
  thresholds,
  summaryTrendStats: ['count', 'min', 'avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  systemTags: ['status', 'method', 'name', 'scenario', 'expected_response'],
  noConnectionReuse: false,
  userAgent: `DigiCamp-QR-Load/${runId}`,
};

function amountFor(sequence) {
  return profile.paymentAmountsNgn[sequence % profile.paymentAmountsNgn.length];
}

function paymentRequest({ student, driver, phase, sequence, measured, targetStartMs = null }) {
  if (targetStartMs != null) {
    const remainingMs = targetStartMs - Date.now();
    if (remainingMs > 0) sleep(remainingMs / 1000);
  }
  const actualStartMs = Date.now();
  const skewMs = targetStartMs == null ? 0 : Math.abs(actualStartMs - targetStartMs);
  if (targetStartMs != null) startSkew.add(skewMs, { payment_phase: phase, measured: String(measured) });
  const amount = amountFor(sequence);
  const driverBucket = String(drivers.indexOf(driver));
  const metricTags = {
    payment_phase: phase,
    measured: String(measured),
    request_sequence: String(sequence),
    driver_bucket: driverBucket,
  };
  const clientRequestId = `lt_${runId}_${phase}_${sequence}`;
  const requestId = `lt-${runId}-${phase}-${sequence}`;
  const response = http.post(
    `${base}/wallet/pay-driver`,
    JSON.stringify({
      driverId: driver.uid,
      amount,
      clientRequestId,
      pin: student.pin,
    }),
    {
      headers: {
        Authorization: `Bearer ${student.token}`,
        'Content-Type': 'application/json',
        'X-Request-Id': requestId,
      },
      timeout: seconds(profile.requestTimeoutSeconds),
      redirects: 0,
      tags: {
        name: '/wallet/pay-driver',
        payment_phase: phase,
        measured: String(measured),
        request_sequence: String(sequence),
        driver_bucket: driverBucket,
      },
    }
  );
  let receipt = null;
  try { receipt = response.json(); } catch (_) { /* handled below */ }
  const ok =
    response.status === 200 &&
    receipt?.success === true &&
    receipt?.idempotent === false &&
    receipt?.driverId === driver.uid &&
    receipt?.amount === amount &&
    receipt?.serviceChargeAmount === profile.serviceChargeNgn &&
    receipt?.walletDebitAmount === amount + profile.serviceChargeNgn &&
    receipt?.driverAmount === amount &&
    receipt?.commissionAmount === 0 &&
    receipt?.totalPlatformFeeAmount === profile.serviceChargeNgn &&
    receipt?.pricingPolicyVersion === profile.pricingPolicyVersion &&
    Boolean(receipt?.txId);
  successRate.add(ok, metricTags);
  if (ok) {
    successCount.add(1, metricTags);
    receiptLatency.add(response.timings.duration, metricTags);
    return;
  }
  failureCount.add(1, { ...metricTags, status: String(response.status) });
  fail(`QR payment ${phase}/${sequence} failed with HTTP ${response.status}.`);
}

export function smokePayment() {
  const sequence = exec.scenario.iterationInTest;
  paymentRequest({
    student: students[sequence], driver: drivers[0], phase: 'smoke', sequence,
    measured: false,
  });
}

export function burstPayment() {
  const phase = __ENV.QR_PHASE;
  const sequence = exec.scenario.iterationInTest;
  const perDriver = Number(__ENV.QR_PER_DRIVER);
  const offset = Number(__ENV.QR_ACTOR_OFFSET);
  const kind = __ENV.QR_KIND;
  const driverIndex = kind === 'hot' ? 0 : Math.floor(sequence / perDriver);
  const studentIndex = (offset + sequence) % students.length;
  paymentRequest({
    student: students[studentIndex],
    driver: drivers[driverIndex],
    phase,
    sequence,
    measured: true,
    targetStartMs: exec.scenario.startTime + profile.burstRendezvousDelayMs,
  });
}

export function steadyPayment() {
  const phase = __ENV.QR_PHASE;
  const sequence = exec.scenario.iterationInTest;
  const offset = Number(__ENV.QR_ACTOR_OFFSET || 0);
  paymentRequest({
    student: students[(offset + sequence) % students.length],
    driver: drivers[sequence % profile.driverCount],
    phase,
    sequence,
    measured: phase === 'steady',
  });
}

export function setup() {
  for (const actor of [students[0], drivers[0]]) {
    const response = http.get(`${base}/wallet/me`, {
      headers: { Authorization: `Bearer ${actor.token}` }, timeout: '10s', redirects: 0,
      tags: { name: '/wallet/me preflight', measured: 'false' },
    });
    if (response.status !== 200) {
      throw new Error(`Staging authentication/wallet preflight failed (${response.status}).`);
    }
  }
  const health = http.get(`${base}/health/deep`, {
    timeout: '10s', redirects: 0, tags: { name: '/health/deep preflight', measured: 'false' },
  });
  let healthBody = null;
  try { healthBody = health.json(); } catch (_) { /* handled below */ }
  if (health.status !== 200 || healthBody?.ok !== true || healthBody?.status !== 'ok') {
    throw new Error(`Staging deep health is not clean (${health.status}).`);
  }
  return { profileSha256, expectedCount };
}

export function teardown() {
  const startedAt = Date.now();
  const deadline = startedAt + profile.cooldownSeconds * 1000;
  const minimumObservationMs = Math.min(30, profile.cooldownSeconds) * 1000;
  let consecutiveHealthy = 0;
  while (Date.now() < deadline) {
    const response = http.get(`${base}/health/deep`, {
      timeout: '10s', redirects: 0, tags: { name: '/health/deep cooldown', measured: 'false' },
    });
    let body = null;
    try { body = response.json(); } catch (_) { /* handled by health result */ }
    consecutiveHealthy = response.status === 200 && body?.ok === true && body?.status === 'ok'
      ? consecutiveHealthy + 1 : 0;
    if (Date.now() - startedAt >= minimumObservationMs && consecutiveHealthy >= 3) return;
    sleep(5);
  }
  throw new Error('Staging deep health did not stabilize during cooldown.');
}

export function handleSummary(data) {
  const output = {
    schemaVersion: 1,
    runId,
    releaseSha,
    project,
    apiBaseUrl: base,
    profileName: profile.profileName,
    profileMode: profile.mode,
    profileSha256,
    expectedPaymentCount: expectedCount,
    generatedAt: new Date().toISOString(),
    metrics: data.metrics,
  };
  return {
    [`load-tests/results/${runId}-qr-payment-summary.json`]: `${JSON.stringify(output, null, 2)}\n`,
  };
}
