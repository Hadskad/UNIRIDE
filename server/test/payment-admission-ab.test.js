const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  assertStagingCampaignEnvironment,
  buildCellPayments,
  buildCells,
  orderCellsForCampaign,
  requiredBalancesForCampaign,
  shardPayments,
  validateFixturePool,
  validateProfile,
} = require('../loadTest/paymentAdmissionAb');
const {
  decryptEnvelope,
  encryptBuffer,
} = require('../../load-tests/payment-admission-ab-secret.cjs');
const {
  safeEnvironment,
} = require('../../load-tests/run-payment-admission-ab-cell.cjs');
const {
  validateHost,
  validateRemotePath,
} = require('../../load-tests/coordinate-payment-admission-ab-cell.cjs');
const {
  classify,
  groupState,
} = require('../../load-tests/consolidate-payment-admission-ab-campaign.cjs');
const {
  disruptiveEvents,
  isPaymentRequestLog,
  metricEqualsThroughout,
} = require('../../load-tests/capture-payment-admission-ab-render.cjs');
const {
  validateRenderIdentity,
} = require('../../load-tests/verify-payment-admission-ab-stage.cjs');
const {
  validateExceptionalExecution,
} = require('../scripts/prepare-payment-admission-ab-cell');

const profilePath = path.resolve(__dirname, '../../load-tests/payment-admission-ab-profile.json');

async function profile() {
  return validateProfile(JSON.parse((await readFile(profilePath, 'utf8')).replace(/^\uFEFF/, '')));
}

function fixtures(value) {
  return {
    schemaVersion: 2,
    projectId: 'uniride-staging',
    apiBaseUrl: 'https://uniride-api-staging.onrender.com',
    runId: 'morning',
    students: Array.from({ length: value.studentCount }, (_, index) => ({
      uid: `loadtest_morning_student_${String(index + 1).padStart(5, '0')}`,
      displayName: `Morning Student ${index + 1}`,
      email: `student${index}@example.invalid`,
      password: 'Synthetic-Password-123!',
      pin: '1234',
      role: 'student',
    })),
    drivers: Array.from({ length: value.driverCount }, (_, index) => ({
      uid: `loadtest_morning_driver_${String(index + 1).padStart(5, '0')}`,
      displayName: `Morning Driver ${index + 1}`,
      email: `driver${index}@example.invalid`,
      password: 'Synthetic-Password-123!',
      pin: '1234',
      role: 'driver',
    })),
  };
}

test('A/B profile freezes 72 unique cells and alternates deterministic execution order', async () => {
  const value = await profile();
  const cells = buildCells(value);
  assert.equal(cells.length, 72);
  assert.equal(new Set(cells.map((cell) => cell.cellId)).size, 72);
  const first = orderCellsForCampaign(value, 'abmorning01');
  const second = orderCellsForCampaign(value, 'abmorning01');
  assert.deepEqual(first, second);
  assert.equal(new Set(first.cells.map((cell) => cell.cellId)).size, 72);
  assert.notDeepEqual(
    first.cells.filter((cell) => cell.apiInstances === 1 && cell.repetition === 1)
      .map((cell) => cell.cellId),
    first.cells.filter((cell) => cell.apiInstances === 1 && cell.repetition === 2)
      .map((cell) => cell.cellId.replace(/-r2$/, '-r1'))
  );
});

test('A/B fixture pool is reused under a distinct campaign and shards 3+3 or 5+5 per driver', async () => {
  const value = await profile();
  const pool = validateFixturePool({ fixtures: fixtures(value), profile: value });
  const cells = buildCells(value);
  for (const totalUsers of [300, 500]) {
    const cell = cells.find((candidate) =>
      candidate.totalUsers === totalUsers && candidate.topology === 'laptop-cloud-split');
    const payments = buildCellPayments({
      profile: value, fixtures: pool, campaignId: 'abmorning01', cell,
    });
    const replacement = buildCellPayments({
      profile: value, fixtures: pool, campaignId: 'abmorning01', cell, execution: 2,
    });
    assert.equal(new Set(payments.map((payment) => payment.clientRequestId)).size, totalUsers);
    assert.ok(payments.every((payment) => payment.clientRequestId.includes('abmorning01')));
    assert.ok(payments.every((payment) => payment.studentId.includes('_morning_')));
    assert.equal(new Set([
      ...payments.map((payment) => payment.clientRequestId),
      ...replacement.map((payment) => payment.clientRequestId),
    ]).size, totalUsers * 2);
    for (let driver = 0; driver < 50; driver += 1) {
      const perDriver = payments.filter((payment) => payment.driverIndex === driver);
      assert.equal(perDriver.filter((payment) => payment.generatorIndex === 0).length,
        totalUsers === 300 ? 3 : 5);
      assert.equal(perDriver.filter((payment) => payment.generatorIndex === 1).length,
        totalUsers === 300 ? 3 : 5);
    }
    assert.equal(shardPayments(payments, cell.topology, 0).length, totalUsers / 2);
    assert.equal(shardPayments(payments, cell.topology, 1).length, totalUsers / 2);
  }
});

test('full campaign balance calculation is deficit-targeted and stays under the frozen ceiling', async () => {
  const value = await profile();
  const balances = requiredBalancesForCampaign({ profile: value, cells: buildCells(value) });
  assert.equal(balances.size, 520);
  assert.equal(Math.max(...balances.values()), 9640);
  assert.equal(balances.get(499), 5320);
  assert.equal(balances.get(519), 1000);
  assert.ok([...balances.values()].every((amount) => amount <= value.maximumTargetBalanceNgn));
});

test('every staging entry guard rejects production and incomplete release identity', () => {
  const valid = {
    LOAD_TEST_TARGET_ENV: 'staging',
    RELEASE_ENV: 'staging',
    LOAD_TEST_CONFIRM_RELEASE_ENV: 'staging',
    API_BASE_URL: 'https://uniride-api-staging.onrender.com',
    LOAD_TEST_CONFIRM_API_BASE_URL: 'https://uniride-api-staging.onrender.com',
    GCLOUD_PROJECT: 'uniride-staging',
    LOAD_TEST_CONFIRM_PROJECT: 'uniride-staging',
    LOAD_TEST_RUN_ID: 'abmorning01',
    LOAD_TEST_RELEASE_SHA: 'a'.repeat(40),
  };
  assert.equal(assertStagingCampaignEnvironment(valid).projectId, 'uniride-staging');
  assert.throws(() => assertStagingCampaignEnvironment({
    ...valid,
    LOAD_TEST_TARGET_ENV: 'production',
    API_BASE_URL: 'https://uniride-api.onrender.com',
  }), /restricted to confirmed staging/);
  assert.throws(() => assertStagingCampaignEnvironment({
    ...valid, LOAD_TEST_RELEASE_SHA: 'abc1234',
  }), /full 40-character/);
  assert.throws(() => assertStagingCampaignEnvironment({
    ...valid, LOAD_TEST_CONFIRM_RELEASE_ENV: 'production',
  }), /restricted to confirmed staging/);
});

test('secret shard encryption authenticates ciphertext and runner environment redacts parent secrets', () => {
  const key = randomBytes(32).toString('base64url');
  const plaintext = Buffer.from('{"token":"fixture-secret"}', 'utf8');
  const envelope = encryptBuffer(plaintext, key, () => Buffer.alloc(12, 7));
  assert.equal(decryptEnvelope(envelope, key).toString('utf8'), plaintext.toString('utf8'));
  const tampered = { ...envelope, ciphertext: `${envelope.ciphertext.slice(0, -1)}A` };
  assert.throws(() => decryptEnvelope(tampered, key));
  const previous = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = 'must-not-leak';
  try {
    assert.equal(safeEnvironment({ LOAD_TEST_TARGET_ENV: 'staging' })
      .FIREBASE_SERVICE_ACCOUNT_JSON, undefined);
  } finally {
    if (previous == null) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = previous;
  }
});

test('remote coordinator and Render identity accept only explicit non-production staging values', () => {
  assert.equal(validateHost('loadtest@fra.example.com'), 'loadtest@fra.example.com');
  assert.equal(validateRemotePath('/opt/uniride'), '/opt/uniride');
  assert.throws(() => validateHost('root@production.example.com'), /explicit user@host/);
  assert.throws(() => validateRemotePath('/opt/../production'), /safe POSIX/);
  assert.equal(validateRenderIdentity({
    serviceId: 'srv-staging123',
    ownerId: 'tea-staging',
    apiBaseUrl: 'https://uniride-api-staging.onrender.com',
    service: {
      id: 'srv-staging123', ownerId: 'tea-staging', name: 'uniride-api-staging',
      type: 'web_service',
      serviceDetails: { url: 'https://uniride-api-staging.onrender.com' },
    },
  }), 'https://uniride-api-staging.onrender.com');
  assert.throws(() => validateRenderIdentity({
    serviceId: 'srv-prod123', ownerId: 'tea-prod',
    apiBaseUrl: 'https://uniride-api.onrender.com',
    service: { id: 'srv-prod123', ownerId: 'tea-prod', name: 'uniride-api-production', type: 'web_service' },
  }), /confirmed staging/);
});

test('campaign classifier requires three repetitions and identifies warm, split, and scale improvements', () => {
  const rows = [];
  const add = ({ apiInstances, topology, mode, passed }) => {
    for (let repetition = 1; repetition <= 3; repetition += 1) {
      rows.push({
        complete: true,
        harnessValid: true,
        audit: { passed: true, financialSafetyPassed: true },
        passed,
        counts: { expected: 300, admitted: passed ? 300 : 250 },
        latencyMs: { max: 1000 },
        cell: { apiInstances, topology, mode, totalUsers: 300, repetition,
          cellId: `i${apiInstances}-${topology}-${mode}-u300-r${repetition}` },
      });
    }
  };
  add({ apiInstances: 1, topology: 'laptop-single', mode: 'cold', passed: false });
  add({ apiInstances: 1, topology: 'laptop-single', mode: 'warm', passed: true });
  add({ apiInstances: 1, topology: 'laptop-cloud-split', mode: 'cold', passed: true });
  add({ apiInstances: 2, topology: 'laptop-single', mode: 'cold', passed: true });
  const report = classify(rows, 3);
  assert.ok(report.classifications.some((item) => item.includes('preparation/reuse')));
  assert.ok(report.classifications.some((item) => item.includes('network/NAT')));
  assert.ok(report.classifications.some((item) => item.includes('Two staging API instances')));
  assert.equal(groupState(rows.slice(0, 2), 3).valid, false);
});

test('Render evidence helpers reject capacity drift and disruptive events', () => {
  assert.equal(metricEqualsThroughout([{ values: [{ value: 2 }, { value: 2 }] }], 2), true);
  assert.equal(metricEqualsThroughout([{ values: [{ value: 2 }, { value: 1 }] }], 2), false);
  assert.equal(metricEqualsThroughout([], 2), false);
  assert.deepEqual(disruptiveEvents([
    { type: 'deploy_live' }, { type: 'server_restart' }, { type: 'healthy' },
  ]).map((event) => event.type), ['deploy_live', 'server_restart']);
  assert.equal(isPaymentRequestLog({
    labels: [{ name: 'path', value: '/wallet/pay-driver' }],
  }), true);
  assert.equal(isPaymentRequestLog({
    labels: [{ name: 'path', value: '/health' }],
  }), false);
});

test('conditional stage 3 and replacement executions require prior evidence', async () => {
  const value = await profile();
  const context = {
    campaignId: 'abmorning01', releaseSha: 'a'.repeat(40),
  };
  const profileResult = { profile: value, sha256: 'profile-hash' };
  const stageThree = buildCells(value).find((cell) => cell.apiInstances === 3);
  await assert.rejects(validateExceptionalExecution({
    cell: stageThree, execution: 1, values: {}, context, profileResult,
  }), /stage-2-failure-evidence/);
  const stageOne = buildCells(value).find((cell) => cell.apiInstances === 1);
  await assert.rejects(validateExceptionalExecution({
    cell: stageOne, execution: 2, values: {}, context, profileResult,
  }), /prior-audit and --prior-analysis/);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'payment-ab-stage3-test-'));
  try {
    const evidencePath = path.join(directory, 'stage-2-failure.json');
    const evidence = {
      manifestType: 'payment-admission-ab-cell-analysis',
      campaignId: context.campaignId,
      releaseSha: context.releaseSha,
      profileSha256: profileResult.sha256,
      cell: { apiInstances: 2 },
      complete: true,
      harnessValid: true,
      passed: false,
      counts: { expected: 300, admitted: 299, succeeded: 299 },
      latencyMs: { max: 1000 },
      audit: { passed: false, financialSafetyPassed: true },
    };
    await writeFile(evidencePath, JSON.stringify(evidence), 'utf8');
    await validateExceptionalExecution({
      cell: stageThree,
      execution: 1,
      values: { 'stage-2-failure-evidence': evidencePath },
      context,
      profileResult,
    });
    evidence.audit.financialSafetyPassed = false;
    await writeFile(evidencePath, JSON.stringify(evidence), 'utf8');
    await assert.rejects(validateExceptionalExecution({
      cell: stageThree,
      execution: 1,
      values: { 'stage-2-failure-evidence': evidencePath },
      context,
      profileResult,
    }), /financially safe stage 3/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('cell analyzer reconciles a complete immutable generator, audit, and observer chain', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'payment-ab-analysis-test-'));
  try {
    const profileText = await readFile(profilePath, 'utf8');
    const profileSha256 = createHash('sha256').update(profileText).digest('hex');
    const value = validateProfile(JSON.parse(profileText));
    const cell = buildCells(value)[0];
    const campaignId = 'syntheticab';
    const releaseSha = 'a'.repeat(40);
    const payments = Array.from({ length: cell.totalUsers }, (_, index) => ({
      globalSequence: index,
      clientRequestId: `lt_${campaignId}_distributed_6_${String(index).padStart(6, '0')}`,
      generatorIndex: 0,
      studentId: `student_${index}`,
      driverId: `driver_${Math.floor(index / 6)}`,
    }));
    const expected = {
      schemaVersion: 1,
      manifestType: 'payment-admission-ab-expected-cell',
      campaignId,
      releaseSha,
      profileSha256,
      execution: 1,
      cell,
      gates: {
        requestTimeoutMs: value.requestTimeoutSeconds * 1000,
        burstStartSkewP95Ms: value.burstStartSkewP95Ms,
        burstStartSkewMaxMs: value.burstStartSkewMaxMs,
        warmConnectionReuseMinimumRate: value.warmConnectionReuseMinimumRate,
      },
      payments,
    };
    const expectedText = `${JSON.stringify(expected, null, 2)}\n`;
    const expectedPath = path.join(directory, 'expected.json');
    await writeFile(expectedPath, expectedText, 'utf8');
    const expectedHash = createHash('sha256').update(expectedText).digest('hex');
    const point = (metric, valuePoint, tags) => JSON.stringify({
      type: 'Point', metric, data: { value: valuePoint, tags },
    });
    const rawText = payments.flatMap((payment) => {
      const tags = {
        name: '/wallet/pay-driver#ab',
        request_sequence: String(payment.globalSequence),
        client_request_id: payment.clientRequestId,
        status: '200',
        proto: 'HTTP/2.0',
        tls_version: 'tls1.3',
      };
      return [
        point('http_req_duration', 100, tags),
        point('http_req_connecting', 2, tags),
        point('http_req_tls_handshaking', 3, tags),
        point('ab_payment_client_elapsed_ms', 100, tags),
        point('ab_burst_start_skew_ms', 10, tags),
        point('ab_burst_start_delta_ms', 10, tags),
        point('ab_payment_observation', 1, {
          ...tags, outcome: 'success', response_status: '200',
          response_error: '', response_error_code: '', rndr_id: 'rndr-synthetic',
          connection_reused: 'false',
        }),
      ];
    }).join('\n') + '\n';
    const rawPath = path.join(directory, 'raw.jsonl');
    await writeFile(rawPath, rawText, 'utf8');
    const burstEpochMs = 1_800_000_000_000;
    const shardSha256 = '2'.repeat(64);
    const summary = {
      schemaVersion: 1,
      manifestType: 'payment-admission-ab-k6-summary',
      campaignId,
      releaseSha,
      profileSha256,
      shardSha256,
      generatorId: 'synthetic-generator',
      generatorIndex: 0,
      generatorCount: 1,
      cell,
      execution: 1,
      burstEpochMs,
      clockOffsetMs: 1,
      metrics: {},
    };
    const summaryText = `${JSON.stringify(summary)}\n`;
    const consoleText = 'synthetic generator\n';
    await writeFile(path.join(directory, 'summary.json'), summaryText, 'utf8');
    await writeFile(path.join(directory, 'console.txt'), consoleText, 'utf8');
    const hash = (text) => createHash('sha256').update(text).digest('hex');
    const manifest = {
      schemaVersion: 1,
      manifestType: 'payment-admission-ab-generator-run',
      campaignId,
      releaseSha,
      profileSha256,
      cell,
      execution: 1,
      generatorId: 'synthetic-generator',
      generatorIndex: 0,
      clockOffsetMs: 1,
      burstEpochMs,
      planSha256: '1'.repeat(64),
      shardSha256,
      exitCode: 0,
      files: {
        raw: { file: 'raw.jsonl', sha256: hash(rawText) },
        summary: { file: 'summary.json', sha256: hash(summaryText) },
        console: { file: 'console.txt', sha256: hash(consoleText) },
      },
    };
    const manifestPath = path.join(directory, 'manifest.json');
    await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
    const auditPath = path.join(directory, 'audit.json');
    await writeFile(auditPath, JSON.stringify({
      manifestType: 'payment-admission-ab-cell-audit',
      campaignId,
      cellId: cell.cellId,
      execution: 1,
      releaseSha,
      profileSha256,
      expectedManifestSha256: expectedHash,
      financialSafetyPassed: true,
      passed: true,
      expectedPayments: cell.totalUsers,
      actualOperations: cell.totalUsers,
      actualReceipts: cell.totalUsers,
    }), 'utf8');
    const observerPath = path.join(directory, 'observer.ndjson');
    await writeFile(observerPath, `${JSON.stringify({
      event: 'observer_completed', campaignId, cellId: cell.cellId, execution: 1,
      releaseSha, profileSha256, expectedManifestSha256: expectedHash,
      passed: true, driverResults: Array.from({ length: 50 }, () => ({ passed: true })),
    })}\n`, 'utf8');
    const outputPath = path.join(directory, 'analysis.json');
    const result = spawnSync(process.execPath, [
      path.resolve(__dirname, '../../load-tests/analyze-payment-admission-ab-cell.cjs'),
      '--profile', profilePath,
      '--expected', expectedPath,
      '--run', manifestPath,
      '--audit', auditPath,
      '--observer', observerPath,
      '--output', outputPath,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(await readFile(outputPath, 'utf8'));
    assert.equal(report.passed, true);
    assert.equal(report.harnessValid, true);
    assert.equal(report.counts.succeeded, 300);
    assert.equal(report.latencyMs.p95, 100);
  } finally {
    const resolved = path.resolve(directory);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
    await rm(resolved, { recursive: true, force: true });
  }
});

test('campaign consolidator requires and certifies the complete stage-1/stage-2 matrix', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'payment-ab-campaign-test-'));
  try {
    const profileText = await readFile(profilePath, 'utf8');
    const profileSha256 = createHash('sha256').update(profileText).digest('hex');
    const value = validateProfile(JSON.parse(profileText));
    const campaignId = 'syntheticcampaign';
    const releaseSha = 'b'.repeat(40);
    const cells = buildCells(value).filter((cell) => cell.apiInstances <= 2);
    for (const cell of cells) {
      const cellDirectory = path.join(directory, cell.cellId);
      await mkdir(cellDirectory, { recursive: true });
      const passed = cell.apiInstances === 2;
      const expectedManifestSha256 = createHash('sha256')
        .update(`expected:${cell.cellId}`).digest('hex');
      await writeFile(path.join(cellDirectory, 'analysis.json'), JSON.stringify({
        schemaVersion: 1,
        manifestType: 'payment-admission-ab-cell-analysis',
        campaignId,
        releaseSha,
        profileSha256,
        expectedManifestSha256,
        execution: 1,
        cell,
        complete: true,
        harnessValid: true,
        passed,
        counts: {
          expected: cell.totalUsers,
          attempted: cell.totalUsers,
          admitted: passed ? cell.totalUsers : cell.totalUsers - 1,
          succeeded: passed ? cell.totalUsers : cell.totalUsers - 1,
        },
        latencyMs: { p95: 500, p99: 700, max: 900 },
        audit: { passed, financialSafetyPassed: true },
      }), 'utf8');
      await writeFile(path.join(cellDirectory, 'render.json'), JSON.stringify({
        schemaVersion: 1,
        manifestType: 'payment-admission-ab-render-evidence',
        campaignId,
        cellId: cell.cellId,
        execution: 1,
        releaseSha,
        profileSha256,
        expectedManifestSha256,
        expectedInstances: cell.apiInstances,
        passed: true,
      }), 'utf8');
    }
    const outputPath = path.join(directory, 'campaign.json');
    const result = spawnSync(process.execPath, [
      path.resolve(__dirname, '../../load-tests/consolidate-payment-admission-ab-campaign.cjs'),
      '--profile', profilePath,
      '--evidence-root', directory,
      '--output', outputPath,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(await readFile(outputPath, 'utf8'));
    assert.equal(report.passed, true);
    assert.equal(report.certifiedApiInstances, 2);
    assert.equal(report.cellCount, 48);
    assert.equal(report.renderEvidenceCount, 48);
    assert.ok(report.classifications.some((item) => item.includes('capacity improvement')));
  } finally {
    const resolved = path.resolve(directory);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
    await rm(resolved, { recursive: true, force: true });
  }
});
