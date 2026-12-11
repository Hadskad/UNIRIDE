import crypto from 'k6/crypto';
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const profilePath = __ENV.CONNECTION_PROBE_PROFILE;
if (!profilePath) throw new Error('CONNECTION_PROBE_PROFILE is required.');

const profileText = open(profilePath);
const profile = JSON.parse(profileText.replace(/^\uFEFF/, ''));
const profileSha256 = crypto.sha256(profileText, 'hex');
const expectedProfileSha256 = String(
  __ENV.CONNECTION_PROBE_PROFILE_SHA256 ?? ''
).trim().toLowerCase();

if (!/^[a-f0-9]{64}$/.test(expectedProfileSha256) ||
    expectedProfileSha256 !== profileSha256) {
  throw new Error('CONNECTION_PROBE_PROFILE_SHA256 must match the selected profile.');
}

function integer(value, name, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}.`);
  }
  return value;
}

function number(value, name, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isFinite(value) ||
      value < minimum || value > maximum) {
    throw new Error(`${name} must be a number between ${minimum} and ${maximum}.`);
  }
  return value;
}

if (profile.schemaVersion !== 1 || profile.endpointPath !== '/health') {
  throw new Error('Connection-probe profile schema or endpoint is invalid.');
}

const targetKind = String(__ENV.CONNECTION_PROBE_TARGET_KIND ?? '').trim();
const baseUrl = String(__ENV.CONNECTION_PROBE_BASE_URL ?? '').trim().replace(/\/$/, '');
const confirmedBaseUrl = String(
  __ENV.CONNECTION_PROBE_CONFIRM_BASE_URL ?? ''
).trim().replace(/\/$/, '');
const runId = String(__ENV.CONNECTION_PROBE_RUN_ID ?? '').trim();
const releaseSha = String(__ENV.CONNECTION_PROBE_RELEASE_SHA ?? '').trim();
const generatorId = String(__ENV.CONNECTION_PROBE_GENERATOR_ID ?? '').trim();
const mode = String(__ENV.CONNECTION_PROBE_MODE ?? '').trim();
const concurrency = integer(
  Number(__ENV.CONNECTION_PROBE_CONCURRENCY),
  'CONNECTION_PROBE_CONCURRENCY',
  1,
  5000
);
const repetition = integer(
  Number(__ENV.CONNECTION_PROBE_REPETITION),
  'CONNECTION_PROBE_REPETITION',
  1,
  100
);
const summaryPath = String(__ENV.CONNECTION_PROBE_SUMMARY_PATH ?? '').trim();

if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(runId)) {
  throw new Error('CONNECTION_PROBE_RUN_ID is invalid.');
}
if (!/^(?:local|[a-f0-9]{40})$/.test(releaseSha)) {
  throw new Error('CONNECTION_PROBE_RELEASE_SHA must be local or a full Git commit SHA.');
}
if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(generatorId)) {
  throw new Error('CONNECTION_PROBE_GENERATOR_ID is invalid.');
}
if (!['cold', 'warm'].includes(mode)) {
  throw new Error('CONNECTION_PROBE_MODE must be cold or warm.');
}
if (!summaryPath) throw new Error('CONNECTION_PROBE_SUMMARY_PATH is required.');
if (!baseUrl || confirmedBaseUrl !== baseUrl) {
  throw new Error('CONNECTION_PROBE_CONFIRM_BASE_URL must exactly match the target.');
}

if (targetKind === 'staging') {
  const allowed = String(profile.stagingBaseUrl ?? '').trim().replace(/\/$/, '');
  if (__ENV.LOAD_TEST_TARGET_ENV !== 'staging' ||
      __ENV.CONNECTION_PROBE_CONFIRM !== 'probe-staging-health-only' ||
      baseUrl !== allowed || baseUrl !== 'https://uniride-api-staging.onrender.com') {
    throw new Error('Staging connection probe is not explicitly and exactly confirmed.');
  }
} else if (targetKind === 'loopback') {
  const loopback = /^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(baseUrl);
  const port = loopback == null ? 0 : Number(loopback[1]);
  if (loopback == null || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Loopback probe must target an explicit 127.0.0.1 HTTP port.');
  }
} else {
  throw new Error('CONNECTION_PROBE_TARGET_KIND must be staging or loopback.');
}

const leadTimeSeconds = number(profile.leadTimeSeconds, 'leadTimeSeconds', 1, 120);
const warmupSpreadSeconds = number(
  profile.warmupSpreadSeconds,
  'warmupSpreadSeconds',
  0,
  120
);
const warmupSettleSeconds = number(
  profile.warmupSettleSeconds,
  'warmupSettleSeconds',
  0,
  60
);
const requestTimeoutSeconds = integer(
  profile.requestTimeoutSeconds,
  'requestTimeoutSeconds',
  1,
  120
);
const scenarioMaxDurationSeconds = integer(
  profile.scenarioMaxDurationSeconds,
  'scenarioMaxDurationSeconds',
  5,
  300
);

const admittedRate = new Rate('connection_probe_admitted_rate');
const healthyRate = new Rate('connection_probe_healthy_rate');
const attemptCount = new Counter('connection_probe_attempt_count');
const admittedCount = new Counter('connection_probe_admitted_count');
const healthyCount = new Counter('connection_probe_healthy_count');
const transportFailureCount = new Counter('connection_probe_transport_failure_count');
const httpUnhealthyCount = new Counter('connection_probe_http_unhealthy_count');
const prewarmTransportFailureCount = new Counter(
  'connection_probe_prewarm_transport_failure_count'
);
const prewarmHttpUnhealthyCount = new Counter(
  'connection_probe_prewarm_http_unhealthy_count'
);
const startSkew = new Trend('connection_probe_start_skew_ms', true);

const commonTags = {
  probe_run_id: runId,
  probe_mode: mode,
  probe_concurrency: String(concurrency),
  probe_repetition: String(repetition),
  probe_target: targetKind,
};

export const options = {
  scenarios: {
    connection_probe: {
      executor: 'per-vu-iterations',
      vus: concurrency,
      iterations: 1,
      maxDuration: `${scenarioMaxDurationSeconds}s`,
      exec: 'probe',
      tags: commonTags,
    },
  },
  summaryTrendStats: ['count', 'min', 'avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  systemTags: [
    'status',
    'method',
    'name',
    'scenario',
    'expected_response',
    'error',
    'error_code',
    'tls_version',
    'proto',
  ],
  noConnectionReuse: false,
  userAgent: `UniRide-Connection-Probe/${runId}`,
};

function healthRequest(stage) {
  return http.get(`${baseUrl}${profile.endpointPath}`, {
    timeout: `${requestTimeoutSeconds}s`,
    redirects: 0,
    tags: {
      ...commonTags,
      probe_stage: stage,
      probe_vu: String(__VU),
      name: `/health#${stage}`,
    },
    headers: {
      Accept: 'application/json',
      'X-Request-Id': `cp-${runId}-${mode}-${concurrency}-${repetition}-${__VU}-${stage}`,
    },
  });
}

function validHealthResponse(response) {
  if (response.status !== 200) return false;
  let body = null;
  try { body = response.json(); } catch (_) { return false; }
  if (body?.ok !== true || body?.status !== 'ok') return false;
  if (targetKind === 'staging') {
    return body.service === 'wallet-api' && body.releaseEnv === 'staging';
  }
  return body.service === 'connection-probe-loopback' && body.probeTarget === 'loopback';
}

export function setup() {
  const requiredLeadSeconds = mode === 'warm'
    ? warmupSpreadSeconds + warmupSettleSeconds
    : 0;
  return {
    targetEpochMs: Date.now() + Math.max(leadTimeSeconds, requiredLeadSeconds) * 1000,
  };
}

function waitUntil(epochMs) {
  const remainingMs = epochMs - Date.now();
  if (remainingMs > 0) sleep(remainingMs / 1000);
}

export function probe(data) {
  if (mode === 'warm') {
    const offsetSeconds = concurrency === 1
      ? 0
      : ((__VU - 1) / (concurrency - 1)) * warmupSpreadSeconds;
    if (offsetSeconds > 0) sleep(offsetSeconds);
    const prewarm = healthRequest('prewarm');
    if (prewarm.status <= 0) prewarmTransportFailureCount.add(1, commonTags);
    else if (!validHealthResponse(prewarm)) prewarmHttpUnhealthyCount.add(1, commonTags);
  }

  waitUntil(data.targetEpochMs);
  const actualStartMs = Date.now();
  startSkew.add(Math.abs(actualStartMs - data.targetEpochMs), commonTags);
  const response = healthRequest('burst');
  const admitted = response.status > 0;
  const healthy = validHealthResponse(response);

  attemptCount.add(1, commonTags);
  admittedRate.add(admitted, commonTags);
  healthyRate.add(healthy, commonTags);
  if (admitted) admittedCount.add(1, commonTags);
  else transportFailureCount.add(1, commonTags);
  if (healthy) healthyCount.add(1, commonTags);
  else if (admitted) httpUnhealthyCount.add(1, commonTags);

  check(response, {
    'connection admitted': () => admitted,
    'process health is valid': () => healthy,
  }, commonTags);
}

export function handleSummary(data) {
  const envelope = {
    schemaVersion: 1,
    runId,
    releaseSha,
    generatorId,
    targetKind,
    baseUrl,
    endpointPath: profile.endpointPath,
    profileSha256,
    mode,
    concurrency,
    repetition,
    generatedAt: new Date().toISOString(),
    metrics: data.metrics,
  };
  const attempts = data.metrics.connection_probe_attempt_count?.values?.count ?? 0;
  const admitted = data.metrics.connection_probe_admitted_count?.values?.count ?? 0;
  const healthy = data.metrics.connection_probe_healthy_count?.values?.count ?? 0;
  return {
    [summaryPath]: `${JSON.stringify(envelope, null, 2)}\n`,
    stdout: `connection probe ${targetKind}/${mode}/${concurrency}/r${repetition}: ` +
      `${healthy}/${attempts} healthy, ${admitted}/${attempts} admitted\n`,
  };
}
