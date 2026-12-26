const { createReadStream } = require('node:fs');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');
const { parseArgs } = require('node:util');

function percentile(values, fraction) {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

function summarize(values) {
  if (values.length === 0) return { count: 0, min: null, avg: null, median: null, p90: null,
    p95: null, p99: null, max: null };
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: values.length,
    min: Math.min(...values),
    avg: total / values.length,
    median: percentile(values, 0.5),
    p90: percentile(values, 0.9),
    p95: percentile(values, 0.95),
    p99: percentile(values, 0.99),
    max: Math.max(...values),
  };
}

function csvCell(value) {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

async function main() {
  const { values } = parseArgs({ options: {
    raw: { type: 'string' },
    summary: { type: 'string' },
    expected: { type: 'string' },
    output: { type: 'string' },
    csv: { type: 'string' },
  } });
  for (const name of ['raw', 'summary', 'expected']) {
    if (!values[name]) throw new Error(`--${name} is required.`);
  }
  const summary = JSON.parse((await readFile(values.summary, 'utf8')).replace(/^\uFEFF/, ''));
  const expected = JSON.parse((await readFile(values.expected, 'utf8')).replace(/^\uFEFF/, ''));
  if (summary.runId !== expected.runId || summary.releaseSha !== expected.releaseSha ||
      summary.profileSha256 !== expected.profileSha256) {
    throw new Error('Summary and expected manifest do not describe the same run.');
  }
  const expectedByKey = new Map(expected.payments.map((payment) =>
    [`${payment.phase}:${payment.sequence}`, payment]));
  const rows = [];
  const input = readline.createInterface({
    input: createReadStream(values.raw, { encoding: 'utf8' }), crlfDelay: Infinity,
  });
  for await (const line of input) {
    if (!line.trim()) continue;
    let sample;
    try { sample = JSON.parse(line); } catch { continue; }
    if (sample.type !== 'Point' || sample.metric !== 'qr_payment_receipt_ms') continue;
    const tags = sample.data?.tags ?? {};
    const phase = tags.payment_phase;
    const sequence = Number(tags.request_sequence);
    const expectedPayment = expectedByKey.get(`${phase}:${sequence}`);
    if (!expectedPayment) throw new Error(`Raw metric references unexpected payment ${phase}:${sequence}.`);
    rows.push({
      clientRequestId: expectedPayment.clientRequestId,
      phase,
      sequence,
      studentId: expectedPayment.studentId,
      driverId: expectedPayment.driverId,
      amount: expectedPayment.amount,
      durationMs: Number(sample.data.value),
      measured: expectedPayment.measured,
      sampleTime: sample.data.time ?? null,
    });
  }
  const seen = new Set(rows.map((row) => row.clientRequestId));
  const missing = expected.payments.filter((payment) => !seen.has(payment.clientRequestId))
    .map((payment) => payment.clientRequestId);
  const byPhase = {};
  for (const phase of new Set(rows.map((row) => row.phase))) {
    byPhase[phase] = summarize(rows.filter((row) => row.phase === phase).map((row) => row.durationMs));
  }
  const byDriver = {};
  for (const driverId of new Set(rows.map((row) => row.driverId))) {
    byDriver[driverId] = summarize(
      rows.filter((row) => row.driverId === driverId).map((row) => row.durationMs)
    );
  }
  const byPhaseAndDriver = {};
  for (const row of rows) {
    const key = `${row.phase}:${row.driverId}`;
    (byPhaseAndDriver[key] ??= []).push(row.durationMs);
  }
  for (const [key, valuesForKey] of Object.entries(byPhaseAndDriver)) {
    byPhaseAndDriver[key] = summarize(valuesForKey);
  }
  const report = {
    schemaVersion: 1,
    runId: summary.runId,
    releaseSha: summary.releaseSha,
    profileSha256: summary.profileSha256,
    expectedPayments: expected.payments.length,
    measuredPayments: rows.length,
    missingPaymentMetrics: missing,
    complete: rows.length === expected.payments.length && missing.length === 0,
    measuredLatencyMs: summarize(rows.filter((row) => row.measured).map((row) => row.durationMs)),
    byPhase,
    byDriver,
    byPhaseAndDriver,
    analyzedAt: new Date().toISOString(),
  };
  const outputPath = path.resolve(values.output ?? `load-tests/results/${summary.runId}-qr-payment-analysis.json`);
  const csvPath = path.resolve(values.csv ?? `load-tests/results/${summary.runId}-qr-payment-per-request.csv`);
  await mkdir(path.dirname(outputPath), { recursive: true });
  const columns = ['clientRequestId', 'phase', 'sequence', 'studentId', 'driverId', 'amount',
    'durationMs', 'measured', 'sampleTime'];
  const csv = [columns.join(','), ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(','))]
    .join('\n') + '\n';
  await Promise.all([
    writeFile(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8'),
    writeFile(csvPath, csv, 'utf8'),
  ]);
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (!report.complete) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
