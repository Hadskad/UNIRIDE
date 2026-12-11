const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  analyzeManifest,
  resolveEvidencePath,
  statistics,
} = require('../../load-tests/analyze-connection-admission.cjs');
const {
  STAGING_CONFIRMATION,
  STAGING_URL,
  assertStagingConfirmation,
  smokeProfile,
  validateGeneratorId,
  validateProfile,
  validateRunId,
} = require('../../load-tests/run-connection-admission-matrix.cjs');

const profilePath = path.resolve(__dirname, '../../load-tests/connection-admission-profile.json');

async function loadProfile() {
  return JSON.parse((await readFile(profilePath, 'utf8')).replace(/^\uFEFF/, ''));
}

test('connection admission profile and smoke profile are internally valid', async () => {
  const profile = validateProfile(await loadProfile());
  const smoke = validateProfile(smokeProfile(profile));
  assert.deepEqual(smoke.concurrencyLevels, [2, 5]);
  assert.deepEqual(smoke.modes, ['cold', 'warm']);
  assert.equal(smoke.repetitions, 1);
});

test('staging confirmation accepts only the frozen staging host and phrase', async () => {
  const profile = await loadProfile();
  assert.equal(assertStagingConfirmation({
    LOAD_TEST_TARGET_ENV: 'staging',
    API_BASE_URL: STAGING_URL,
    LOAD_TEST_CONFIRM_API_BASE_URL: STAGING_URL,
    CONNECTION_PROBE_CONFIRM: STAGING_CONFIRMATION,
  }, profile), STAGING_URL);
  assert.throws(() => assertStagingConfirmation({
    LOAD_TEST_TARGET_ENV: 'production',
    API_BASE_URL: 'https://uniride-api.onrender.com',
    LOAD_TEST_CONFIRM_API_BASE_URL: 'https://uniride-api.onrender.com',
    CONNECTION_PROBE_CONFIRM: STAGING_CONFIRMATION,
  }, profile), /exact staging/);
});

test('run IDs and evidence paths reject unsafe values', () => {
  assert.equal(validateRunId('connection-morning-01'), 'connection-morning-01');
  assert.equal(validateGeneratorId('campus-wifi-1'), 'campus-wifi-1');
  assert.throws(() => validateRunId('../escape'), /run-id/);
  assert.throws(() => validateGeneratorId('Campus WiFi'), /GENERATOR_ID/);
  const base = path.resolve(os.tmpdir(), 'connection-evidence-root');
  assert.equal(resolveEvidencePath(base, 'cell.json'), path.join(base, 'cell.json'));
  assert.throws(() => resolveEvidencePath(base, '../escape.json'), /escapes/);
});

test('statistics uses interpolated percentiles', () => {
  assert.deepEqual(statistics([1, 2, 3, 4]), {
    count: 4,
    min: 1,
    median: 2.5,
    p90: 3.7,
    p95: 3.8499999999999996,
    p99: 3.9699999999999998,
    max: 4,
    avg: 2.5,
  });
});

test('connection analyzer reconciles raw errors and attributes loopback transport failure', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'connection-admission-test-'));
  try {
    const profile = {
      ...(await loadProfile()),
      concurrencyLevels: [2],
      modes: ['cold'],
      repetitions: 1,
    };
    const profileText = `${JSON.stringify(profile, null, 2)}\n`;
    const profileSha256 = createHash('sha256').update(profileText).digest('hex');
    await writeFile(path.join(directory, 'effective-profile.json'), profileText, 'utf8');
    const summary = {
      schemaVersion: 1,
      runId: 'synthetic',
      targetKind: 'loopback',
      baseUrl: 'http://127.0.0.1:8787',
      endpointPath: '/health',
      profileSha256,
      mode: 'cold',
      concurrency: 2,
      repetition: 1,
      metrics: {
        connection_probe_attempt_count: { values: { count: 2 } },
        connection_probe_admitted_count: { values: { count: 1 } },
        connection_probe_healthy_count: { values: { count: 1 } },
        connection_probe_prewarm_transport_failure_count: { values: { count: 0 } },
        connection_probe_prewarm_http_unhealthy_count: { values: { count: 0 } },
      },
    };
    const summaryText = JSON.stringify(summary);
    await writeFile(path.join(directory, 'cell-summary.json'), summaryText, 'utf8');
    const point = (metric, value, tags, time) => JSON.stringify({
      type: 'Point', metric, data: { time, value, tags },
    });
    const successTags = {
      probe_stage: 'burst', probe_vu: '1', status: '200', proto: 'HTTP/1.1',
      tls_version: '', probe_run_id: 'synthetic', probe_mode: 'cold',
      probe_concurrency: '2', probe_repetition: '1',
    };
    const failureTags = {
      probe_stage: 'burst', probe_vu: '2', status: '0', error: 'dial tcp timeout',
      error_code: '1220', probe_run_id: 'synthetic', probe_mode: 'cold',
      probe_concurrency: '2', probe_repetition: '1',
    };
    const raw = [
      point('connection_probe_start_skew_ms', 10, {}, '2026-01-01T00:00:00.000Z'),
      point('connection_probe_start_skew_ms', 20, {}, '2026-01-01T00:00:00.001Z'),
      ...['duration', 'blocked', 'connecting', 'tls_handshaking', 'waiting'].map((name) =>
        point(`http_req_${name}`, 5, successTags, '2026-01-01T00:00:01.000Z')),
      ...['duration', 'blocked', 'connecting', 'tls_handshaking', 'waiting'].map((name) =>
        point(`http_req_${name}`, name === 'connecting' ? 25 : 0, failureTags,
          '2026-01-01T00:00:02.000Z')),
    ].join('\n') + '\n';
    await writeFile(path.join(directory, 'cell-raw.jsonl'), raw, 'utf8');
    const consoleText = 'synthetic console evidence\n';
    await writeFile(path.join(directory, 'cell-console.txt'), consoleText, 'utf8');
    const hash = (text) => createHash('sha256').update(text).digest('hex');
    const manifest = {
      schemaVersion: 1,
      runId: 'synthetic',
      targetKind: 'loopback',
      baseUrl: 'http://127.0.0.1:8787',
      profileSha256,
      effectiveProfileFile: 'effective-profile.json',
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:03.000Z',
      entries: [{
        mode: 'cold', concurrency: 2, repetition: 1, exitCode: 0,
        rawFile: 'cell-raw.jsonl', rawSha256: hash(raw),
        summaryFile: 'cell-summary.json', summarySha256: hash(summaryText),
        consoleFile: 'cell-console.txt', consoleSha256: hash(consoleText),
      }],
    };
    const manifestFile = path.join(directory, 'manifest.json');
    await writeFile(manifestFile, JSON.stringify(manifest), 'utf8');
    const { report } = await analyzeManifest(manifestFile);
    assert.equal(report.passed, false);
    assert.equal(report.cells[0].transportFailures, 1);
    assert.deepEqual(report.cells[0].errorCodes, { 1220: 1 });
    assert.equal(report.attribution.classification, 'load_generator_or_local_os');
    assert.equal(report.qualityGate.transportFailedCellCount, 1);
    await writeFile(path.join(directory, 'cell-raw.jsonl'), `${raw}\n`, 'utf8');
    await assert.rejects(() => analyzeManifest(manifestFile), /Evidence hash mismatch/);
  } finally {
    const resolved = path.resolve(directory);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
    await rm(resolved, { recursive: true, force: true });
  }
});
