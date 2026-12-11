const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');
const { parseArgs } = require('node:util');
const { buildCells, readProfile } = require('../server/loadTest/paymentAdmissionAb');

function percentile(sorted, value) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(value * sorted.length) - 1))];
}

function statistics(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) {
    return { count: 0, min: null, average: null, median: null, p90: null, p95: null, p99: null, max: null };
  }
  return {
    count: sorted.length,
    min: sorted[0],
    average: sorted.reduce((total, value) => total + value, 0) / sorted.length,
    median: percentile(sorted, 0.5),
    p90: percentile(sorted, 0.9),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: sorted[sorted.length - 1],
  };
}

function wilson(successes, attempts, z = 1.96) {
  if (attempts === 0) return { low: null, high: null };
  const rate = successes / attempts;
  const denominator = 1 + z * z / attempts;
  const center = (rate + z * z / (2 * attempts)) / denominator;
  const margin = z * Math.sqrt(rate * (1 - rate) / attempts + z * z / (4 * attempts * attempts)) /
    denominator;
  return { low: Math.max(0, center - margin), high: Math.min(1, center + margin) };
}

function seededRandom(seedText) {
  let state = Number.parseInt(createHash('sha256').update(seedText).digest('hex').slice(0, 8), 16);
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function bootstrapPercentileCi(values, percentileValue, seedText, samples = 500) {
  if (values.length === 0) return { low: null, high: null, samples: 0 };
  const random = seededRandom(seedText);
  const estimates = [];
  for (let sample = 0; sample < samples; sample += 1) {
    const resampled = Array.from({ length: values.length }, () =>
      values[Math.floor(random() * values.length)]).sort((a, b) => a - b);
    estimates.push(percentile(resampled, percentileValue));
  }
  estimates.sort((a, b) => a - b);
  return {
    low: percentile(estimates, 0.025),
    high: percentile(estimates, 0.975),
    samples,
  };
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

async function readRaw(filePath, generatorIndex) {
  const requests = new Map();
  const stream = createReadStream(filePath, { encoding: 'utf8' });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { throw new Error(`Invalid JSONL in ${filePath}.`); }
    if (row?.type !== 'Point') continue;
    const tags = row.data?.tags ?? {};
    const sequence = Number(tags.request_sequence);
    if (!Number.isSafeInteger(sequence)) continue;
    const key = String(sequence);
    let request = requests.get(key);
    if (!request) {
      request = {
        globalSequence: sequence,
        generatorIndex,
        clientRequestId: tags.client_request_id ?? null,
        status: 0,
        error: null,
        errorCode: null,
        metrics: {},
        observation: null,
      };
      requests.set(key, request);
    }
    if (tags.name === '/wallet/pay-driver#ab' && row.metric.startsWith('http_req_')) {
      request.metrics[row.metric] = Number(row.data.value);
      request.status = Number(tags.status ?? request.status ?? 0);
      request.error = tags.error ?? request.error;
      request.errorCode = tags.error_code ?? request.errorCode;
      request.protocol = tags.proto ?? request.protocol;
      request.tlsVersion = tags.tls_version ?? request.tlsVersion;
    } else if (row.metric === 'ab_burst_start_skew_ms') {
      request.startSkewMs = Number(row.data.value);
    } else if (row.metric === 'ab_burst_start_delta_ms') {
      request.startDeltaMs = Number(row.data.value);
    } else if (row.metric === 'ab_payment_client_elapsed_ms') {
      request.clientElapsedMs = Number(row.data.value);
    } else if (row.metric === 'ab_payment_observation') {
      request.observation = {
        outcome: tags.outcome,
        responseStatus: Number(tags.response_status ?? 0),
        error: tags.response_error || null,
        errorCode: tags.response_error_code || null,
        renderRequestId: tags.rndr_id || null,
        connectionReused: tags.connection_reused === 'true',
      };
    }
  }
  return [...requests.values()];
}

function csvEscape(value) {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

async function main() {
  const { values } = parseArgs({ options: {
    profile: {
      type: 'string',
      default: path.resolve(__dirname, 'payment-admission-ab-profile.json'),
    },
    expected: { type: 'string' },
    run: { type: 'string', multiple: true },
    audit: { type: 'string' },
    observer: { type: 'string' },
    output: { type: 'string' },
    csv: { type: 'string' },
    markdown: { type: 'string' },
  } });
  if (!values.expected || !values.run?.length || !values.output) {
    throw new Error('--expected, at least one --run manifest, and --output are required.');
  }
  const profileResult = await readProfile(path.resolve(values.profile));
  const expectedText = await readFile(values.expected, 'utf8');
  const expectedManifestSha256 = createHash('sha256').update(expectedText).digest('hex');
  const expected = JSON.parse(expectedText.replace(/^\uFEFF/, ''));
  if (expected?.manifestType !== 'payment-admission-ab-expected-cell' ||
      !Array.isArray(expected.payments) || expected.payments.length === 0 ||
      !Number.isFinite(expected.gates?.requestTimeoutMs) ||
      !Number.isFinite(expected.gates?.burstStartSkewP95Ms) ||
      !Number.isFinite(expected.gates?.burstStartSkewMaxMs) ||
      !Number.isFinite(expected.gates?.warmConnectionReuseMinimumRate)) {
    throw new Error('Expected manifest is invalid.');
  }
  const canonicalCell = buildCells(profileResult.profile)
    .find((cell) => cell.cellId === expected.cell?.cellId);
  if (expected.profileSha256 !== profileResult.sha256 || !canonicalCell ||
      JSON.stringify(expected.cell) !== JSON.stringify(canonicalCell) ||
      expected.payments.length !== canonicalCell.totalUsers ||
      !Number.isSafeInteger(expected.execution ?? 1) ||
      (expected.execution ?? 1) < 1 ||
      (expected.execution ?? 1) > 1 + profileResult.profile.replacementExecutionsPerCell ||
      expected.gates.requestTimeoutMs !== profileResult.profile.requestTimeoutSeconds * 1000 ||
      expected.gates.burstStartSkewP95Ms !== profileResult.profile.burstStartSkewP95Ms ||
      expected.gates.burstStartSkewMaxMs !== profileResult.profile.burstStartSkewMaxMs ||
      expected.gates.warmConnectionReuseMinimumRate !==
        profileResult.profile.warmConnectionReuseMinimumRate) {
    throw new Error('Expected manifest does not match the frozen A/B profile.');
  }
  const findings = [];
  const harnessFindings = [];
  const requests = [];
  const generatorIndexes = new Set();
  const generatorIds = new Set();
  const burstEpochs = new Set();
  const planHashes = new Set();
  const shardHashes = new Set();
  let nonzeroGeneratorExits = 0;
  for (const runValue of values.run) {
    const manifestPath = path.resolve(runValue);
    const manifest = JSON.parse((await readFile(manifestPath, 'utf8')).replace(/^\uFEFF/, ''));
    if (manifest?.manifestType !== 'payment-admission-ab-generator-run' ||
        manifest.campaignId !== expected.campaignId ||
        manifest.releaseSha !== expected.releaseSha ||
        manifest.profileSha256 !== expected.profileSha256 ||
        manifest.cell?.cellId !== expected.cell?.cellId ||
        manifest.execution !== (expected.execution ?? 1) ||
        generatorIndexes.has(manifest.generatorIndex)) {
      throw new Error(`Generator manifest is invalid or duplicated: ${manifestPath}`);
    }
    generatorIndexes.add(manifest.generatorIndex);
    if (!manifest.generatorId || generatorIds.has(manifest.generatorId)) {
      throw new Error(`Generator ID is missing or duplicated: ${manifestPath}`);
    }
    generatorIds.add(manifest.generatorId);
    if (!Number.isSafeInteger(manifest.burstEpochMs) ||
        !Number.isFinite(manifest.clockOffsetMs) ||
        Math.abs(manifest.clockOffsetMs) > profileResult.profile.clockOffsetMaxMs ||
        !/^[a-f0-9]{64}$/.test(manifest.planSha256 ?? '') ||
        !/^[a-f0-9]{64}$/.test(manifest.shardSha256 ?? '')) {
      throw new Error(`Generator timing or evidence identity is invalid: ${manifestPath}`);
    }
    burstEpochs.add(manifest.burstEpochMs);
    planHashes.add(manifest.planSha256);
    shardHashes.add(manifest.shardSha256);
    for (const evidence of Object.values(manifest.files ?? {})) {
      if (!evidence) continue;
      const evidencePath = path.join(path.dirname(manifestPath), evidence.file);
      if (await sha256File(evidencePath) !== evidence.sha256) {
        throw new Error(`Evidence hash mismatch: ${evidencePath}`);
      }
    }
    if (manifest.exitCode !== 0) {
      nonzeroGeneratorExits += 1;
      findings.push(`${manifest.generatorId}: k6 exited ${manifest.exitCode}.`);
    }
    if (!manifest.files?.raw) throw new Error(`Raw evidence missing for ${manifest.generatorId}.`);
    if (!manifest.files?.summary) throw new Error(`Summary evidence missing for ${manifest.generatorId}.`);
    const summary = JSON.parse((await readFile(
      path.join(path.dirname(manifestPath), manifest.files.summary.file), 'utf8'
    )).replace(/^\uFEFF/, ''));
    if (summary?.manifestType !== 'payment-admission-ab-k6-summary' ||
        summary.campaignId !== expected.campaignId ||
        summary.releaseSha !== expected.releaseSha ||
        summary.profileSha256 !== expected.profileSha256 ||
        summary.shardSha256 !== manifest.shardSha256 ||
        summary.generatorId !== manifest.generatorId ||
        summary.generatorIndex !== manifest.generatorIndex ||
        summary.burstEpochMs !== manifest.burstEpochMs ||
        summary.clockOffsetMs !== manifest.clockOffsetMs ||
        summary.execution !== (expected.execution ?? 1) ||
        summary.cell?.cellId !== expected.cell.cellId) {
      throw new Error(`k6 summary identity mismatch for ${manifest.generatorId}.`);
    }
    requests.push(...await readRaw(
      path.join(path.dirname(manifestPath), manifest.files.raw.file),
      manifest.generatorIndex
    ));
  }
  const wantedGenerators = expected.cell.topology === 'laptop-single' ? 1 : 2;
  if (generatorIndexes.size !== wantedGenerators) {
    const finding = `Expected ${wantedGenerators} generator(s), found ${generatorIndexes.size}.`;
    findings.push(finding);
    harnessFindings.push(finding);
  }
  if (burstEpochs.size !== 1) {
    const finding = 'Generators did not use one common burst epoch.';
    findings.push(finding);
    harnessFindings.push(finding);
  }
  if (planHashes.size !== 1) {
    const finding = 'Generators did not use one immutable cell plan.';
    findings.push(finding);
    harnessFindings.push(finding);
  }
  if (shardHashes.size !== wantedGenerators) {
    const finding = 'Generator shard identities were missing or duplicated.';
    findings.push(finding);
    harnessFindings.push(finding);
  }
  const expectedBySequence = new Map(expected.payments.map((payment) =>
    [payment.globalSequence, payment]));
  const actualBySequence = new Map();
  for (const request of requests) {
    if (!expectedBySequence.has(request.globalSequence)) {
      const finding = `Unexpected request sequence ${request.globalSequence}.`;
      findings.push(finding);
      harnessFindings.push(finding);
      continue;
    }
    if (actualBySequence.has(request.globalSequence)) {
      const finding = `Duplicate request sequence ${request.globalSequence}.`;
      findings.push(finding);
      harnessFindings.push(finding);
      continue;
    }
    const wanted = expectedBySequence.get(request.globalSequence);
    if (wanted.generatorIndex !== request.generatorIndex) {
      const finding = `Request ${request.globalSequence} ran on the wrong generator.`;
      findings.push(finding);
      harnessFindings.push(finding);
    }
    actualBySequence.set(request.globalSequence, request);
  }
  for (const sequence of expectedBySequence.keys()) {
    if (!actualBySequence.has(sequence)) {
      const finding = `Missing request sequence ${sequence}.`;
      findings.push(finding);
      harnessFindings.push(finding);
    }
  }
  const rows = [...expectedBySequence.values()].map((payment) => {
    const request = actualBySequence.get(payment.globalSequence);
    return {
      cellId: expected.cell.cellId,
      globalSequence: payment.globalSequence,
      clientRequestId: payment.clientRequestId,
      generatorIndex: payment.generatorIndex,
      studentId: payment.studentId,
      driverId: payment.driverId,
      status: request?.observation?.responseStatus ?? request?.status ?? null,
      outcome: request?.observation?.outcome ?? 'missing',
      error: request?.observation?.error ?? request?.error ?? null,
      errorCode: request?.observation?.errorCode ?? request?.errorCode ?? null,
      renderRequestId: request?.observation?.renderRequestId ?? null,
      connectionReused: request?.observation?.connectionReused ?? false,
      startSkewMs: request?.startSkewMs ?? null,
      startDeltaMs: request?.startDeltaMs ?? null,
      blockedMs: request?.metrics.http_req_blocked ?? null,
      connectingMs: request?.metrics.http_req_connecting ?? null,
      tlsHandshakingMs: request?.metrics.http_req_tls_handshaking ?? null,
      waitingMs: request?.metrics.http_req_waiting ?? null,
      durationMs: request?.metrics.http_req_duration ?? null,
      clientElapsedMs: request?.clientElapsedMs ?? null,
    };
  });
  const attempted = rows.filter((row) => row.outcome !== 'missing').length;
  const admitted = rows.filter((row) => Number(row.status) > 0).length;
  const succeeded = rows.filter((row) => row.outcome === 'success').length;
  const latencyValues = rows.filter((row) => row.outcome === 'success')
    .map((row) => row.clientElapsedMs);
  const httpDurationValues = rows.filter((row) => row.outcome === 'success')
    .map((row) => row.durationMs);
  const skewValues = rows.map((row) => row.startSkewMs).filter(Number.isFinite);
  const deltaValues = rows.map((row) => row.startDeltaMs).filter(Number.isFinite);
  const warmReuseCount = rows.filter((row) => row.connectionReused).length;
  const latency = statistics(latencyValues);
  const httpDuration = statistics(httpDurationValues);
  const skew = statistics(skewValues);
  const delta = statistics(deltaValues);
  if (attempted !== expected.payments.length) findings.push('Not every expected payment was attempted.');
  if (admitted !== expected.payments.length) findings.push('Not every payment connection was admitted.');
  if (succeeded !== expected.payments.length) findings.push('Not every payment returned a correct receipt.');
  if (latency.count !== succeeded) {
    const finding = 'Client-observed receipt latency is missing for one or more successful payments.';
    findings.push(finding);
    harnessFindings.push(finding);
  }
  if (latency.max != null && latency.max > expected.gates.requestTimeoutMs) {
    findings.push('At least one receipt exceeded the client deadline.');
  }
  const inconsistentTiming = rows.some((row) => !Number.isFinite(row.startSkewMs) ||
    !Number.isFinite(row.startDeltaMs) ||
    Math.abs(Math.abs(row.startDeltaMs) - row.startSkewMs) > 0.001);
  if (skew.count !== expected.payments.length || delta.count !== expected.payments.length ||
      inconsistentTiming ||
      skew.p95 > expected.gates.burstStartSkewP95Ms ||
      skew.max > expected.gates.burstStartSkewMaxMs) {
    const finding = 'Combined burst start-skew gate failed.';
    findings.push(finding);
    harnessFindings.push(finding);
  }
  const warmReuseRate = expected.cell.mode === 'warm'
    ? warmReuseCount / expected.payments.length
    : null;
  if (warmReuseRate != null &&
      warmReuseRate < expected.gates.warmConnectionReuseMinimumRate) {
    const finding = 'Warm connection reuse rate was below the profile gate.';
    findings.push(finding);
    harnessFindings.push(finding);
  }
  if (nonzeroGeneratorExits > 0 && attempted === expected.payments.length &&
      admitted === expected.payments.length && succeeded === expected.payments.length &&
      harnessFindings.length === 0) {
    const finding = 'k6 exited nonzero despite a complete successful request set.';
    harnessFindings.push(finding);
  }
  let audit = null;
  if (values.audit) {
    audit = JSON.parse((await readFile(values.audit, 'utf8')).replace(/^\uFEFF/, ''));
    const auditIdentityValid =
        audit?.manifestType === 'payment-admission-ab-cell-audit' &&
        audit.cellId === expected.cell.cellId && audit.campaignId === expected.campaignId &&
        audit.releaseSha === expected.releaseSha &&
        audit.profileSha256 === expected.profileSha256 &&
        audit.execution === (expected.execution ?? 1) &&
        audit.expectedManifestSha256 === expectedManifestSha256;
    if (!auditIdentityValid) {
      const finding = 'Authoritative financial audit identity does not match this execution.';
      findings.push(finding);
      harnessFindings.push(finding);
    } else {
      if (audit.financialSafetyPassed !== true) {
        findings.push('Authoritative financial safety audit did not pass.');
      }
      if (audit.passed !== true) {
        findings.push('Authoritative payment-completeness audit did not pass.');
      }
    }
  }
  let observer = null;
  if (values.observer) {
    const lines = (await readFile(values.observer, 'utf8')).trim().split(/\r?\n/).filter(Boolean);
    const events = lines.map((line) => JSON.parse(line));
    const completed = events.reverse().find((event) => event.event === 'observer_completed');
    observer = completed ?? null;
    if (observer?.passed !== true &&
        ['driver_wallet', 'driver_activity'].includes(observer?.listenerFailure?.kind)) {
      harnessFindings.push('A driver observer listener failed during the cell.');
    }
    const observerIdentityValid = observer?.campaignId === expected.campaignId &&
        observer?.cellId === expected.cell.cellId &&
        observer?.releaseSha === expected.releaseSha &&
        observer?.profileSha256 === expected.profileSha256 &&
        observer?.execution === (expected.execution ?? 1) &&
        observer?.expectedManifestSha256 === expectedManifestSha256;
    if (!observerIdentityValid) {
      const finding = 'All-driver observer identity does not match this execution.';
      findings.push(finding);
      harnessFindings.push(finding);
    } else if (observer?.passed !== true) {
      findings.push('All-driver observer did not pass.');
    }
  }
  const complete = audit != null && observer != null;
  if (!complete) findings.push('Audit and observer evidence are required for a complete cell result.');
  const harnessValid = harnessFindings.length === 0;
  const report = {
    schemaVersion: 1,
    manifestType: 'payment-admission-ab-cell-analysis',
    campaignId: expected.campaignId,
    releaseSha: expected.releaseSha,
    profileSha256: expected.profileSha256,
    expectedManifestSha256,
    cell: expected.cell,
    execution: expected.execution ?? 1,
    generatedAt: new Date().toISOString(),
    complete,
    harnessValid,
    passed: complete && harnessValid && findings.length === 0,
    counts: {
      expected: expected.payments.length,
      attempted,
      admitted,
      succeeded,
      transportFailures: expected.payments.length - admitted,
      clientFailures: expected.payments.length - succeeded,
    },
    rates: {
      admission: attempted === 0 ? null : admitted / attempted,
      success: attempted === 0 ? null : succeeded / attempted,
      warmConnectionReuse: warmReuseRate,
      admissionWilson95: wilson(admitted, attempted),
      successWilson95: wilson(succeeded, attempted),
    },
    latencyMs: {
      ...latency,
      p95Bootstrap95: bootstrapPercentileCi(latencyValues, 0.95, `${expected.cell.cellId}:p95`),
      p99Bootstrap95: bootstrapPercentileCi(latencyValues, 0.99, `${expected.cell.cellId}:p99`),
    },
    httpRequestDurationMs: httpDuration,
    startSkewMs: skew,
    startDeltaMs: delta,
    audit: audit == null ? null : {
      passed: audit.passed,
      financialSafetyPassed: audit.financialSafetyPassed,
      expectedPayments: audit.expectedPayments,
      actualOperations: audit.actualOperations,
      actualReceipts: audit.actualReceipts,
    },
    observer: observer == null ? null : {
      passed: observer.passed,
      driverCount: observer.driverResults?.length ?? 0,
    },
    findings,
    harnessFindings,
  };
  for (const output of [values.output, values.csv, values.markdown].filter(Boolean)) {
    await mkdir(path.dirname(path.resolve(output)), { recursive: true });
  }
  await writeFile(values.output, `${JSON.stringify(report, null, 2)}\n`, {
    encoding: 'utf8', flag: 'wx',
  });
  if (values.csv) {
    const headings = Object.keys(rows[0] ?? {});
    const csv = [headings.join(','), ...rows.map((row) =>
      headings.map((heading) => csvEscape(row[heading])).join(','))].join('\n') + '\n';
    await writeFile(values.csv, csv, { encoding: 'utf8', flag: 'wx' });
  }
  if (values.markdown) {
    const markdown = [
      `# Payment admission A/B cell: ${expected.cell.cellId}`,
      '',
      `Result: **${report.passed ? 'PASS' : 'FAIL'}**`,
      '',
      `- Expected/attempted/admitted/succeeded: ${report.counts.expected}/${attempted}/${admitted}/${succeeded}`,
      `- Latency p95/p99/max: ${latency.p95}/${latency.p99}/${latency.max} ms`,
      `- Start skew p95/max: ${skew.p95}/${skew.max} ms`,
      `- Warm reuse: ${warmReuseRate == null ? 'n/a' : warmReuseRate}`,
      '',
      ...findings.map((finding) => `- ${finding}`),
      '',
    ].join('\n');
    await writeFile(values.markdown, markdown, { encoding: 'utf8', flag: 'wx' });
  }
  process.stdout.write(`${expected.cell.cellId}: ${report.passed ? 'PASS' : 'FAIL'}; ` +
    `${succeeded}/${expected.payments.length} immediate success; p95=${latency.p95} ms; p99=${latency.p99} ms.\n`);
  if (!report.passed) process.exitCode = 2;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  bootstrapPercentileCi,
  readRaw,
  statistics,
  wilson,
};
