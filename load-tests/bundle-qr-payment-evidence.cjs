const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { mkdir, readFile, readdir, stat, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const input = createReadStream(file);
    input.on('error', reject);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('end', () => resolve(hash.digest('hex')));
  });
}

async function main() {
  const { values } = parseArgs({ options: {
    'run-id': { type: 'string', default: process.env.LOAD_TEST_RUN_ID },
    'results-dir': { type: 'string', default: path.resolve(__dirname, 'results') },
    output: { type: 'string' },
  } });
  const runId = String(values['run-id'] ?? '').trim();
  if (!/^[a-z0-9]{1,20}$/.test(runId)) throw new Error('--run-id is missing or invalid.');
  const resultsDir = path.resolve(values['results-dir']);
  const requiredSuffixes = [
    '-qr-payment-preflight.json',
    '-qr-payment-expected.json',
    '-qr-payment-raw.jsonl',
    '-qr-payment-summary.json',
    '-qr-payment-analysis.json',
    '-qr-payment-per-request.csv',
    '-driver-observer.ndjson',
    '-server-logs.ndjson',
    '-server-analysis.json',
    '-server-per-request.csv',
    '-qr-payment-audit.json',
    '-android-low_end_student_typical_driver-healthy.json',
    '-android-typical_student_low_end_driver-healthy.json',
    '-android-low_end_student_typical_driver-degraded.json',
    '-android-typical_student_low_end_driver-degraded.json',
  ];
  const names = (await readdir(resultsDir)).filter((name) => name.startsWith(`${runId}-`));
  const missing = requiredSuffixes
    .map((suffix) => `${runId}${suffix}`)
    .filter((name) => !names.includes(name));
  if (missing.length) throw new Error(`Evidence bundle is incomplete:\n${missing.join('\n')}`);
  const mobileSuffixes = requiredSuffixes.filter((suffix) => suffix.includes('-android-'));
  const [preflight, analysis, serverAnalysis, audit, observerText, ...mobileReports] = await Promise.all([
    readFile(path.join(resultsDir, `${runId}-qr-payment-preflight.json`), 'utf8').then(JSON.parse),
    readFile(path.join(resultsDir, `${runId}-qr-payment-analysis.json`), 'utf8').then(JSON.parse),
    readFile(path.join(resultsDir, `${runId}-server-analysis.json`), 'utf8').then(JSON.parse),
    readFile(path.join(resultsDir, `${runId}-qr-payment-audit.json`), 'utf8').then(JSON.parse),
    readFile(path.join(resultsDir, `${runId}-driver-observer.ndjson`), 'utf8'),
    ...mobileSuffixes.map((suffix) =>
      readFile(path.join(resultsDir, `${runId}${suffix}`), 'utf8').then(JSON.parse)),
  ]);
  if (preflight.passed !== true || analysis.complete !== true ||
      serverAnalysis.complete !== true || audit.passed !== true ||
      preflight.runId !== runId || analysis.runId !== runId ||
      serverAnalysis.runId !== runId || audit.runId !== runId ||
      analysis.releaseSha !== preflight.releaseSha ||
      serverAnalysis.releaseSha !== preflight.releaseSha ||
      audit.releaseSha !== preflight.releaseSha) {
    throw new Error('Preflight, timing analyses, or financial audit did not pass for this release.');
  }
  const observerEvents = observerText.split(/\r?\n/).filter(Boolean).map((line, index) => {
    try { return JSON.parse(line); } catch {
      throw new Error(`Driver-observer evidence line ${index + 1} is not valid JSON.`);
    }
  });
  const observerCompleted = observerEvents.filter((event) => event.event === 'observer_completed');
  if (observerEvents.length === 0 || observerCompleted.length !== 1 ||
      observerCompleted[0].passed !== true || observerCompleted[0].driverCount < 1) {
    throw new Error('Driver-observer evidence is incomplete or failed.');
  }
  const apkShas = new Set();
  for (const report of mobileReports) {
    if (report.schemaVersion !== 1 || report.runId !== runId ||
        report.releaseSha !== preflight.releaseSha || report.passed !== true ||
        report.canary !== false || report.sampleCount !== 25 ||
        !Array.isArray(report.samples) || report.samples.length !== 25 ||
        !Array.isArray(report.clocks) || report.clocks.length !== 2 ||
        !/^[a-f0-9]{64}$/.test(report.apkSha ?? '')) {
      throw new Error('A formal Android timing report is incomplete or belongs to another release.');
    }
    apkShas.add(report.apkSha);
  }
  if (apkShas.size !== 1) {
    throw new Error('Android timing reports do not use one identical candidate APK.');
  }
  const outputPath = path.resolve(values.output ??
    path.join(resultsDir, `${runId}-evidence-manifest.json`));
  const files = [];
  for (const name of names.filter((name) => path.resolve(resultsDir, name) !== outputPath).sort()) {
    const file = path.join(resultsDir, name);
    const details = await stat(file);
    if (!details.isFile()) continue;
    files.push({ name, bytes: details.size, sha256: await hashFile(file) });
  }
  const manifest = {
    schemaVersion: 1,
    runId,
    releaseSha: preflight.releaseSha,
    projectId: preflight.projectId,
    generatedAt: new Date().toISOString(),
    complete: true,
    androidApkSha256: [...apkShas][0],
    files,
  };
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  process.stdout.write(`${outputPath}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
