import { fail, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { SharedArray } from 'k6/data';
import { Counter, Rate, Trend } from 'k6/metrics';
import crypto from 'k6/crypto';

const STAGING_API = 'https://uniride-api-staging.onrender.com';
const STAGING_PROJECT = 'uniride-staging';
const mode = __ENV.LOAD_TEST_RELIABILITY_MODE;
const allowedModes = ['lost_response', 'timeout', 'restart'];
if (!allowedModes.includes(mode)) throw new Error(`LOAD_TEST_RELIABILITY_MODE must be ${allowedModes.join(', ')}.`);
const profilePath = __ENV.LOAD_TEST_QR_PROFILE || './qr-payment-reliability-profile.json';
const fixturePath = __ENV.LOAD_TEST_WALLET_FIXTURES || './.secrets/qr-payment-reliability-fixtures.json';
const profileText = open(profilePath);
const profile = JSON.parse(profileText);
const profileSha256 = crypto.sha256(profileText, 'hex');
const reliability = profile.reliability;
const runId = __ENV.LOAD_TEST_RUN_ID;
const releaseSha = __ENV.LOAD_TEST_RELEASE_SHA;
const base = __ENV.API_BASE_URL;
const project = __ENV.LOAD_TEST_FIREBASE_PROJECT_ID;
const proxyBase = String(__ENV.LOAD_TEST_FAULT_PROXY_BASE_URL || '').replace(/\/$/, '');
const controlToken = __ENV.LOAD_TEST_FAULT_PROXY_CONTROL_TOKEN;

function requiredInteger(value, name, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be from ${minimum} to ${maximum}.`);
  }
  return value;
}

const guardFailures = [
  [profile.schemaVersion === 1 && Boolean(reliability), 'profile'],
  [__ENV.LOAD_TEST_TARGET_ENV === 'staging', 'target environment'],
  [base === STAGING_API, 'API URL'],
  [__ENV.LOAD_TEST_CONFIRM_API_BASE_URL === base, 'API confirmation'],
  [project === STAGING_PROJECT, 'Firebase project'],
  [__ENV.LOAD_TEST_CONFIRM_PROJECT === project, 'project confirmation'],
  [/^[a-z0-9]{1,20}$/.test(runId || ''), 'run ID'],
  [/^[a-f0-9]{7,40}$/.test(releaseSha || ''), 'release SHA'],
  [__ENV.LOAD_TEST_CONFIRM_PROFILE_SHA256 === profileSha256, 'profile hash'],
].filter(([passed]) => !passed).map(([, name]) => name);
if (guardFailures.length) {
  throw new Error(`Refusing reliability faults: invalid ${guardFailures.join(', ')}.`);
}
for (const [name, minimum, maximum] of [
  ['lostResponseCases', 1, 100], ['timeoutCases', 1, 100],
  ['restartRatePerSecond', 1, 100], ['restartDurationSeconds', 10, 600],
  ['recoveryDeadlineSeconds', 10, 300], ['forcedClientTimeoutMs', 1, 1000],
]) requiredInteger(reliability[name], name, minimum, maximum);
requiredInteger(profile.cooldownSeconds, 'cooldownSeconds', 10, 600);
if (mode === 'lost_response') {
  if (!/^https:\/\//.test(proxyBase) || proxyBase === base || !controlToken || controlToken.length < 32 ||
      __ENV.LOAD_TEST_CONFIRM_FAULT_PROXY_BASE_URL !== proxyBase) {
    throw new Error('Lost-response mode requires the separately confirmed staging fault proxy and control token.');
  }
}

function readFixtures() {
  const data = JSON.parse(open(fixturePath));
  if (data.schemaVersion !== 2 || data.projectId !== project || data.runId !== runId ||
      data.releaseSha !== releaseSha || data.profileSha256 !== profileSha256 ||
      !Array.isArray(data.students) || data.students.length < profile.minimumStudents ||
      !Array.isArray(data.drivers) || data.drivers.length < 10) {
    throw new Error('Reliability fixture manifest does not match the confirmed staging run.');
  }
  return data;
}

const fixture = new SharedArray('QR reliability fixtures', () => [readFixtures()])[0];
const recovered = new Counter('qr_reliability_recovered_count');
const failures = new Counter('qr_reliability_failure_count');
const success = new Rate('qr_reliability_success_rate');
const recoveryLatency = new Trend('qr_reliability_recovery_ms', true);
const expectedCount = mode === 'lost_response' ? reliability.lostResponseCases
  : mode === 'timeout' ? reliability.timeoutCases
    : reliability.restartRatePerSecond * reliability.restartDurationSeconds;
const requiredDebitByStudent = Array(fixture.students.length).fill(0);
for (let sequence = 0; sequence < expectedCount; sequence += 1) {
  const amount = profile.paymentAmountsNgn[sequence % profile.paymentAmountsNgn.length];
  const studentIndex = sequence % fixture.students.length;
  requiredDebitByStudent[studentIndex] += amount + profile.serviceChargeNgn;
}
for (let index = 0; index < fixture.students.length; index += 1) {
  if (fixture.students[index].openingBalanceNgn < requiredDebitByStudent[index]) {
    throw new Error(`Reliability fixture student ${index} has insufficient opening balance.`);
  }
}

export const options = {
  scenarios: mode === 'restart' ? {
    restart: {
      executor: 'constant-arrival-rate', exec: 'reliabilityPayment',
      rate: reliability.restartRatePerSecond, timeUnit: '1s',
      duration: `${reliability.restartDurationSeconds}s`,
      preAllocatedVUs: reliability.restartRatePerSecond * reliability.recoveryDeadlineSeconds + 20,
      gracefulStop: `${reliability.recoveryDeadlineSeconds + 10}s`,
    },
  } : {
    [mode]: {
      executor: 'shared-iterations', exec: 'reliabilityPayment',
      vus: mode === 'lost_response' ? 1 : 10,
      iterations: expectedCount,
      maxDuration: `${Math.max(600, expectedCount * reliability.recoveryDeadlineSeconds)}s`,
      gracefulStop: '10s',
    },
  },
  thresholds: {
    dropped_iterations: ['count==0'],
    qr_reliability_failure_count: ['count==0'],
    qr_reliability_success_rate: ['rate==1'],
    qr_reliability_recovered_count: [`count==${expectedCount}`],
  },
  summaryTrendStats: ['count', 'min', 'avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

function parse(response) {
  try { return response.json(); } catch (_) { return null; }
}

function params(actor, requestId, timeout = '20s', control = false) {
  return {
    headers: control
      ? { 'X-Fault-Control-Token': controlToken, 'Content-Type': 'application/json' }
      : { Authorization: `Bearer ${actor.token}`, 'Content-Type': 'application/json',
          'X-Request-Id': requestId },
    timeout,
    redirects: 0,
    tags: { reliability_mode: mode, name: control ? '/__fault/control' : '/wallet/pay-driver' },
  };
}

function status(actor, clientRequestId, driverId, amount) {
  return http.get(
    `${base}/wallet/pay-driver/status/${encodeURIComponent(clientRequestId)}` +
      `?driverId=${encodeURIComponent(driverId)}&amount=${amount}`,
    params(actor, `${clientRequestId}_status`, '10s')
  );
}

function postPayment(target, actor, driver, amount, clientRequestId, timeout = '20s') {
  return http.post(`${target}/wallet/pay-driver`, JSON.stringify({
    driverId: driver.uid, amount, clientRequestId, pin: actor.pin,
  }), params(actor, clientRequestId, timeout));
}

function recoverToSuccess(actor, driver, amount, clientRequestId, requireIdempotent) {
  const started = Date.now();
  const deadline = started + reliability.recoveryDeadlineSeconds * 1000;
  let expectedTxId = null;
  while (Date.now() < deadline) {
    const checked = status(actor, clientRequestId, driver.uid, amount);
    const current = parse(checked);
    if (checked.status >= 400 && checked.status < 500) return false;
    if (checked.status === 200 && current?.status === 'successful' && current?.txId) {
      expectedTxId = current.txId;
      break;
    }
    sleep(1);
    const retried = postPayment(base, actor, driver, amount, clientRequestId);
    const receipt = parse(retried);
    if (retried.status >= 400 && retried.status < 500) return false;
    if (retried.status === 200 && receipt?.success === true && receipt?.txId) {
      if (requireIdempotent && receipt.idempotent !== true) return false;
      expectedTxId = receipt.txId;
      break;
    }
    sleep(1);
  }
  if (!expectedTxId) return false;
  const finalRetry = postPayment(base, actor, driver, amount, clientRequestId);
  const finalReceipt = parse(finalRetry);
  const ok = finalRetry.status === 200 && finalReceipt?.success === true &&
    finalReceipt?.idempotent === true && finalReceipt?.txId === expectedTxId;
  if (ok) recoveryLatency.add(Date.now() - started, { reliability_mode: mode });
  return ok;
}

function lostResponse(actor, driver, amount, clientRequestId) {
  const armed = http.post(`${proxyBase}/__fault/arm`, JSON.stringify({
    expectedStudentUid: actor.uid, expectedAmount: amount,
    expectedDriverId: driver.uid, ttlSeconds: 300,
  }), params(actor, `${clientRequestId}_arm`, '10s', true));
  if (armed.status !== 201) return false;
  postPayment(proxyBase, actor, driver, amount, clientRequestId, '30s');
  const state = http.get(`${proxyBase}/__fault/state`, params(actor, `${clientRequestId}_state`, '10s', true));
  const evidence = parse(state)?.history?.[0];
  if (state.status !== 200 || evidence?.outcome !== 'commit_confirmed_response_dropped' ||
      evidence?.clientRequestId !== clientRequestId) return false;
  return recoverToSuccess(actor, driver, amount, clientRequestId, true);
}

export function reliabilityPayment() {
  const sequence = exec.scenario.iterationInTest;
  const actor = fixture.students[sequence % fixture.students.length];
  const driver = fixture.drivers[sequence % 10];
  const amount = profile.paymentAmountsNgn[sequence % profile.paymentAmountsNgn.length];
  const clientRequestId = `lt_${runId}_fault_${mode}_${sequence}`;
  let ok = false;
  if (mode === 'lost_response') {
    ok = lostResponse(actor, driver, amount, clientRequestId);
  } else {
    const timeout = mode === 'timeout' ? `${reliability.forcedClientTimeoutMs}ms` : '5s';
    const initial = postPayment(base, actor, driver, amount, clientRequestId, timeout);
    ok = initial.status >= 400 && initial.status < 500
      ? false
      : recoverToSuccess(actor, driver, amount, clientRequestId, false);
  }
  success.add(ok, { reliability_mode: mode });
  if (ok) recovered.add(1, { reliability_mode: mode });
  else {
    failures.add(1, { reliability_mode: mode });
    fail(`Reliability case ${mode}/${sequence} did not recover safely.`);
  }
}

export function setup() {
  const health = http.get(`${base}/health/deep`, { timeout: '10s', redirects: 0 });
  const body = parse(health);
  if (health.status !== 200 || body?.ok !== true || body?.status !== 'ok') {
    throw new Error(`Staging deep health is not clean (${health.status}).`);
  }
  return { mode, expectedCount };
}

export function teardown() {
  const startedAt = Date.now();
  const deadline = startedAt + profile.cooldownSeconds * 1000;
  let consecutiveHealthy = 0;
  while (Date.now() < deadline) {
    const health = http.get(`${base}/health/deep`, { timeout: '10s', redirects: 0 });
    const body = parse(health);
    consecutiveHealthy = health.status === 200 && body?.ok === true && body?.status === 'ok'
      ? consecutiveHealthy + 1 : 0;
    if (Date.now() - startedAt >= Math.min(15, profile.cooldownSeconds) * 1000 &&
        consecutiveHealthy >= 3) return;
    sleep(5);
  }
  throw new Error('Staging deep health did not stabilize after the reliability group.');
}

export function handleSummary(data) {
  return {
    [`load-tests/results/${runId}-${mode}-reliability-summary.json`]: JSON.stringify({
      schemaVersion: 1, runId, releaseSha, project, mode, profileSha256,
      expectedCount, generatedAt: new Date().toISOString(), metrics: data.metrics,
    }, null, 2) + '\n',
  };
}
