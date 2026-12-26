const assert = require('node:assert/strict');
const path = require('node:path');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const {
  STAGING_API_BASE_URL,
  STAGING_PROJECT_ID,
  actorForPayment,
  assertStagingEnvironment,
  buildExpectedPayments,
  expectedPaymentCount,
  phaseDefinitions,
  plannedRunDurationSeconds,
  readProfile,
  requiredOpeningBalances,
  validateFixtureManifest,
  validateProfile,
} = require('../loadTest/qrPaymentLoad');
const {
  compareManifests,
  validateActorTokens,
} = require('../scripts/preflight-qr-payment-load-run');
const {
  ensurePinViaApi,
  fixtureFundingPlan,
} = require('../scripts/prepare-qr-payment-load-run');
const { createWalletPinHash, verifyWalletPin } = require('../walletController');

const profilePath = path.resolve(__dirname, '../../load-tests/qr-payment-profile.json');

function context(runId = 'qrload1') {
  return {
    projectId: STAGING_PROJECT_ID,
    apiBaseUrl: STAGING_API_BASE_URL,
    runId,
    releaseSha: 'abcdef1234567890',
  };
}

function fixtures(profile, runId = 'qrload1') {
  return {
    schemaVersion: 2,
    projectId: STAGING_PROJECT_ID,
    apiBaseUrl: STAGING_API_BASE_URL,
    runId,
    releaseSha: 'abcdef1234567890',
    profileSha256: 'profile_hash',
    students: Array.from({ length: profile.minimumStudents }, (_, index) => ({
      uid: `loadtest_${runId}_student_${index}`,
      displayName: `Load Test student ${index + 1}`,
      email: `student${index}@example.com`, password: 'Synthetic!Password123',
      role: 'student', pin: '1234', token: 'synthetic-test-token-123', openingBalanceNgn: 5000,
      openingPendingWithdrawalNgn: 0, openingFractionalKobo: 0, openingWalletVersion: 1,
      openingTotalSpentNgn: 0, openingTotalReceivedNgn: 0,
    })),
    drivers: Array.from({ length: profile.driverCount }, (_, index) => ({
      uid: `loadtest_${runId}_driver_${index}`,
      displayName: `Load Test Driver ${index + 1}`,
      email: `driver${index}@example.com`, password: 'Synthetic!Password123',
      role: 'driver', pin: '1234', token: 'synthetic-test-token-123', openingBalanceNgn: 0,
      openingPendingWithdrawalNgn: 0, openingFractionalKobo: 0, openingWalletVersion: 0,
      openingTotalSpentNgn: 0, openingTotalReceivedNgn: 0,
    })),
  };
}

test('default QR load profile produces the exact requested workload', async () => {
  const { profile } = await readProfile(profilePath);
  const phases = phaseDefinitions(profile);
  assert.deepEqual(
    phases.filter((phase) => phase.name.startsWith('hot_')).map((phase) => phase.count),
    [6, 10, 15]
  );
  assert.deepEqual(
    phases.filter((phase) => phase.name.startsWith('distributed_')).map((phase) => phase.count),
    [300, 500]
  );
  assert.equal(phases.find((phase) => phase.name === 'steady').count, 18000);
  assert.equal(expectedPaymentCount(profile), 18952);
  assert.equal(plannedRunDurationSeconds(profile), 2515);
});

test('fixture PIN provisioning exercises the authenticated API and verifies the stored hash', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    const body = url.endsWith('/wallet/pin/status')
      ? { pinSet: false }
      : { success: true, pinSet: true };
    return { status: 200, async text() { return JSON.stringify(body); } };
  };
  try {
    const security = await createWalletPinHash('1234');
    await ensurePinViaApi({
      baseUrl: STAGING_API_BASE_URL,
      token: 'fixture-token',
      pin: '1234',
      actor: { uid: 'loadtest_run_student_1' },
      wallets: { async getWalletSecurity() { return security; } },
      verifyPin: verifyWalletPin,
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, `${STAGING_API_BASE_URL}/wallet/pin/status`);
    assert.equal(calls[0].options.headers.authorization, 'Bearer fixture-token');
    assert.equal(calls[1].url, `${STAGING_API_BASE_URL}/wallet/pin/setup`);
    assert.equal(calls[1].options.method, 'POST');
    assert.deepEqual(JSON.parse(calls[1].options.body), { pin: '1234' });
  } finally {
    global.fetch = originalFetch;
  }
});

test('fixture PIN verification fails closed when an existing PIN differs', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    status: 200,
    async text() { return JSON.stringify({ pinSet: true }); },
  });
  try {
    const security = await createWalletPinHash('9999');
    await assert.rejects(
      ensurePinViaApi({
        baseUrl: STAGING_API_BASE_URL,
        token: 'fixture-token',
        pin: '1234',
        actor: { uid: 'loadtest_run_student_1' },
        wallets: { async getWalletSecurity() { return security; } },
        verifyPin: verifyWalletPin,
      }),
      /does not have the deterministic wallet PIN/
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('preflight detects Render capacity drift but permits environment isolation', async () => {
  const root = path.resolve(__dirname, '../..');
  const [staging, production] = await Promise.all([
    readFile(path.join(root, 'render.staging.yaml'), 'utf8'),
    readFile(path.join(root, 'render.production.yaml'), 'utf8'),
  ]);
  assert.deepEqual(compareManifests(staging, production), []);
  const drifted = production.replace('plan: starter', 'plan: standard');
  assert.ok(compareManifests(staging, drifted).some((finding) => finding.includes('/plan:')));
});

test('preflight rejects stale or wrongly claimed Firebase actor tokens', async () => {
  const { profile } = await readProfile(profilePath);
  const data = fixtures(profile);
  const nowMs = Date.parse('2026-12-03T00:00:00.000Z');
  const token = (actor, exp) => {
    const role = actor.role === 'driver' ? 'rider' : 'student';
    const payload = Buffer.from(JSON.stringify({
      aud: STAGING_PROJECT_ID,
      sub: actor.uid,
      app_role: role,
      load_test: true,
      load_test_run_id: data.runId,
      exp,
    })).toString('base64url');
    return `header.${payload}.signature`;
  };
  const exp = Math.ceil((nowMs + (plannedRunDurationSeconds(profile) + 600) * 1000) / 1000);
  for (const actor of [...data.students, ...data.drivers]) actor.token = token(actor, exp);
  assert.equal(validateActorTokens({
    fixtures: data, profile, context: context(), nowMs,
  }).actorCount, 570);
  data.students[0].token = token(data.students[0], Math.floor(nowMs / 1000));
  assert.throws(() => validateActorTokens({
    fixtures: data, profile, context: context(), nowMs,
  }), /stale or has invalid staging claims/);
});

test('distributed assignment gives every driver the exact per-driver count', async () => {
  const { profile } = await readProfile(profilePath);
  const data = fixtures(profile);
  for (const phase of phaseDefinitions(profile).filter((item) => item.name.startsWith('distributed_'))) {
    const counts = new Map();
    for (let sequence = 0; sequence < phase.count; sequence += 1) {
      const { studentIndex, driverIndex } = actorForPayment({ phase, sequence, fixtures: data, profile });
      assert.ok(studentIndex >= 0 && studentIndex < profile.minimumStudents);
      counts.set(driverIndex, (counts.get(driverIndex) ?? 0) + 1);
    }
    assert.equal(counts.size, 50);
    assert.deepEqual(new Set(counts.values()), new Set([phase.perDriver]));
  }
});

test('expected manifest has unique IDs and computes every student funding requirement', async () => {
  const { profile } = await readProfile(profilePath);
  const data = fixtures(profile);
  const payments = buildExpectedPayments({ profile, fixtures: data, runId: data.runId });
  assert.equal(new Set(payments.map((payment) => payment.clientRequestId)).size, payments.length);
  const required = requiredOpeningBalances(payments);
  assert.equal([...required.values()].reduce((total, amount) => total + amount, 0),
    payments.reduce((total, payment) => total + payment.walletDebitAmount, 0));
  assert.doesNotThrow(() => validateFixtureManifest({
    fixtures: data, profile, context: context(), profileSha256: 'profile_hash',
  }));
});

test('fixture validation rejects insufficient funds and duplicate identities', async () => {
  const { profile } = await readProfile(profilePath);
  const data = fixtures(profile);
  data.students[0].openingBalanceNgn = 0;
  assert.throws(() => validateFixtureManifest({
    fixtures: data, profile, context: context(), profileSha256: 'profile_hash',
  }), /enough opening balance/);
  const duplicate = fixtures(profile);
  duplicate.drivers[0].uid = duplicate.students[0].uid;
  assert.throws(() => validateFixtureManifest({
    fixtures: duplicate, profile, context: context(), profileSha256: 'profile_hash',
  }), /duplicate driver fixture/);
});

test('profile validation rejects unsafe sizing and certification without frozen SLOs', () => {
  const base = {
    schemaVersion: 1, mode: 'characterization', paymentAmountsNgn: [50], serviceChargeNgn: 10,
    pricingPolicyVersion: 'qr_payment_v4',
    hotDriverConcurrentUsers: [6], driverCount: 50, distributedUsersPerDriver: [10],
    minimumStudents: 499, observedDriverCount: 10, smokeIterations: 1,
    warmupRatePerSecond: 1, warmupDurationSeconds: 1, steadyRatePerSecond: 10,
    steadyDurationSeconds: 60, phaseGapSeconds: 60, burstRendezvousDelayMs: 1000,
    requestTimeoutSeconds: 20, burstStartSkewP95Ms: 100, burstStartSkewMaxMs: 250,
    cooldownSeconds: 60,
    openingBalanceNgn: 5000, balanceSafetyReserveNgn: 500,
    formalRuns: 3, latencyThresholds: null,
  };
  assert.throws(() => validateProfile(base), /at least 520/);
  assert.throws(() => validateProfile({ ...base, minimumStudents: 520, mode: 'certification' }),
    /requires latencyThresholds/);
  assert.throws(() => validateProfile({
    ...base,
    minimumStudents: 520,
    steadyRatePerSecond: 100,
  }), /at least 600/);
  assert.throws(() => validateProfile({
    ...base,
    minimumStudents: 520,
    openingBalanceNgn: 800,
  }), /openingBalanceNgn must be at least 860/);
});

test('environment guard rejects every production or unconfirmed target', () => {
  const valid = {
    LOAD_TEST_TARGET_ENV: 'staging',
    GCLOUD_PROJECT: STAGING_PROJECT_ID,
    LOAD_TEST_CONFIRM_PROJECT: STAGING_PROJECT_ID,
    API_BASE_URL: STAGING_API_BASE_URL,
    LOAD_TEST_CONFIRM_API_BASE_URL: STAGING_API_BASE_URL,
    LOAD_TEST_RUN_ID: 'qrload1',
    LOAD_TEST_RELEASE_SHA: 'abcdef1',
  };
  assert.deepEqual(assertStagingEnvironment(valid), {
    projectId: STAGING_PROJECT_ID, apiBaseUrl: STAGING_API_BASE_URL,
    runId: 'qrload1', releaseSha: 'abcdef1',
  });
  assert.throws(() => assertStagingEnvironment({ ...valid,
    LOAD_TEST_TARGET_ENV: 'production' }), /exactly staging/);
  assert.throws(() => assertStagingEnvironment({ ...valid,
    GCLOUD_PROJECT: 'uniride-142c3', LOAD_TEST_CONFIRM_PROJECT: 'uniride-142c3' }),
    /restricted to confirmed uniride-staging/);
  assert.throws(() => assertStagingEnvironment({ ...valid,
    API_BASE_URL: 'https://uniride-api-production.onrender.com',
    LOAD_TEST_CONFIRM_API_BASE_URL: 'https://uniride-api-production.onrender.com' }),
    /restricted to https:\/\/uniride-api-staging/);
});

test('fixture refills are idempotently sequenced from authoritative wallet versions', () => {
  assert.deepEqual(fixtureFundingPlan({ availableBalance: 5000, walletVersion: 4 }, 5000), {
    required: false, amount: 0, fundingSequence: 4,
  });
  assert.deepEqual(fixtureFundingPlan({ availableBalance: 4760, walletVersion: 8 }, 5000), {
    required: true, amount: 240, fundingSequence: 8,
  });
  assert.deepEqual(fixtureFundingPlan({ availableBalance: 4950, walletVersion: 9 }, 5000), {
    required: true, amount: 110, fundingSequence: 9,
  });
});

test('raw k6 analysis joins every request and reports phase and driver distributions', async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'qr-analysis-test-'));
  try {
    const expectedPath = path.join(temporaryDirectory, 'expected.json');
    const summaryPath = path.join(temporaryDirectory, 'summary.json');
    const rawPath = path.join(temporaryDirectory, 'raw.jsonl');
    const outputPath = path.join(temporaryDirectory, 'analysis.json');
    const csvPath = path.join(temporaryDirectory, 'rows.csv');
    const payments = [0, 1].map((sequence) => ({
      clientRequestId: `lt_run_hot_2_${sequence}`,
      phase: 'hot_2',
      sequence,
      studentId: `student_${sequence}`,
      driverId: 'driver_0',
      amount: 50,
      measured: true,
    }));
    await Promise.all([
      writeFile(expectedPath, JSON.stringify({
        runId: 'run', releaseSha: 'abcdef1', profileSha256: 'profile', payments,
      })),
      writeFile(summaryPath, JSON.stringify({
        runId: 'run', releaseSha: 'abcdef1', profileSha256: 'profile',
      })),
      writeFile(rawPath, [12, 20].map((value, sequence) => JSON.stringify({
        type: 'Point',
        metric: 'qr_payment_receipt_ms',
        data: {
          value,
          time: `2026-12-04T00:00:0${sequence}Z`,
          tags: { payment_phase: 'hot_2', request_sequence: String(sequence) },
        },
      })).join('\n') + '\n'),
    ]);
    const analyzer = path.resolve(__dirname, '../../load-tests/analyze-qr-payment-results.cjs');
    const result = spawnSync(process.execPath, [
      analyzer,
      '--raw', rawPath,
      '--summary', summaryPath,
      '--expected', expectedPath,
      '--output', outputPath,
      '--csv', csvPath,
    ], { encoding: 'utf8', shell: false });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(await readFile(outputPath, 'utf8'));
    assert.equal(report.complete, true);
    assert.equal(report.byPhase.hot_2.p95, 20);
    assert.equal(report.byDriver.driver_0.count, 2);
    assert.equal(report.byPhaseAndDriver['hot_2:driver_0'].median, 12);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test('structured server-log analysis correlates timing and transaction retries', async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'qr-log-analysis-test-'));
  try {
    const expectedPath = path.join(temporaryDirectory, 'expected.json');
    const logsPath = path.join(temporaryDirectory, 'logs.ndjson');
    const outputPath = path.join(temporaryDirectory, 'analysis.json');
    const csvPath = path.join(temporaryDirectory, 'rows.csv');
    const payment = {
      requestId: 'lt-run-hot_6-0',
      clientRequestId: 'lt_run_hot_6_0',
      phase: 'hot_6',
      studentId: 'loadtest_run_student_1',
      driverId: 'loadtest_run_driver_1',
      amount: 50,
      walletDebitAmount: 60,
      serviceChargeAmount: 10,
      pricingPolicyVersion: 'qr_payment_v4',
    };
    await Promise.all([
      writeFile(expectedPath, JSON.stringify({
        schemaVersion: 1,
        runId: 'run',
        releaseSha: 'abcdef1',
        payments: [payment],
      })),
      writeFile(logsPath, JSON.stringify({ message: JSON.stringify({
        event: 'wallet_pay_driver_success',
        requestId: payment.requestId,
        loadTestPhase: payment.phase,
        userId: payment.studentId,
        driverId: payment.driverId,
        txId: 'tx_1',
        amount: 50,
        walletDebitAmount: 60,
        serviceChargeAmount: 10,
        pricingPolicyVersion: 'qr_payment_v4',
        transactionAttemptCount: 2,
        transactionDurationMs: 12,
        preTransactionDurationMs: 4,
        totalDurationMs: 16,
      }) }) + '\n'),
    ]);
    const analyzer = path.resolve(
      __dirname,
      '../../load-tests/analyze-qr-payment-server-logs.cjs'
    );
    const result = spawnSync(process.execPath, [
      analyzer,
      '--expected', expectedPath,
      '--logs', logsPath,
      '--output', outputPath,
      '--csv', csvPath,
    ], { encoding: 'utf8', shell: false });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(await readFile(outputPath, 'utf8'));
    assert.equal(report.complete, true);
    assert.equal(report.retriedTransactions, 1);
    assert.equal(report.byPhase.hot_6.maximumAttempts, 2);
    assert.equal(report.firestoreTransactionMs.p95, 12);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
