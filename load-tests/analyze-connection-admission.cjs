const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');
const { parseArgs } = require('node:util');

function quantile(values, probability) {
  const sorted = values.filter(Number.isFinite).sort((left, right) => left - right);
  if (sorted.length === 0) return null;
  const index = (sorted.length - 1) * probability;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

function statistics(values) {
  const finite = values.filter(Number.isFinite);
  if (finite.length === 0) {
    return { count: 0, min: null, median: null, p90: null, p95: null, p99: null, max: null, avg: null };
  }
  return {
    count: finite.length,
    min: Math.min(...finite),
    median: quantile(finite, 0.5),
    p90: quantile(finite, 0.9),
    p95: quantile(finite, 0.95),
    p99: quantile(finite, 0.99),
    max: Math.max(...finite),
    avg: finite.reduce((total, value) => total + value, 0) / finite.length,
  };
}

function increment(object, key, amount = 1) {
  const normalized = key == null || String(key).trim() === '' ? '<missing>' : String(key);
  object[normalized] = (object[normalized] ?? 0) + amount;
}

function resolveEvidencePath(baseDirectory, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0 || path.isAbsolute(relativePath)) {
    throw new Error('Evidence paths must be non-empty relative paths.');
  }
  const base = path.resolve(baseDirectory);
  const resolved = path.resolve(base, relativePath);
  if (resolved !== base && !resolved.startsWith(`${base}${path.sep}`)) {
    throw new Error(`Evidence path escapes its run directory: ${relativePath}`);
  }
  return resolved;
}

async function readJson(filePath) {
  return JSON.parse((await readFile(filePath, 'utf8')).replace(/^\uFEFF/, ''));
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(hash.digest('hex')));
  });
}

async function verifyEvidenceHash(filePath, expectedHash) {
  if (!/^[a-f0-9]{64}$/.test(expectedHash ?? '')) {
    throw new Error(`Evidence hash is missing or invalid for ${filePath}.`);
  }
  const actualHash = await sha256File(filePath);
  if (actualHash !== expectedHash) throw new Error(`Evidence hash mismatch for ${filePath}.`);
}

async function readRawEvidence(filePath) {
  const requestMetrics = new Map();
  const startSkew = [];
  const input = createReadStream(filePath, { encoding: 'utf8' });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  let lineNumber = 0;
  for await (const line of lines) {
    lineNumber += 1;
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch (error) {
      throw new Error(`${filePath}:${lineNumber}: invalid JSON: ${error.message}`);
    }
    if (row?.type !== 'Point') continue;
    const tags = row.data?.tags ?? {};
    if (row.metric === 'connection_probe_start_skew_ms') {
      startSkew.push(Number(row.data?.value));
      continue;
    }
    if (tags.probe_stage !== 'burst') continue;
    const metric = row.metric;
    if (!metric?.startsWith('http_req_')) continue;
    const requestKey = [
      row.data?.time,
      tags.probe_run_id,
      tags.probe_mode,
      tags.probe_concurrency,
      tags.probe_repetition,
      tags.probe_vu ?? '',
    ].join('|');
    const bucket = requestMetrics.get(requestKey) ?? { tags, metrics: {} };
    bucket.metrics[metric] = Number(row.data?.value);
    if (metric === 'http_req_duration') bucket.tags = tags;
    requestMetrics.set(requestKey, bucket);
  }
  return { requests: [...requestMetrics.values()].filter((entry) =>
    Number.isFinite(entry.metrics.http_req_duration)), startSkew };
}

function countFromSummary(summary, metricName) {
  return Number(summary.metrics?.[metricName]?.values?.count ?? 0);
}

function analyzeCell({ entry, summary, raw, profile }) {
  const requests = raw.requests;
  const admittedRequests = requests.filter((request) => Number(request.tags.status ?? 0) > 0);
  const transportFailures = requests.filter((request) => Number(request.tags.status ?? 0) <= 0);
  const attempted = countFromSummary(summary, 'connection_probe_attempt_count');
  const admitted = countFromSummary(summary, 'connection_probe_admitted_count');
  const healthy = countFromSummary(summary, 'connection_probe_healthy_count');
  const prewarmTransportFailures = countFromSummary(
    summary,
    'connection_probe_prewarm_transport_failure_count'
  );
  const prewarmHttpUnhealthy = countFromSummary(
    summary,
    'connection_probe_prewarm_http_unhealthy_count'
  );
  const errors = {};
  const errorCodes = {};
  const statuses = {};
  const protocols = {};
  const tlsVersions = {};
  for (const request of requests) {
    increment(statuses, request.tags.status ?? '0');
    increment(protocols, request.tags.proto);
    increment(tlsVersions, request.tags.tls_version);
  }
  for (const request of transportFailures) {
    increment(errors, request.tags.error);
    increment(errorCodes, request.tags.error_code);
  }
  const metricStats = (items, metric) => statistics(items.map((item) => item.metrics[metric]));
  const expectedAttempts = entry.concurrency;
  const skew = statistics(raw.startSkew);
  const findings = [];
  if (attempted !== expectedAttempts) {
    findings.push(`Expected ${expectedAttempts} measured attempts, found ${attempted}.`);
  }
  if (requests.length !== expectedAttempts) {
    findings.push(`Expected ${expectedAttempts} burst HTTP samples, found ${requests.length}.`);
  }
  if (admitted !== admittedRequests.length) {
    findings.push(`Summary/raw admitted mismatch (${admitted} versus ${admittedRequests.length}).`);
  }
  if (transportFailures.length !== expectedAttempts - admitted) {
    findings.push('Summary/raw transport-failure count does not reconcile.');
  }
  if (healthy > admitted) findings.push('Healthy response count exceeds admitted request count.');
  if (skew.count !== expectedAttempts) {
    findings.push(`Expected ${expectedAttempts} start-skew samples, found ${skew.count}.`);
  }
  const skewPassed = skew.count === expectedAttempts &&
    skew.p95 < profile.burstStartSkewP95Ms && skew.max < profile.burstStartSkewMaxMs;
  return {
    mode: entry.mode,
    concurrency: entry.concurrency,
    repetition: entry.repetition,
    k6ExitCode: entry.exitCode,
    expectedAttempts,
    attempted,
    admitted,
    healthy,
    transportFailures: expectedAttempts - admitted,
    httpUnhealthy: admitted - healthy,
    prewarmTransportFailures,
    prewarmHttpUnhealthy,
    admissionRate: expectedAttempts === 0 ? null : admitted / expectedAttempts,
    healthyRate: expectedAttempts === 0 ? null : healthy / expectedAttempts,
    statuses,
    errors,
    errorCodes,
    protocols,
    tlsVersions,
    timingMs: {
      all: {
        blocked: metricStats(requests, 'http_req_blocked'),
        connecting: metricStats(requests, 'http_req_connecting'),
        tlsHandshaking: metricStats(requests, 'http_req_tls_handshaking'),
        duration: metricStats(requests, 'http_req_duration'),
        waiting: metricStats(requests, 'http_req_waiting'),
      },
      admitted: {
        blocked: metricStats(admittedRequests, 'http_req_blocked'),
        connecting: metricStats(admittedRequests, 'http_req_connecting'),
        tlsHandshaking: metricStats(admittedRequests, 'http_req_tls_handshaking'),
        duration: metricStats(admittedRequests, 'http_req_duration'),
        waiting: metricStats(admittedRequests, 'http_req_waiting'),
      },
      transportFailures: {
        blocked: metricStats(transportFailures, 'http_req_blocked'),
        connecting: metricStats(transportFailures, 'http_req_connecting'),
        tlsHandshaking: metricStats(transportFailures, 'http_req_tls_handshaking'),
        duration: metricStats(transportFailures, 'http_req_duration'),
      },
      startSkew: skew,
    },
    skewPassed,
    passed: entry.exitCode === 0 && findings.length === 0 && skewPassed &&
      admitted === expectedAttempts && prewarmTransportFailures === 0,
    findings,
    rawFile: entry.rawFile,
    summaryFile: entry.summaryFile,
    consoleFile: entry.consoleFile,
  };
}

function aggregateCells(cells) {
  const groups = new Map();
  for (const cell of cells) {
    const key = `${cell.mode}|${cell.concurrency}`;
    const group = groups.get(key) ?? {
      mode: cell.mode,
      concurrency: cell.concurrency,
      repetitions: 0,
      passedRepetitions: 0,
      attempted: 0,
      admitted: 0,
      healthy: 0,
      transportFailures: 0,
      httpUnhealthy: 0,
      prewarmTransportFailures: 0,
      prewarmHttpUnhealthy: 0,
      errors: {},
      errorCodes: {},
    };
    group.repetitions += 1;
    if (cell.passed) group.passedRepetitions += 1;
    for (const field of [
      'attempted', 'admitted', 'healthy', 'transportFailures', 'httpUnhealthy',
      'prewarmTransportFailures', 'prewarmHttpUnhealthy',
    ]) group[field] += cell[field];
    for (const [keyName, count] of Object.entries(cell.errors)) increment(group.errors, keyName, count);
    for (const [keyName, count] of Object.entries(cell.errorCodes)) {
      increment(group.errorCodes, keyName, count);
    }
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => ({
      ...group,
      admissionRate: group.attempted === 0 ? null : group.admitted / group.attempted,
      healthyRate: group.attempted === 0 ? null : group.healthy / group.attempted,
      passed: group.passedRepetitions === group.repetitions,
    }))
    .sort((left, right) => left.concurrency - right.concurrency || left.mode.localeCompare(right.mode));
}

function attribution(targetKind, aggregate) {
  const transportFailures = aggregate.reduce((total, row) =>
    total + row.transportFailures + row.prewarmTransportFailures, 0);
  const httpUnhealthy = aggregate.reduce((total, row) => total + row.httpUnhealthy, 0);
  const cold = aggregate.filter((row) => row.mode === 'cold');
  const warm = aggregate.filter((row) => row.mode === 'warm');
  const coldRate = cold.reduce((total, row) => total + row.admitted, 0) /
    Math.max(1, cold.reduce((total, row) => total + row.attempted, 0));
  const warmRate = warm.reduce((total, row) => total + row.admitted, 0) /
    Math.max(1, warm.reduce((total, row) => total + row.attempted, 0));
  if (transportFailures === 0 && httpUnhealthy === 0) {
    return {
      classification: 'no_transport_failure_observed',
      explanation: 'All configured probes were admitted and healthy; timing-quality gates are reported independently.',
    };
  }
  if (transportFailures === 0) {
    return {
      classification: 'transport_admitted_http_unhealthy',
      explanation: 'Every connection was admitted; non-healthy HTTP responses are reported separately and may include the known per-IP rate limit.',
    };
  }
  if (targetKind === 'loopback' && transportFailures > 0) {
    return {
      classification: 'load_generator_or_local_os',
      explanation: 'Transport failures occurred on 127.0.0.1, before any external network boundary.',
    };
  }
  if (transportFailures > 0 && warm.length > 0 && warmRate > coldRate + 0.05) {
    return {
      classification: 'cold_connection_admission_path',
      explanation: 'Warm connections materially outperformed cold connections; isolate local NAT, route, and edge/TLS admission.',
    };
  }
  if (transportFailures > 0) {
    return {
      classification: 'network_or_render_edge_or_instance_acceptance',
      explanation: 'Transport failures persisted without enough evidence to distinguish the external network, Render edge, or instance acceptance queue.',
    };
  }
  return { classification: 'unclassified', explanation: 'The collected evidence did not match a known attribution branch.' };
}

function csvEscape(value) {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function renderCsv(cells) {
  const headings = [
    'mode', 'concurrency', 'repetition', 'attempted', 'admitted', 'healthy',
    'transportFailures', 'httpUnhealthy', 'prewarmTransportFailures',
    'prewarmHttpUnhealthy', 'admissionRate',
    'healthyRate', 'startSkewP95Ms', 'startSkewMaxMs', 'passed', 'errorCodes',
  ];
  return [headings.join(','), ...cells.map((cell) => [
    cell.mode,
    cell.concurrency,
    cell.repetition,
    cell.attempted,
    cell.admitted,
    cell.healthy,
    cell.transportFailures,
    cell.httpUnhealthy,
    cell.prewarmTransportFailures,
    cell.prewarmHttpUnhealthy,
    cell.admissionRate,
    cell.healthyRate,
    cell.timingMs.startSkew.p95,
    cell.timingMs.startSkew.max,
    cell.passed,
    JSON.stringify(cell.errorCodes),
  ].map(csvEscape).join(','))].join('\n') + '\n';
}

function renderMarkdown(report) {
  const lines = [
    `# Connection admission report: ${report.runId}`,
    '',
    `- Target: ${report.targetKind} (${report.baseUrl}${report.endpointPath})`,
    `- Release: ${report.releaseSha}`,
    `- Load generator: ${report.generatorId}`,
    `- Profile: ${report.profileName} (${report.profileSha256})`,
    `- Classification: **${report.attribution.classification}**`,
    `- Explanation: ${report.attribution.explanation}`,
    '',
    '| Mode | Concurrency | Repetitions passed | Attempted | Admitted | Healthy | Transport failures | HTTP unhealthy |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const row of report.aggregate) {
    lines.push(`| ${row.mode} | ${row.concurrency} | ${row.passedRepetitions}/${row.repetitions} | ` +
      `${row.attempted} | ${row.admitted} | ${row.healthy} | ${row.transportFailures} | ${row.httpUnhealthy} |`);
  }
  lines.push('', 'This diagnostic report is not a payment certification result.', '');
  return lines.join('\n');
}

async function analyzeManifest(manifestPath, outputPath = null) {
  const absoluteManifestPath = path.resolve(manifestPath);
  const runDirectory = path.dirname(absoluteManifestPath);
  const manifest = await readJson(absoluteManifestPath);
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.entries) ||
      !['loopback', 'staging'].includes(manifest.targetKind)) {
    throw new Error('Connection-probe manifest is invalid.');
  }
  const profilePath = resolveEvidencePath(runDirectory, manifest.effectiveProfileFile);
  const profile = await readJson(profilePath);
  const cells = [];
  for (const entry of manifest.entries) {
    const summaryPath = resolveEvidencePath(runDirectory, entry.summaryFile);
    const rawPath = resolveEvidencePath(runDirectory, entry.rawFile);
    const consolePath = resolveEvidencePath(runDirectory, entry.consoleFile);
    await Promise.all([
      verifyEvidenceHash(rawPath, entry.rawSha256),
      verifyEvidenceHash(summaryPath, entry.summarySha256),
      verifyEvidenceHash(consolePath, entry.consoleSha256),
    ]);
    const [summary, raw] = await Promise.all([readJson(summaryPath), readRawEvidence(rawPath)]);
    if (summary.runId !== manifest.runId || summary.targetKind !== manifest.targetKind ||
        summary.profileSha256 !== manifest.profileSha256 || summary.mode !== entry.mode ||
        summary.concurrency !== entry.concurrency || summary.repetition !== entry.repetition) {
      throw new Error(`Summary identity mismatch for ${entry.summaryFile}.`);
    }
    cells.push(analyzeCell({ entry, summary, raw, profile }));
  }
  const aggregate = aggregateCells(cells);
  const report = {
    schemaVersion: 1,
    runId: manifest.runId,
    targetKind: manifest.targetKind,
    baseUrl: manifest.baseUrl,
    endpointPath: profile.endpointPath,
    profileName: profile.profileName,
    profileSha256: manifest.profileSha256,
    releaseSha: manifest.releaseSha,
    generatorId: manifest.generatorId,
    startedAt: manifest.startedAt,
    completedAt: manifest.completedAt,
    analyzedAt: new Date().toISOString(),
    passed: cells.length > 0 && cells.every((cell) => cell.passed),
    qualityGate: {
      cellCount: cells.length,
      failedCellCount: cells.filter((cell) => !cell.passed).length,
      skewFailedCellCount: cells.filter((cell) => !cell.skewPassed).length,
      transportFailedCellCount: cells.filter((cell) => cell.transportFailures > 0 ||
        cell.prewarmTransportFailures > 0).length,
      harnessFailedCellCount: cells.filter((cell) => cell.k6ExitCode !== 0 ||
        cell.findings.length > 0).length,
    },
    attribution: attribution(manifest.targetKind, aggregate),
    aggregate,
    cells,
  };
  const finalOutputPath = path.resolve(outputPath ?? path.join(runDirectory, 'connection-admission-report.json'));
  const expectedOutputDirectory = path.resolve(runDirectory);
  if (path.dirname(finalOutputPath) !== expectedOutputDirectory) {
    throw new Error('Analysis output must remain in the run evidence directory.');
  }
  await Promise.all([
    writeFile(finalOutputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8'),
    writeFile(path.join(runDirectory, 'connection-admission-report.csv'), renderCsv(cells), 'utf8'),
    writeFile(path.join(runDirectory, 'connection-admission-report.md'), renderMarkdown(report), 'utf8'),
  ]);
  return { report, outputPath: finalOutputPath };
}

async function main() {
  const { values } = parseArgs({ options: {
    manifest: { type: 'string' },
    output: { type: 'string' },
  } });
  if (!values.manifest) throw new Error('--manifest is required.');
  const result = await analyzeManifest(values.manifest, values.output);
  process.stdout.write(`${JSON.stringify({
    output: result.outputPath,
    passed: result.report.passed,
    attribution: result.report.attribution,
  }, null, 2)}\n`);
  if (!result.report.passed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  aggregateCells,
  analyzeCell,
  analyzeManifest,
  attribution,
  quantile,
  resolveEvidencePath,
  statistics,
};
