import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import exec from 'k6/execution';
import { Counter, Rate, Trend } from 'k6/metrics';
import { SharedArray } from 'k6/data';

const targetEnvironment = required(__ENV.LOAD_TEST_TARGET_ENV, 'LOAD_TEST_TARGET_ENV')
  .toLowerCase();
if (targetEnvironment !== 'staging') {
  throw new Error('LOAD_TEST_TARGET_ENV must be staging. This workload refuses production.');
}

const apiBaseUrl = requiredHttpsUrl(__ENV.API_BASE_URL, 'API_BASE_URL');
const confirmedApiBaseUrl = requiredHttpsUrl(
  __ENV.LOAD_TEST_CONFIRM_API_BASE_URL,
  'LOAD_TEST_CONFIRM_API_BASE_URL',
);
if (confirmedApiBaseUrl !== apiBaseUrl) {
  throw new Error('LOAD_TEST_CONFIRM_API_BASE_URL must exactly match API_BASE_URL.');
}

const firebaseProjectId = required(
  __ENV.LOAD_TEST_FIREBASE_PROJECT_ID,
  'LOAD_TEST_FIREBASE_PROJECT_ID',
);
const confirmedProjectId = required(
  __ENV.LOAD_TEST_CONFIRM_PROJECT,
  'LOAD_TEST_CONFIRM_PROJECT',
);
if (confirmedProjectId !== firebaseProjectId) {
  throw new Error(
    'LOAD_TEST_CONFIRM_PROJECT must exactly match LOAD_TEST_FIREBASE_PROJECT_ID.',
  );
}

const firebaseApiKey = required(__ENV.FIREBASE_WEB_API_KEY, 'FIREBASE_WEB_API_KEY');
// k6 resolves open() paths relative to this script, not the invoking shell's
// working directory. The seeder writes into load-tests/.secrets, so this path
// must remain script-relative.
const usersFile = __ENV.LOAD_TEST_USERS_FILE || './.secrets/users.json';
const runId = normalizeRunId(__ENV.LOAD_TEST_RUN_ID || 'launch');
const profile = normalizeProfile(__ENV.LOAD_TEST_PROFILE || 'smoke');
const launchRate = boundedInteger(__ENV.LAUNCH_TOPUPS_PER_MINUTE, 10, 1, 10_000);
const transferDelayMinSeconds = boundedInteger(
  __ENV.TRANSFER_DELAY_MIN_SECONDS,
  12,
  0,
  300,
);
const transferDelayMaxSeconds = boundedInteger(
  __ENV.TRANSFER_DELAY_MAX_SECONDS,
  20,
  transferDelayMinSeconds,
  600,
);
const statusDeadlineSeconds = boundedInteger(
  __ENV.STATUS_DEADLINE_SECONDS,
  120,
  15,
  300,
);

const manifest = new SharedArray('staging-funding-load-test-users', () => {
  const parsed = JSON.parse(open(usersFile));
  if (parsed.projectId !== firebaseProjectId) {
    throw new Error(
      `User manifest project (${parsed.projectId}) does not match the confirmed staging project (${firebaseProjectId}).`,
    );
  }
  if (parsed.runId !== runId) {
    throw new Error(
      `LOAD_TEST_RUN_ID (${runId}) does not match the user manifest (${parsed.runId}).`,
    );
  }
  if (!Array.isArray(parsed.users) || parsed.users.length === 0) {
    throw new Error('The load-test user manifest contains no users.');
  }
  const identities = new Set();
  for (const user of parsed.users) {
    if (!user?.uid || !user?.email || !user?.password) {
      throw new Error('Every load-test user requires uid, email, and password.');
    }
    if (identities.has(user.uid) || identities.has(user.email)) {
      throw new Error('The load-test user manifest contains duplicate identities.');
    }
    identities.add(user.uid);
    identities.add(user.email);
  }
  return parsed.users;
});

const flowSuccess = new Rate('deposit_flow_success');
const flowFailures = new Counter('deposit_flow_failures');
const authenticationFailures = new Counter('deposit_authentication_failures_total');
const apiRateLimited = new Counter('deposit_api_rate_limited_total');
const providerRejected = new Counter('deposit_provider_rejected_total');
const reviewRequired = new Counter('deposit_review_required_total');
const initiatedTotal = new Counter('deposit_initiated_total');
const creditedTotal = new Counter('deposit_credited_total');
const initiationLatency = new Trend('deposit_initiation_latency_ms', true);
const manualCheckLatency = new Trend('deposit_manual_check_latency_ms', true);
const statusReadLatency = new Trend('deposit_status_read_latency_ms', true);
const confirmationConvergence = new Trend(
  'deposit_confirmation_to_credit_ms',
  true,
);
const endToEndLatency = new Trend('deposit_end_to_end_credit_ms', true);

const rateStages = profile === 'certification'
  ? [
      { duration: '5m', target: Math.max(1, Math.ceil(launchRate * 0.25)) },
      { duration: '5m', target: Math.max(1, Math.ceil(launchRate * 0.5)) },
      { duration: '15m', target: launchRate },
      { duration: '15m', target: launchRate * 2 },
      { duration: '15m', target: launchRate * 3 },
      // Enter and hold the 5x spike instead of merely reaching 5x at the end
      // of a two-minute ramp.
      { duration: '10s', target: launchRate * 5 },
      { duration: '2m', target: launchRate * 5 },
      // Return to 1x before the soak. Without this transition, k6 would ramp
      // from 5x to 1x across the entire soak and average roughly 3x.
      { duration: '10s', target: launchRate },
      { duration: __ENV.SOAK_DURATION || '1h', target: launchRate },
      { duration: '2m', target: 0 },
    ]
  : [
      { duration: __ENV.SMOKE_DURATION || '2m', target: 1 },
      { duration: '10s', target: 0 },
    ];
const maximumRate = profile === 'certification' ? launchRate * 5 : 1;
const preAllocatedVUs = Math.min(manifest.length, Math.max(10, maximumRate * 2));
const maxVUs = Math.min(manifest.length, Math.max(25, maximumRate * 3));

if (manifest.length < maxVUs) {
  throw new Error(
    `The manifest contains ${manifest.length} users but this profile requires at least ${maxVUs}.`,
  );
}

// Smoke runs are functional preflights with too few samples for meaningful
// percentile enforcement. They still record every Trend below so min/max and
// the full observed distribution remain available in the JSON summary.
const certificationLatencyThresholds = profile === 'certification'
  ? {
      deposit_initiation_latency_ms: ['p(95)<2000', 'p(99)<5000'],
      deposit_manual_check_latency_ms: ['p(95)<10000', 'p(99)<12000'],
      deposit_status_read_latency_ms: ['p(95)<500', 'p(99)<1000'],
      deposit_confirmation_to_credit_ms: ['p(95)<15000', 'p(99)<30000'],
      deposit_end_to_end_credit_ms: ['p(95)<45000', 'p(99)<90000'],
    }
  : {};

export const options = {
  discardResponseBodies: false,
  summaryTrendStats: ['min', 'avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  scenarios: {
    deposit_flow: {
      executor: 'ramping-arrival-rate',
      startRate: 1,
      timeUnit: '1m',
      preAllocatedVUs,
      maxVUs,
      stages: rateStages,
      gracefulStop: '2m',
      tags: { flow: 'native_bank_transfer_funding', profile, environment: 'staging' },
    },
  },
  thresholds: {
    checks: ['rate>0.99'],
    http_req_failed: ['rate==0'],
    dropped_iterations: ['count==0'],
    deposit_flow_success: ['rate>0.99'],
    deposit_flow_failures: ['count==0'],
    deposit_authentication_failures_total: ['count==0'],
    deposit_api_rate_limited_total: ['count==0'],
    deposit_provider_rejected_total: ['count==0'],
    deposit_review_required_total: ['count==0'],
    deposit_initiated_total: ['count>0'],
    ...certificationLatencyThresholds,
  },
};

let authentication = null;
let nextInitiationAt = 0;

function required(value, name) {
  const normalized = `${value || ''}`.trim();
  if (!normalized) throw new Error(`${name} is required.`);
  return normalized;
}

function requiredHttpsUrl(value, name) {
  const normalized = required(value, name).replace(/\/+$/, '');
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/.*)?$/.test(normalized)) {
    throw new Error(`${name} must be an absolute HTTPS URL.`);
  }
  return normalized;
}

function normalizeRunId(value) {
  const normalized = `${value}`.trim().toLowerCase();
  if (!/^[a-z0-9]{1,20}$/.test(normalized)) {
    throw new Error('LOAD_TEST_RUN_ID must contain 1-20 lowercase letters or numbers.');
  }
  return normalized;
}

function normalizeProfile(value) {
  const normalized = `${value}`.trim().toLowerCase();
  if (!['smoke', 'certification'].includes(normalized)) {
    throw new Error('LOAD_TEST_PROFILE must be smoke or certification.');
  }
  return normalized;
}

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, parsed));
}

function currentCredential() {
  const index = exec.vu.idInTest - 1;
  if (index < 0 || index >= manifest.length) {
    fail(`VU ${exec.vu.idInTest} has no unique staging credential.`);
  }
  return manifest[index];
}

function signInRequest(credential) {
  const response = http.post(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${firebaseApiKey}`,
    JSON.stringify({
      email: credential.email,
      password: credential.password,
      returnSecureToken: true,
    }),
    {
      headers: { 'content-type': 'application/json' },
      tags: { operation: 'firebase_sign_in' },
      timeout: '15s',
    },
  );
  if (response.status !== 200) {
    authenticationFailures.add(1);
    fail(`Staging Firebase sign-in failed with HTTP ${response.status}.`);
  }
  const body = parseJson(response);
  if (!body?.idToken || !body?.refreshToken) {
    authenticationFailures.add(1);
    fail('Staging Firebase sign-in returned an invalid token response.');
  }
  return {
    idToken: body.idToken,
    refreshToken: body.refreshToken,
    expiresAt: Date.now() + Number(body.expiresIn || 3600) * 1000,
  };
}

function refreshAuthentication() {
  const response = http.post(
    `https://securetoken.googleapis.com/v1/token?key=${firebaseApiKey}`,
    `grant_type=refresh_token&refresh_token=${encodeURIComponent(authentication.refreshToken)}`,
    {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      tags: { operation: 'firebase_token_refresh' },
      timeout: '15s',
    },
  );
  const body = parseJson(response);
  if (response.status !== 200 || !body?.id_token || !body?.refresh_token) {
    authenticationFailures.add(1);
    authentication = signInRequest(currentCredential());
    return;
  }
  authentication = {
    idToken: body.id_token,
    refreshToken: body.refresh_token,
    expiresAt: Date.now() + Number(body.expires_in || 3600) * 1000,
  };
}

function idToken() {
  if (!authentication) authentication = signInRequest(currentCredential());
  if (authentication.expiresAt - Date.now() < 60_000) refreshAuthentication();
  return authentication.idToken;
}

function apiParams(operation, requestId, timeout = '20s', token = idToken()) {
  return {
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-request-id': requestId,
    },
    tags: { operation },
    timeout,
  };
}

function parseJson(response) {
  try {
    return response.json();
  } catch (_) {
    return null;
  }
}

function noteRateLimit(response) {
  if (response.status === 429) apiRateLimited.add(1);
}

function failFlow(message) {
  flowSuccess.add(false);
  flowFailures.add(1);
  console.error(message);
}

function terminalStatus(status) {
  return ['CREDITED', 'FAILED', 'REVIEW_REQUIRED'].includes(status);
}

function pollDelayMilliseconds(poll, serverRetryAfterMs) {
  if (poll === 0 && Number.isInteger(serverRetryAfterMs)) {
    return Math.max(1000, Math.min(10_000, serverRetryAfterMs));
  }
  return [2000, 3000, 5000, 10_000][Math.min(poll, 3)];
}

export function setup() {
  const health = http.get(`${apiBaseUrl}/health`, {
    tags: { operation: 'api_health' },
    timeout: '10s',
  });
  if (health.status !== 200) {
    throw new Error(`The confirmed staging API is unhealthy: HTTP ${health.status}.`);
  }

  const setupAuthentication = signInRequest(manifest[0]);
  const authenticatedProbe = http.get(
    `${apiBaseUrl}/wallet/funding/intents?scope=unresolved&limit=1`,
    apiParams('staging_auth_probe', `load_${runId}_setup`, '10s', setupAuthentication.idToken),
  );
  if (authenticatedProbe.status !== 200) {
    const probeBody = parseJson(authenticatedProbe);
    const probeReason = probeBody?.code || probeBody?.error || 'unknown';
    throw new Error(
      `The staging API rejected a staging Firebase user: HTTP ${authenticatedProbe.status}, reason=${probeReason}.`,
    );
  }
  return {
    startedAt: new Date().toISOString(),
    runId,
    profile,
    launchRate,
    targetEnvironment,
  };
}

export default function () {
  if (Date.now() < nextInitiationAt) {
    sleep((nextInitiationAt - Date.now()) / 1000);
  }
  // Keep each virtual user within the same five-initiations-per-minute limit
  // enforced for real users, including when an iteration fails quickly.
  nextInitiationAt = Date.now() + 13_000;

  const iteration = exec.scenario.iterationInTest;
  const requestId = `load_${runId}_${exec.vu.idInTest}_${iteration}_${Date.now()}`;
  const amount = 110 + ((exec.vu.idInTest + iteration) % 19891);
  const initiatedAt = Date.now();
  const initiation = http.post(
    `${apiBaseUrl}/wallet/funding/intents`,
    JSON.stringify({
      amount,
      currency: 'NGN',
      method: 'bank_transfer',
      clientRequestId: requestId,
    }),
    apiParams('funding_initiate', requestId),
  );
  noteRateLimit(initiation);
  initiationLatency.add(initiation.timings.duration);
  const initiationBody = parseJson(initiation);
  if (initiationBody?.intent?.initiationState === 'PROVIDER_REJECTED') {
    providerRejected.add(1);
  }
  const initiated = check(initiation, {
    'funding initiation succeeds': (response) => response.status === 201,
    'real Flutterwave test bank instructions are returned': () =>
      ['AWAITING_PAYMENT', 'CREDITED'].includes(initiationBody?.intent?.status) &&
      Boolean(initiationBody?.intent?.paymentInstructions?.bankName) &&
      Boolean(initiationBody?.intent?.paymentInstructions?.accountNumber) &&
      Number.isFinite(initiationBody?.intent?.payableAmount) &&
      initiationBody.intent.payableAmount > 0,
  });
  if (!initiated) {
    failFlow(
      `Initiation failed: HTTP ${initiation.status}, request=${requestId}, state=${initiationBody?.intent?.initiationState || 'unknown'}.`,
    );
    return;
  }
  initiatedTotal.add(1);

  const intentId = initiationBody.intent.intentId;
  sleep(
    transferDelayMinSeconds +
      Math.random() * (transferDelayMaxSeconds - transferDelayMinSeconds),
  );

  // Flutterwave test-mode NGN bank transfers auto-settle after a few seconds.
  // This call is the same action as the app's "I've made this transfer" button.
  const confirmationStartedAt = Date.now();
  const manualCheck = http.post(
    `${apiBaseUrl}/wallet/funding/intents/${encodeURIComponent(intentId)}/check`,
    '{}',
    apiParams('funding_manual_check', `${requestId}_check`, '12s'),
  );
  noteRateLimit(manualCheck);
  manualCheckLatency.add(manualCheck.timings.duration);
  const manualBody = parseJson(manualCheck);
  if (![200, 202].includes(manualCheck.status) || !manualBody?.intent) {
    failFlow(`Manual confirmation failed for ${intentId}: HTTP ${manualCheck.status}.`);
    return;
  }

  let current = manualBody.intent;
  const deadline = Date.now() + statusDeadlineSeconds * 1000;
  let poll = 0;
  while (!terminalStatus(current?.status) && Date.now() < deadline) {
    const delayMs = pollDelayMilliseconds(poll, Number(manualBody.retryAfterMs));
    sleep(delayMs / 1000);
    const statusResponse = http.get(
      `${apiBaseUrl}/wallet/funding/intents/${encodeURIComponent(intentId)}`,
      apiParams('funding_status', `${requestId}_status_${poll}`, '5s'),
    );
    noteRateLimit(statusResponse);
    statusReadLatency.add(statusResponse.timings.duration);
    if (statusResponse.status !== 200) {
      failFlow(`Status read failed for ${intentId}: HTTP ${statusResponse.status}.`);
      return;
    }
    current = parseJson(statusResponse)?.intent;
    if (!current) {
      failFlow(`Status read returned no funding intent for ${intentId}.`);
      return;
    }
    poll += 1;
  }

  const credited = check(current, {
    'exact funding intent is credited': (intent) =>
      intent?.intentId === intentId && intent?.status === 'CREDITED',
    'credited amount is safe': (intent) =>
      Number.isInteger(intent?.creditedAmount) && intent.creditedAmount > 0,
  });
  if (current?.status === 'REVIEW_REQUIRED') reviewRequired.add(1);
  if (!credited) {
    failFlow(
      `Funding intent ${intentId} ended as ${current?.status || 'unknown'} instead of CREDITED.`,
    );
    return;
  }

  confirmationConvergence.add(Date.now() - confirmationStartedAt);
  endToEndLatency.add(Date.now() - initiatedAt);
  creditedTotal.add(1);
  flowSuccess.add(true);
}

export function handleSummary(data) {
  const output = JSON.stringify(
    {
      schemaVersion: 1,
      environment: targetEnvironment,
      apiBaseUrl,
      firebaseProjectId,
      runId,
      profile,
      launchTopupsPerMinute: launchRate,
      generatedAt: new Date().toISOString(),
      metrics: data.metrics,
      rootGroup: data.root_group,
    },
    null,
    2,
  );
  return {
    stdout: `${output}\n`,
    [`load-tests/results/${runId}-${profile}-k6-summary.json`]: output,
  };
}
