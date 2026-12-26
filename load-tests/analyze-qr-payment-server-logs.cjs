const { createReadStream } = require('node:fs');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');
const { parseArgs } = require('node:util');

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = values.slice().sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

function summarize(values) {
  if (!values.length) return { count: 0, min: null, avg: null, median: null,
    p90: null, p95: null, p99: null, max: null };
  return {
    count: values.length,
    min: Math.min(...values),
    avg: values.reduce((total, value) => total + value, 0) / values.length,
    median: percentile(values, 0.5),
    p90: percentile(values, 0.9),
    p95: percentile(values, 0.95),
    p99: percentile(values, 0.99),
    max: Math.max(...values),
  };
}

function eventFromLine(line) {
  let parsed;
  try { parsed = JSON.parse(line); } catch { return null; }
  if (parsed && typeof parsed === 'object' && typeof parsed.event === 'string') return parsed;
  for (const candidate of [parsed?.message, parsed?.log, parsed?.text]) {
    if (typeof candidate !== 'string') continue;
    try {
      const nested = JSON.parse(candidate);
      if (nested && typeof nested.event === 'string') return nested;
    } catch { /* not a JSON structured-log payload */ }
  }
  return null;
}

function csvCell(value) {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

async function main() {
  const { values } = parseArgs({ options: {
    expected: { type: 'string' },
    logs: { type: 'string' },
    output: { type: 'string' },
    csv: { type: 'string' },
  } });
  if (!values.expected || !values.logs) throw new Error('--expected and --logs are required.');
  const expected = JSON.parse((await readFile(values.expected, 'utf8')).replace(/^\uFEFF/, ''));
  if (expected.schemaVersion !== 1 || !Array.isArray(expected.payments) ||
      !/^[a-z0-9]{1,20}$/.test(expected.runId ?? '')) {
    throw new Error('Expected-payment manifest is invalid.');
  }
  const expectedByRequest = new Map(expected.payments.map((payment) => [payment.requestId, payment]));
  const eventsByRequest = new Map();
  const unexpected = [];
  const input = readline.createInterface({
    input: createReadStream(values.logs, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of input) {
    const event = eventFromLine(line);
    if (!event || !['wallet_pay_driver_success', 'wallet_pay_driver_idempotent',
      'wallet_pay_driver_failed'].includes(event.event)) continue;
    const requestId = event.requestId;
    if (!expectedByRequest.has(requestId)) {
      if (String(requestId ?? '').startsWith(`lt-${expected.runId}-`)) unexpected.push(requestId);
      continue;
    }
    const list = eventsByRequest.get(requestId) ?? [];
    list.push(event);
    eventsByRequest.set(requestId, list);
  }
  const findings = unexpected.map((requestId) => `${requestId}: unexpected payment log.`);
  const rows = [];
  for (const [requestId, payment] of expectedByRequest) {
    const events = eventsByRequest.get(requestId) ?? [];
    if (events.length !== 1) {
      findings.push(`${requestId}: expected one terminal payment log, found ${events.length}.`);
      continue;
    }
    const event = events[0];
    if (event.event !== 'wallet_pay_driver_success') {
      findings.push(`${requestId}: clean payment ended as ${event.event}.`);
      continue;
    }
    for (const [field, wanted] of Object.entries({
      loadTestPhase: payment.phase,
      userId: payment.studentId,
      driverId: payment.driverId,
      amount: payment.amount,
      walletDebitAmount: payment.walletDebitAmount,
      serviceChargeAmount: payment.serviceChargeAmount,
      pricingPolicyVersion: payment.pricingPolicyVersion,
    })) {
      if (event[field] !== wanted) {
        findings.push(`${requestId}: ${field} does not match the expected payment.`);
      }
    }
    for (const field of ['transactionAttemptCount', 'transactionDurationMs',
      'preTransactionDurationMs', 'totalDurationMs']) {
      if (!Number.isFinite(event[field]) || event[field] < (field === 'transactionAttemptCount' ? 1 : 0)) {
        findings.push(`${requestId}: ${field} is missing or invalid.`);
      }
    }
    if (Number.isFinite(event.transactionDurationMs) && Number.isFinite(event.totalDurationMs) &&
        event.transactionDurationMs > event.totalDurationMs) {
      findings.push(`${requestId}: transaction duration exceeds total duration.`);
    }
    rows.push({
      requestId,
      clientRequestId: payment.clientRequestId,
      phase: payment.phase,
      driverId: payment.driverId,
      txId: event.txId,
      transactionAttemptCount: event.transactionAttemptCount,
      transactionDurationMs: event.transactionDurationMs,
      preTransactionDurationMs: event.preTransactionDurationMs,
      totalDurationMs: event.totalDurationMs,
    });
  }
  const byPhase = {};
  for (const phase of new Set(rows.map((row) => row.phase))) {
    const phaseRows = rows.filter((row) => row.phase === phase);
    byPhase[phase] = {
      firestoreTransactionMs: summarize(phaseRows.map((row) => row.transactionDurationMs)),
      preTransactionMs: summarize(phaseRows.map((row) => row.preTransactionDurationMs)),
      totalServerMs: summarize(phaseRows.map((row) => row.totalDurationMs)),
      retriedTransactions: phaseRows.filter((row) => row.transactionAttemptCount > 1).length,
      maximumAttempts: Math.max(...phaseRows.map((row) => row.transactionAttemptCount)),
    };
  }
  const report = {
    schemaVersion: 1,
    runId: expected.runId,
    releaseSha: expected.releaseSha,
    expectedPayments: expected.payments.length,
    correlatedPayments: rows.length,
    complete: findings.length === 0 && rows.length === expected.payments.length,
    findings,
    firestoreTransactionMs: summarize(rows.map((row) => row.transactionDurationMs)),
    preTransactionMs: summarize(rows.map((row) => row.preTransactionDurationMs)),
    totalServerMs: summarize(rows.map((row) => row.totalDurationMs)),
    retriedTransactions: rows.filter((row) => row.transactionAttemptCount > 1).length,
    byPhase,
    analyzedAt: new Date().toISOString(),
  };
  const outputPath = path.resolve(values.output ??
    `load-tests/results/${expected.runId}-server-analysis.json`);
  const csvPath = path.resolve(values.csv ??
    `load-tests/results/${expected.runId}-server-per-request.csv`);
  await mkdir(path.dirname(outputPath), { recursive: true });
  const columns = ['requestId', 'clientRequestId', 'phase', 'driverId', 'txId',
    'transactionAttemptCount', 'transactionDurationMs', 'preTransactionDurationMs',
    'totalDurationMs'];
  const csv = [columns.join(','), ...rows.map((row) =>
    columns.map((column) => csvCell(row[column])).join(','))].join('\n') + '\n';
  await Promise.all([
    writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8'),
    writeFile(csvPath, csv, 'utf8'),
  ]);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.complete) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
