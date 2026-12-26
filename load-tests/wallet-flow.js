import { fail, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { SharedArray } from 'k6/data';
import { Counter, Rate, Trend } from 'k6/metrics';

const base = __ENV.API_BASE_URL;
const project = __ENV.LOAD_TEST_FIREBASE_PROJECT_ID;
const runId = __ENV.LOAD_TEST_RUN_ID;
const sha = __ENV.LOAD_TEST_RELEASE_SHA;
if (__ENV.LOAD_TEST_TARGET_ENV !== 'staging' || project !== 'uniride-staging' ||
    __ENV.LOAD_TEST_CONFIRM_PROJECT !== project || base !== __ENV.LOAD_TEST_CONFIRM_API_BASE_URL ||
    base !== 'https://uniride-api-staging.onrender.com' || !/^[a-z0-9]{1,20}$/.test(runId || '') ||
    !/^[a-f0-9]{7,40}$/.test(sha || '')) {
  throw new Error('Explicitly confirm the DigiCamp staging API, Firebase project, unique run ID, and deployed SHA.');
}

const profile = __ENV.LOAD_TEST_WALLET_PROFILE || 'distributed';
if (!['distributed', 'concentrated', 'headroom', 'spike', 'mixed'].includes(profile)) {
  throw new Error('Unknown wallet load profile.');
}
const multiplier = profile === 'headroom' ? 2 : profile === 'spike' ? 5 : 1;
const hotDriver = profile !== 'distributed';
const duration = profile === 'spike' ? '3m' : '30m';
const qrRate = 10 * multiplier;

function readFixtures() {
  const data = JSON.parse(open(__ENV.LOAD_TEST_WALLET_FIXTURES || './.secrets/wallet-fixtures.json'));
  if (data.projectId !== project || data.runId !== runId ||
      !Array.isArray(data.students) || !Array.isArray(data.drivers) ||
      data.students.length < qrRate * 12 || data.drivers.length < 4) {
    throw new Error('Fixture project, run ID or actor capacity does not match the test.');
  }
  const seen = new Set();
  for (const actor of [...data.students, ...data.drivers]) {
    if (!actor.uid?.startsWith('loadtest_' + runId + '_') || !actor.token ||
        !/^\d{4}$/.test(actor.pin || '') || seen.has(actor.uid) ||
        !Number.isSafeInteger(actor.openingBalanceNgn) || actor.openingBalanceNgn < 0) {
      throw new Error('Fixture actors must be distinct, authenticated, run-scoped test accounts.');
    }
    seen.add(actor.uid);
  }
  if (profile === 'mixed' && (data.drivers.length < 151 ||
      data.drivers.some((driver) => !driver.bankAccountId))) {
    throw new Error('The mixed profile requires 151 funded test drivers with verified test bank accounts.');
  }
  return data;
}

const students = new SharedArray('wallet test students', () => readFixtures().students);
const drivers = new SharedArray('wallet test drivers', () => readFixtures().drivers);

function scenario(name, rate, timeUnit, vus) {
  return { executor: 'constant-arrival-rate', exec: name, rate, timeUnit, duration,
    preAllocatedVUs: vus, maxVUs: vus * 2, gracefulStop: '5m' };
}

export const options = {
  scenarios: {
    qr: scenario('qrPayment', qrRate, '1s', qrRate * 4),
    ...(profile === 'mixed' ? {
      deposit: scenario('topUp', 10, '1m', 35),
      withdrawal: scenario('withdrawal', 5, '1m', 30),
      hotWithdrawal: { executor: 'shared-iterations', exec: 'withdrawHotDriver',
        vus: 1, iterations: 1, startTime: '30s', maxDuration: '5m' },
    } : {}),
  },
  thresholds: { dropped_iterations: ['count==0'], wallet_e2e_success: ['rate==1'] },
  summaryTrendStats: ['count', 'avg', 'med', 'p(95)', 'p(99)', 'max'],
};

const receiptLatency = new Trend('wallet_qr_receipt_ms', true);
const qrCount = new Counter('wallet_qr_success_count');
const topUpCount = new Counter('wallet_topup_success_count');
const payoutCount = new Counter('wallet_payout_success_count');
const completed = new Rate('wallet_e2e_success');

function request(actor, method, path, body) {
  return http.request(method, base + path, body === undefined ? null : JSON.stringify(body), {
    headers: { Authorization: 'Bearer ' + actor.token, 'Content-Type': 'application/json' },
    timeout: '10s',
    redirects: 0,
    tags: { name: path.replace(/\/intents\/[^/]+|\/withdrawals\/[^/]+/g, '/:id') },
  });
}

function id(kind) {
  return 'load_' + runId + '_' + kind + '_' + exec.scenario.iterationInTest;
}

function json(response) {
  try { return response.json(); } catch (_) { return null; }
}

function outcome(ok, description) {
  completed.add(ok);
  if (!ok) fail(description);
}

export function setup() {
  for (const actor of [students[0], drivers[0]]) {
    const response = request(actor, 'GET', '/wallet/me');
    if (response.status !== 200) throw new Error('Staging authentication probe failed (' + response.status + ').');
  }
}

export function qrPayment() {
  const iteration = exec.scenario.iterationInTest;
  const student = students[iteration % students.length];
  const slot = iteration % 10;
  const driver = hotDriver && [0, 3, 6].includes(slot)
    ? drivers[0] : drivers[1 + iteration % (drivers.length - 1)];
  const response = request(student, 'POST', '/wallet/pay-driver', {
    driverId: driver.uid, amount: 50, clientRequestId: id('qr'), pin: student.pin,
  });
  const receipt = json(response);
  const ok = response.status === 200 && receipt?.success === true &&
    receipt?.driverId === driver.uid && receipt?.idempotent === false && Boolean(receipt?.txId);
  if (ok) {
    receiptLatency.add(response.timings.duration);
    qrCount.add(1);
  }
  outcome(ok, 'QR payment failed (' + response.status + ').');
}

function poll(actor, path, select, isTerminal, deadline) {
  let state;
  while (Date.now() < deadline) {
    const response = request(actor, 'GET', path);
    if (response.status !== 200) break;
    state = select(json(response));
    if (isTerminal(state)) break;
    sleep(5);
  }
  return state;
}

export function topUp() {
  const actor = students[exec.scenario.iterationInTest % students.length];
  const created = request(actor, 'POST', '/wallet/funding/intents', {
    amount: 500, currency: 'NGN', method: 'bank_transfer', clientRequestId: id('deposit'),
  });
  const intentId = json(created)?.intent?.intentId;
  if (created.status !== 201 || !intentId) return outcome(false, 'Top-up initiation failed (' + created.status + ').');
  const path = '/wallet/funding/intents/' + encodeURIComponent(intentId);
  sleep(15);
  const checked = request(actor, 'POST', path + '/check', {});
  if (![200, 202].includes(checked.status)) return outcome(false, 'Top-up verification request failed.');
  const result = poll(actor, path, (value) => value?.intent,
    (state) => ['CREDITED', 'FAILED', 'REVIEW_REQUIRED'].includes(state?.status),
    Date.now() + 120_000);
  const credited = result?.status === 'CREDITED' && result.intentId === intentId;
  if (credited) topUpCount.add(1);
  outcome(credited, 'Top-up did not credit.');
}

function payOut(driver, kind) {
  const created = request(driver, 'POST', '/wallet/withdrawals/request', {
    bankAccountId: driver.bankAccountId, amount: 1000, pin: driver.pin, clientRequestId: id(kind),
  });
  const withdrawalId = json(created)?.withdrawal?.withdrawalId;
  if (created.status !== 202 || !withdrawalId) {
    return outcome(false, 'Automated payout was not accepted (' + created.status + ').');
  }
  const result = poll(driver, '/wallet/withdrawals/' + encodeURIComponent(withdrawalId),
    (value) => value?.withdrawal,
    (state) => ['successful', 'failed', 'reversed', 'review_required'].includes(state?.status),
    Date.now() + 240_000);
  const paid = result?.withdrawalId === withdrawalId && result.status === 'successful';
  if (paid) payoutCount.add(1);
  outcome(paid, 'Payout did not reach verified success.');
}

export function withdrawal() {
  payOut(drivers[1 + exec.scenario.iterationInTest % (drivers.length - 1)], 'payout');
}

export function withdrawHotDriver() {
  payOut(drivers[0], 'hot_payout');
}

export function handleSummary(data) {
  return {
    ['load-tests/results/' + runId + '-' + profile + '-wallet.json']:
      JSON.stringify({ runId, sha, profile, project, qrRate, metrics: data.metrics }, null, 2) + '\n',
  };
}

