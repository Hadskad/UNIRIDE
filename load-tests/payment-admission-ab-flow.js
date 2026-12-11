import crypto from 'k6/crypto';
import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const STAGING_PROJECT = 'uniride-staging';
const STAGING_URL = 'https://uniride-api-staging.onrender.com';
const CAMPAIGN_PATTERN = /^[a-z0-9]{1,20}$/;
const SHA_PATTERN = /^[a-f0-9]{40}$/;

function required(name) {
  const value = String(__ENV[name] ?? '').trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

const profilePath = required('LOAD_TEST_AB_PROFILE');
const shardPath = required('LOAD_TEST_AB_SHARD');
const profileText = open(profilePath);
const shardText = open(shardPath);
const profile = JSON.parse(profileText.replace(/^\uFEFF/, ''));
const shard = JSON.parse(shardText.replace(/^\uFEFF/, ''));
const profileSha256 = crypto.sha256(profileText, 'hex');
const shardSha256 = crypto.sha256(shardText, 'hex');
const baseUrl = required('API_BASE_URL').replace(/\/$/, '');
const campaignId = required('LOAD_TEST_RUN_ID');
const releaseSha = required('LOAD_TEST_RELEASE_SHA').toLowerCase();
const generatorId = required('LOAD_TEST_AB_GENERATOR_ID');
const summaryPath = required('LOAD_TEST_AB_SUMMARY_PATH');
const burstEpochMs = Number(required('LOAD_TEST_AB_BURST_EPOCH_MS'));
const clockOffsetMs = Number(required('LOAD_TEST_AB_CLOCK_OFFSET_MS'));

if (profile.schemaVersion !== 1 || profile.profileName !== 'staging-payment-admission-ab-v1' ||
    profile.stagingProjectId !== STAGING_PROJECT || profile.stagingBaseUrl !== STAGING_URL ||
    shard.schemaVersion !== 1 || shard.manifestType !== 'payment-admission-ab-secret-shard' ||
    shard.projectId !== STAGING_PROJECT || shard.apiBaseUrl !== STAGING_URL ||
    shard.campaignId !== campaignId || shard.fixturePoolId !== profile.fixturePoolId ||
    shard.releaseSha !== releaseSha || shard.profileSha256 !== profileSha256 ||
    __ENV.LOAD_TEST_TARGET_ENV !== 'staging' || __ENV.RELEASE_ENV !== 'staging' ||
    __ENV.LOAD_TEST_CONFIRM_RELEASE_ENV !== 'staging' ||
    __ENV.LOAD_TEST_CONFIRM_PROJECT !== STAGING_PROJECT ||
    __ENV.LOAD_TEST_FIREBASE_PROJECT_ID !== STAGING_PROJECT ||
    __ENV.LOAD_TEST_CONFIRM_API_BASE_URL !== baseUrl || baseUrl !== STAGING_URL ||
    __ENV.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileSha256 ||
    __ENV.LOAD_TEST_AB_CONFIRM_SHARD_SHA256 !== shardSha256) {
  throw new Error('Payment-admission A/B target, profile, or shard confirmation failed.');
}
if (!CAMPAIGN_PATTERN.test(campaignId) || !SHA_PATTERN.test(releaseSha) ||
    !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(generatorId) ||
    !Number.isFinite(clockOffsetMs) || Math.abs(clockOffsetMs) > profile.clockOffsetMaxMs ||
    !Number.isSafeInteger(burstEpochMs) || burstEpochMs <= Date.now() - clockOffsetMs ||
    !Array.isArray(shard.payments) || shard.payments.length === 0) {
  throw new Error('Payment-admission A/B run identity, epoch, or payment shard is invalid.');
}
if (!['cold', 'warm'].includes(shard.cell?.mode) ||
    !['laptop-single', 'laptop-cloud-split'].includes(shard.cell?.topology) ||
    !['distributed_6', 'distributed_10'].includes(shard.cell?.phase) ||
    !Number.isSafeInteger(shard.generatorIndex) ||
    !Number.isSafeInteger(shard.generatorCount)) {
  throw new Error('Payment-admission A/B cell metadata is invalid.');
}

const attempts = new Counter('ab_payment_attempt_count');
const admitted = new Counter('ab_payment_admitted_count');
const successes = new Counter('ab_payment_success_count');
const failures = new Counter('ab_payment_failure_count');
const transportFailures = new Counter('ab_payment_transport_failure_count');
const prewarmAttempts = new Counter('ab_prewarm_attempt_count');
const prewarmFailures = new Counter('ab_prewarm_failure_count');
const warmReuseRate = new Rate('ab_warm_connection_reuse_rate');
const successRate = new Rate('ab_payment_success_rate');
const receiptLatency = new Trend('ab_payment_receipt_ms', true);
const clientElapsed = new Trend('ab_payment_client_elapsed_ms', true);
const startSkew = new Trend('ab_burst_start_skew_ms', true);
const startDelta = new Trend('ab_burst_start_delta_ms', false);
const observations = new Counter('ab_payment_observation');

const commonTags = {
  ab_campaign_id: campaignId,
  ab_cell_id: shard.cell.cellId,
  ab_mode: shard.cell.mode,
  ab_topology: shard.cell.topology,
  ab_phase: shard.cell.phase,
  ab_api_instances: String(shard.cell.apiInstances),
  ab_repetition: String(shard.cell.repetition),
  ab_generator_id: generatorId,
  ab_generator_index: String(shard.generatorIndex),
};

export const options = {
  scenarios: {
    payment_ab_cell: {
      executor: 'per-vu-iterations',
      vus: shard.payments.length,
      iterations: 1,
      maxDuration: `${profile.rendezvousLeadSeconds + profile.generatorStartupBufferSeconds +
        profile.requestTimeoutSeconds + 15}s`,
      exec: 'runPayment',
      tags: commonTags,
    },
  },
  thresholds: {
    dropped_iterations: ['count==0'],
    ab_payment_failure_count: ['count==0'],
    ab_payment_success_rate: ['rate==1'],
    ab_payment_success_count: [`count==${shard.payments.length}`],
    'ab_burst_start_skew_ms': [
      `p(95)<=${profile.burstStartSkewP95Ms}`,
      `max<=${profile.burstStartSkewMaxMs}`,
    ],
    ...(shard.cell.mode === 'warm'
      ? { ab_warm_connection_reuse_rate: [`rate>=${profile.warmConnectionReuseMinimumRate}`] }
      : {}),
  },
  summaryTrendStats: ['count', 'min', 'avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  systemTags: [
    'status', 'method', 'name', 'scenario', 'expected_response', 'error', 'error_code',
    'tls_version', 'proto',
  ],
  noConnectionReuse: false,
  userAgent: `UniRide-Payment-Admission-AB/${campaignId}/${generatorId}`,
};

function requestTags(payment, stage) {
  return {
    ...commonTags,
    ab_stage: stage,
    request_sequence: String(payment.globalSequence),
    client_request_id: payment.clientRequestId,
    driver_bucket: String(payment.driverIndex).padStart(2, '0'),
  };
}

function waitUntil(epochMs) {
  const remainingMs = epochMs - (Date.now() - clockOffsetMs);
  if (remainingMs > 0) sleep(remainingMs / 1000);
}

function parseJson(response) {
  try { return response.json(); } catch (_) { return null; }
}

export function setup() {
  const remainingMs = burstEpochMs - (Date.now() - clockOffsetMs);
  const minimumLeadMs = (shard.cell.mode === 'warm'
    ? profile.warmupSpreadSeconds + profile.warmupSettleSeconds
    : 5) * 1000;
  if (remainingMs < minimumLeadMs) {
    throw new Error('Burst epoch does not leave enough lead time after k6 setup.');
  }
  const health = http.get(`${baseUrl}/health`, {
    timeout: '10s', redirects: 0,
    headers: { Accept: 'application/json' },
    tags: { ...commonTags, ab_stage: 'preflight', name: '/health#ab-preflight' },
  });
  const body = parseJson(health);
  if (health.status !== 200 || body?.ok !== true || body?.status !== 'ok' ||
      body?.service !== 'wallet-api' || body?.releaseEnv !== 'staging') {
    throw new Error(`Staging health identity failed with HTTP ${health.status}.`);
  }
  return { burstEpochMs };
}

export function runPayment(data) {
  const payment = shard.payments[__VU - 1];
  if (!payment) fail(`No payment assigned to VU ${__VU}.`);
  const tags = requestTags(payment, 'payment');
  if (shard.cell.mode === 'warm') {
    const offsetSeconds = shard.payments.length === 1
      ? 0
      : ((__VU - 1) / (shard.payments.length - 1)) * profile.warmupSpreadSeconds;
    if (offsetSeconds > 0) sleep(offsetSeconds);
    prewarmAttempts.add(1, tags);
    const prewarm = http.get(
      `${baseUrl}/payments/driver-profile/${encodeURIComponent(payment.driverId)}`,
      {
        timeout: `${profile.requestTimeoutSeconds}s`, redirects: 0,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${payment.studentToken}`,
          'X-Request-Id': `${payment.requestId}-prewarm`,
        },
        tags: { ...requestTags(payment, 'prewarm'), name: '/payments/driver-profile/:driverId#ab' },
      }
    );
    const profileBody = parseJson(prewarm);
    if (prewarm.status !== 200 || profileBody?.profile?.driverId !== payment.driverId ||
        profileBody?.profile?.canReceivePayment !== true) {
      prewarmFailures.add(1, { ...tags, status: String(prewarm.status) });
      fail(`Driver-profile prewarm failed for sequence ${payment.globalSequence}.`);
    }
  }
  waitUntil(data.burstEpochMs);
  const actualStartDeltaMs = (Date.now() - clockOffsetMs) - data.burstEpochMs;
  startDelta.add(actualStartDeltaMs, tags);
  startSkew.add(Math.abs(actualStartDeltaMs), tags);
  attempts.add(1, tags);
  const clientRequestStartedAtMs = Date.now();
  const response = http.post(
    `${baseUrl}/wallet/pay-driver`,
    JSON.stringify({
      driverId: payment.driverId,
      amount: payment.amount,
      clientRequestId: payment.clientRequestId,
      pin: payment.studentPin,
    }),
    {
      timeout: `${profile.requestTimeoutSeconds}s`, redirects: 0,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${payment.studentToken}`,
        'Content-Type': 'application/json',
        'X-Request-Id': payment.requestId,
      },
      tags: { ...tags, name: '/wallet/pay-driver#ab' },
    }
  );
  const isAdmitted = response.status > 0;
  if (isAdmitted) admitted.add(1, tags);
  else transportFailures.add(1, tags);
  const receipt = parseJson(response);
  const ok = response.status === 200 && receipt?.success === true &&
    typeof receipt?.txId === 'string' && receipt.txId.length > 0 &&
    receipt?.driverId === payment.driverId && receipt?.amount === payment.amount &&
    receipt?.driverAmount === payment.driverAmount &&
    receipt?.serviceChargeAmount === payment.serviceChargeAmount &&
    receipt?.walletDebitAmount === payment.walletDebitAmount &&
    receipt?.commissionAmount === payment.commissionAmount &&
    receipt?.totalPlatformFeeAmount === payment.totalPlatformFeeAmount &&
    receipt?.pricingPolicyVersion === payment.pricingPolicyVersion &&
    receipt?.currency === 'NGN' && Number.isInteger(receipt?.walletBalance);
  const clientElapsedMs = Math.max(0, Date.now() - clientRequestStartedAtMs);
  clientElapsed.add(clientElapsedMs, tags);
  const reused = response.timings.connecting === 0 && response.timings.tls_handshaking === 0;
  if (shard.cell.mode === 'warm') warmReuseRate.add(reused, tags);
  successRate.add(ok, tags);
  observations.add(1, {
    ...tags,
    outcome: ok ? 'success' : isAdmitted ? 'http_failure' : 'transport_failure',
    response_status: String(response.status),
    response_error: String(response.error ?? ''),
    response_error_code: String(response.error_code ?? ''),
    rndr_id: String(response.headers?.['Rndr-Id'] ?? response.headers?.['rndr-id'] ?? ''),
    connection_reused: String(reused),
  });
  if (ok) {
    successes.add(1, tags);
    receiptLatency.add(clientElapsedMs, tags);
    check(response, {
      'payment admitted': () => isAdmitted,
      'payment receipt correct': () => ok,
    }, tags);
    return;
  }
  failures.add(1, { ...tags, status: String(response.status) });
  fail(`Payment ${payment.clientRequestId} failed with HTTP ${response.status}.`);
}

export function handleSummary(data) {
  const output = {
    schemaVersion: 1,
    manifestType: 'payment-admission-ab-k6-summary',
    campaignId,
    releaseSha,
    profileSha256,
    shardSha256,
    generatorId,
    generatorIndex: shard.generatorIndex,
    generatorCount: shard.generatorCount,
    cell: shard.cell,
    execution: shard.execution ?? 1,
    burstEpochMs,
    clockOffsetMs,
    generatedAt: new Date().toISOString(),
    metrics: data.metrics,
  };
  return {
    [summaryPath]: `${JSON.stringify(output, null, 2)}\n`,
    stdout: `${shard.cell.cellId}/${generatorId}: ` +
      `${data.metrics.ab_payment_success_count?.values?.count ?? 0}/${shard.payments.length} successful\n`,
  };
}
