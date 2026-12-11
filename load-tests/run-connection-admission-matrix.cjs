const { createHash } = require('node:crypto');
const { createReadStream, existsSync } = require('node:fs');
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { parseArgs } = require('node:util');

const { analyzeManifest } = require('./analyze-connection-admission.cjs');

const RESULTS_ROOT = path.resolve(__dirname, 'results');
const DEFAULT_PROFILE = path.resolve(__dirname, 'connection-admission-profile.json');
const PROBE_SCRIPT = path.resolve(__dirname, 'connection-admission-probe.js');
const STAGING_URL = 'https://uniride-api-staging.onrender.com';
const STAGING_CONFIRMATION = 'probe-staging-health-only';

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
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

function requireInteger(value, name, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}.`);
  }
  return value;
}

function requireNumber(value, name, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isFinite(value) ||
      value < minimum || value > maximum) {
    throw new Error(`${name} must be a number between ${minimum} and ${maximum}.`);
  }
  return value;
}

function validateProfile(profile) {
  if (profile?.schemaVersion !== 1 ||
      profile.profileName !== 'initial-production-connection-isolation') {
    throw new Error('Connection-admission profile identity is invalid.');
  }
  if (profile.stagingBaseUrl !== STAGING_URL || profile.endpointPath !== '/health') {
    throw new Error('Profile must target only the frozen staging /health endpoint.');
  }
  if (!Array.isArray(profile.concurrencyLevels) || profile.concurrencyLevels.length === 0) {
    throw new Error('concurrencyLevels must be a non-empty array.');
  }
  const levels = profile.concurrencyLevels.map((value) =>
    requireInteger(value, 'concurrencyLevels entry', 1, 5000));
  if (new Set(levels).size !== levels.length ||
      levels.some((value, index) => index > 0 && value <= levels[index - 1])) {
    throw new Error('concurrencyLevels must be unique and strictly increasing.');
  }
  if (!Array.isArray(profile.modes) || profile.modes.length === 0 ||
      profile.modes.some((mode) => !['cold', 'warm'].includes(mode)) ||
      new Set(profile.modes).size !== profile.modes.length) {
    throw new Error('modes must contain unique cold and/or warm values.');
  }
  requireInteger(profile.repetitions, 'repetitions', 1, 20);
  requireNumber(profile.leadTimeSeconds, 'leadTimeSeconds', 1, 120);
  requireNumber(profile.warmupSpreadSeconds, 'warmupSpreadSeconds', 0, 120);
  requireNumber(profile.warmupSettleSeconds, 'warmupSettleSeconds', 0, 60);
  requireInteger(profile.requestTimeoutSeconds, 'requestTimeoutSeconds', 1, 120);
  requireInteger(profile.scenarioMaxDurationSeconds, 'scenarioMaxDurationSeconds', 5, 300);
  requireNumber(profile.interRunCooldownSeconds, 'interRunCooldownSeconds', 0, 60);
  requireNumber(profile.burstStartSkewP95Ms, 'burstStartSkewP95Ms', 1, 10000);
  requireNumber(profile.burstStartSkewMaxMs, 'burstStartSkewMaxMs', 1, 10000);
  if (profile.burstStartSkewMaxMs < profile.burstStartSkewP95Ms) {
    throw new Error('burstStartSkewMaxMs must be at least burstStartSkewP95Ms.');
  }
  const minimumDuration = Math.max(
    profile.leadTimeSeconds,
    profile.warmupSpreadSeconds + profile.warmupSettleSeconds
  ) + profile.requestTimeoutSeconds + 2;
  if (profile.scenarioMaxDurationSeconds < minimumDuration) {
    throw new Error(`scenarioMaxDurationSeconds must be at least ${minimumDuration}.`);
  }
  return profile;
}

function smokeProfile(profile) {
  return {
    ...profile,
    concurrencyLevels: [2, 5],
    modes: ['cold', 'warm'],
    repetitions: 1,
    leadTimeSeconds: 3,
    warmupSpreadSeconds: 1,
    warmupSettleSeconds: 1,
    requestTimeoutSeconds: 5,
    scenarioMaxDurationSeconds: 12,
    interRunCooldownSeconds: 0,
    burstStartSkewP95Ms: 500,
    burstStartSkewMaxMs: 1000,
  };
}

function validateRunId(value) {
  const runId = String(value ?? '').trim();
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(runId)) {
    throw new Error('--run-id must be 1-40 lowercase letters, numbers, underscores, or hyphens.');
  }
  return runId;
}

function validateGeneratorId(value) {
  const generatorId = String(value ?? '').trim();
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(generatorId)) {
    throw new Error('CONNECTION_PROBE_GENERATOR_ID must be 1-40 lowercase letters, numbers, underscores, or hyphens.');
  }
  return generatorId;
}

function assertStagingConfirmation(env, profile) {
  const baseUrl = String(env.API_BASE_URL ?? '').trim().replace(/\/$/, '');
  const confirmationUrl = String(env.LOAD_TEST_CONFIRM_API_BASE_URL ?? '').trim().replace(/\/$/, '');
  if (env.LOAD_TEST_TARGET_ENV !== 'staging' ||
      env.CONNECTION_PROBE_CONFIRM !== STAGING_CONFIRMATION ||
      baseUrl !== STAGING_URL || confirmationUrl !== STAGING_URL ||
      profile.stagingBaseUrl !== STAGING_URL) {
    throw new Error(
      'Staging probe requires exact staging environment, URL, confirmation URL, and confirmation phrase.'
    );
  }
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'uniride-api-staging.onrender.com' ||
      parsed.port || parsed.pathname !== '/' || parsed.search || parsed.hash ||
      parsed.username || parsed.password) {
    throw new Error('Refusing a non-frozen staging target.');
  }
  return baseUrl;
}

function safeEnvironment(additions) {
  const names = process.platform === 'win32'
    ? ['Path', 'PATH', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'ComSpec']
    : ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL'];
  const selected = {};
  for (const name of names) {
    if (process.env[name] != null) selected[name] = process.env[name];
  }
  return { ...selected, K6_NO_USAGE_REPORT: 'true', ...additions };
}

async function startLoopbackServer() {
  let requestCount = 0;
  const server = http.createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/health') {
      response.writeHead(404, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'not_found' }));
      return;
    }
    requestCount += 1;
    const body = JSON.stringify({
      ok: true,
      status: 'ok',
      service: 'connection-probe-loopback',
      probeTarget: 'loopback',
      requestCount,
    });
    response.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    response.end(body);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Unable to resolve loopback port.');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())),
  };
}

async function validateHealthTarget(baseUrl, targetKind) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let response;
  try {
    response = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'UniRide-Connection-Probe-Runner/1' },
      redirect: 'error',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  const body = await response.json();
  const valid = response.status === 200 && body?.ok === true && body?.status === 'ok' &&
    (targetKind === 'staging'
      ? body.service === 'wallet-api' && body.releaseEnv === 'staging'
      : body.service === 'connection-probe-loopback' && body.probeTarget === 'loopback');
  if (!valid) throw new Error(`Target health identity check failed with HTTP ${response.status}.`);
}

async function atomicWriteJson(filePath, value) {
  const temporaryPath = `${filePath}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, filePath);
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function runK6(args, env) {
  const executable = process.platform === 'win32' ? 'k6.exe' : 'k6';
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: path.resolve(__dirname, '..'),
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on('data', (chunk) => stderr.push(Buffer.from(chunk)));
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({
      exitCode: code ?? -1,
      signal: signal ?? null,
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
    }));
  });
}

async function executeMatrix({ targetKind, runId, profilePath, useSmokeProfile = false }) {
  const sourceProfile = validateProfile(JSON.parse(
    (await readFile(profilePath, 'utf8')).replace(/^\uFEFF/, '')
  ));
  const effectiveProfile = validateProfile(useSmokeProfile ? smokeProfile(sourceProfile) : sourceProfile);
  let loopback = null;
  let baseUrl;
  let releaseSha;
  let generatorId;
  if (targetKind === 'staging') {
    baseUrl = assertStagingConfirmation(process.env, effectiveProfile);
    releaseSha = String(process.env.LOAD_TEST_RELEASE_SHA ?? '').trim().toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(releaseSha)) {
      throw new Error('Staging probe requires LOAD_TEST_RELEASE_SHA as a full 40-character Git SHA.');
    }
    generatorId = validateGeneratorId(process.env.CONNECTION_PROBE_GENERATOR_ID);
  } else if (targetKind === 'loopback') {
    loopback = await startLoopbackServer();
    baseUrl = loopback.baseUrl;
    releaseSha = 'local';
    generatorId = validateGeneratorId(process.env.CONNECTION_PROBE_GENERATOR_ID ?? 'local-host');
  } else {
    throw new Error('--target must be staging or loopback.');
  }

  const runDirectory = path.join(RESULTS_ROOT, `connection-admission-${runId}`);
  if (existsSync(runDirectory)) {
    if (loopback) await loopback.close();
    throw new Error(`Run evidence directory already exists: ${runDirectory}`);
  }
  await mkdir(runDirectory, { recursive: false });
  const effectiveProfileText = `${JSON.stringify(effectiveProfile, null, 2)}\n`;
  const profileSha256 = sha256(effectiveProfileText);
  const effectiveProfilePath = path.join(runDirectory, 'effective-profile.json');
  await writeFile(effectiveProfilePath, effectiveProfileText, 'utf8');
  const manifestPath = path.join(runDirectory, 'manifest.json');
  const k6VersionResult = await runK6(['version'], safeEnvironment({}));
  if (k6VersionResult.exitCode !== 0) {
    if (loopback) await loopback.close();
    throw new Error(`Unable to record k6 version: ${k6VersionResult.stderr || k6VersionResult.stdout}`);
  }
  const manifest = {
    schemaVersion: 1,
    runId,
    targetKind,
    baseUrl,
    endpointPath: effectiveProfile.endpointPath,
    profileSha256,
    releaseSha,
    generatorId,
    effectiveProfileFile: 'effective-profile.json',
    sourceProfile: path.relative(path.resolve(__dirname, '..'), path.resolve(profilePath)),
    smoke: useSmokeProfile,
    host: {
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      logicalCpuCount: os.cpus().length,
      totalMemoryBytes: os.totalmem(),
      nodeVersion: process.version,
      k6Version: k6VersionResult.stdout.trim(),
    },
    startedAt: new Date().toISOString(),
    completedAt: null,
    entries: [],
  };
  await atomicWriteJson(manifestPath, manifest);

  try {
    await validateHealthTarget(baseUrl, targetKind);
    for (const concurrency of effectiveProfile.concurrencyLevels) {
      for (const mode of effectiveProfile.modes) {
        for (let repetition = 1; repetition <= effectiveProfile.repetitions; repetition += 1) {
          const cell = `${mode}-${String(concurrency).padStart(4, '0')}-r${String(repetition).padStart(2, '0')}`;
          const rawFile = `${cell}-raw.jsonl`;
          const summaryFile = `${cell}-summary.json`;
          const consoleFile = `${cell}-console.txt`;
          const rawPath = path.join(runDirectory, rawFile);
          const summaryPath = path.join(runDirectory, summaryFile);
          process.stdout.write(`Running ${targetKind} ${mode} ${concurrency} repetition ${repetition}...\n`);
          const cellStartedAt = new Date().toISOString();
          const result = await runK6([
            'run',
            '--out', `json=${rawPath}`,
            PROBE_SCRIPT,
          ], safeEnvironment({
            CONNECTION_PROBE_TARGET_KIND: targetKind,
            CONNECTION_PROBE_BASE_URL: baseUrl,
            CONNECTION_PROBE_CONFIRM_BASE_URL: baseUrl,
            CONNECTION_PROBE_CONFIRM: targetKind === 'staging' ? STAGING_CONFIRMATION : 'loopback-only',
            CONNECTION_PROBE_RUN_ID: runId,
            CONNECTION_PROBE_RELEASE_SHA: releaseSha,
            CONNECTION_PROBE_GENERATOR_ID: generatorId,
            CONNECTION_PROBE_PROFILE: effectiveProfilePath,
            CONNECTION_PROBE_PROFILE_SHA256: profileSha256,
            CONNECTION_PROBE_MODE: mode,
            CONNECTION_PROBE_CONCURRENCY: String(concurrency),
            CONNECTION_PROBE_REPETITION: String(repetition),
            CONNECTION_PROBE_SUMMARY_PATH: summaryPath,
            LOAD_TEST_TARGET_ENV: targetKind === 'staging' ? 'staging' : 'loopback',
          }));
          await writeFile(
            path.join(runDirectory, consoleFile),
            `${result.stdout}${result.stderr ? `\n[stderr]\n${result.stderr}` : ''}`,
            'utf8'
          );
          const rawExists = existsSync(rawPath);
          const summaryExists = existsSync(summaryPath);
          const [rawSha256, summarySha256, consoleSha256] = await Promise.all([
            rawExists ? sha256File(rawPath) : Promise.resolve(null),
            summaryExists ? sha256File(summaryPath) : Promise.resolve(null),
            sha256File(path.join(runDirectory, consoleFile)),
          ]);
          const entry = {
            mode,
            concurrency,
            repetition,
            rawFile,
            rawSha256,
            summaryFile,
            summarySha256,
            consoleFile,
            consoleSha256,
            exitCode: result.exitCode,
            signal: result.signal,
            startedAt: cellStartedAt,
            completedAt: new Date().toISOString(),
          };
          manifest.entries.push(entry);
          await atomicWriteJson(manifestPath, manifest);
          if (result.exitCode !== 0 || !summaryExists || !rawExists) {
            throw new Error(`k6 probe cell ${cell} failed; inspect ${consoleFile}.`);
          }
          const cooldownMs = effectiveProfile.interRunCooldownSeconds * 1000;
          if (cooldownMs > 0) await wait(cooldownMs);
        }
      }
    }
    manifest.completedAt = new Date().toISOString();
    await atomicWriteJson(manifestPath, manifest);
    const analysis = await analyzeManifest(manifestPath);
    process.stdout.write(`Evidence: ${runDirectory}\n`);
    process.stdout.write(`Connection-admission result: ${analysis.report.passed ? 'PASS' : 'FAIL'}\n`);
    process.stdout.write(`Transport classification: ${analysis.report.attribution.classification}\n`);
    if (!analysis.report.passed) {
      process.stdout.write(`Failed cells: ${analysis.report.qualityGate.failedCellCount}; ` +
        `start-skew failures: ${analysis.report.qualityGate.skewFailedCellCount}\n`);
    }
    return { runDirectory, manifestPath, report: analysis.report };
  } finally {
    if (loopback) await loopback.close();
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    target: { type: 'string' },
    profile: { type: 'string', default: DEFAULT_PROFILE },
    'run-id': { type: 'string' },
    smoke: { type: 'boolean', default: false },
  } });
  if (!values.target) throw new Error('--target is required.');
  const runId = validateRunId(values['run-id']);
  const result = await executeMatrix({
    targetKind: values.target,
    runId,
    profilePath: path.resolve(values.profile),
    useSmokeProfile: values.smoke,
  });
  if (!result.report.passed) process.exitCode = 2;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  STAGING_CONFIRMATION,
  STAGING_URL,
  assertStagingConfirmation,
  executeMatrix,
  safeEnvironment,
  smokeProfile,
  validateProfile,
  validateGeneratorId,
  validateRunId,
};
