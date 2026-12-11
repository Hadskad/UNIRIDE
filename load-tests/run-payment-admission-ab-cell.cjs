const { createHash } = require('node:crypto');
const { createReadStream, existsSync } = require('node:fs');
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const { spawn, spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');

const {
  assertStagingCampaignEnvironment,
  assignedGenerator,
  buildCells,
  readProfile,
  sha256,
} = require('../server/loadTest/paymentAdmissionAb');

const PROBE = path.resolve(__dirname, 'payment-admission-ab-flow.js');
const RESULTS_ROOT = path.resolve(__dirname, 'results');

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(hash.digest('hex')));
  });
}

async function atomicWrite(filePath, value) {
  const temporary = `${filePath}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporary, filePath);
}

function safeEnvironment(additions) {
  const names = process.platform === 'win32'
    ? ['Path', 'PATH', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'ComSpec']
    : ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL'];
  const selected = {};
  for (const name of names) if (process.env[name] != null) selected[name] = process.env[name];
  return { ...selected, K6_NO_USAGE_REPORT: 'true', ...additions };
}

function validateGeneratorId(value) {
  const result = String(value ?? '').trim();
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(result)) {
    throw new Error('--generator-id must be 1-40 lowercase letters, numbers, underscores, or hyphens.');
  }
  return result;
}

function runProcess(executable, args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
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

async function validateHealth(baseUrl, campaignId) {
  const response = await fetch(`${baseUrl}/health`, {
    headers: {
      Accept: 'application/json',
      'User-Agent': `UniRide-Payment-Admission-AB-Runner/${campaignId}`,
      'X-Request-Id': `ab-${campaignId}-runner-preflight`,
    },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  const body = await response.json();
  if (response.status !== 200 || body?.ok !== true || body?.status !== 'ok' ||
      body?.service !== 'wallet-api' || body?.releaseEnv !== 'staging') {
    throw new Error(`Staging health identity failed with HTTP ${response.status}.`);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    profile: {
      type: 'string',
      default: path.resolve(__dirname, 'payment-admission-ab-profile.json'),
    },
    plan: { type: 'string' },
    shard: { type: 'string' },
    'generator-id': { type: 'string' },
    'burst-epoch-ms': { type: 'string' },
    'clock-offset-ms': { type: 'string' },
    output: { type: 'string' },
  } });
  if (!values.plan || !values.shard || !values['generator-id'] ||
      !values['burst-epoch-ms'] || values['clock-offset-ms'] == null) {
    throw new Error('--plan, --shard, --generator-id, --burst-epoch-ms, and --clock-offset-ms are required.');
  }
  const context = assertStagingCampaignEnvironment(process.env);
  const generatorId = validateGeneratorId(values['generator-id']);
  const burstEpochMs = Number(values['burst-epoch-ms']);
  const clockOffsetMs = Number(values['clock-offset-ms']);
  const profilePath = path.resolve(values.profile);
  const planPath = path.resolve(values.plan);
  const shardPath = path.resolve(values.shard);
  const [profileResult, planText, shardText] = await Promise.all([
    readProfile(profilePath),
    readFile(planPath, 'utf8'),
    readFile(shardPath, 'utf8'),
  ]);
  if (process.env.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileResult.sha256) {
    throw new Error('LOAD_TEST_CONFIRM_PROFILE_SHA256 must match the selected A/B profile.');
  }
  const plan = JSON.parse(planText.replace(/^\uFEFF/, ''));
  const shard = JSON.parse(shardText.replace(/^\uFEFF/, ''));
  const canonicalCell = buildCells(profileResult.profile)
    .find((cell) => cell.cellId === plan?.cell?.cellId);
  const execution = plan?.execution ?? 1;
  if (plan?.schemaVersion !== 1 || plan.manifestType !== 'payment-admission-ab-cell-plan' ||
      plan.projectId !== context.projectId || plan.apiBaseUrl !== context.apiBaseUrl ||
      plan.campaignId !== context.campaignId || plan.releaseSha !== context.releaseSha ||
      plan.profileSha256 !== profileResult.sha256 ||
      shard?.schemaVersion !== 1 || shard.manifestType !== 'payment-admission-ab-secret-shard' ||
      shard.projectId !== context.projectId || shard.apiBaseUrl !== context.apiBaseUrl ||
      shard.campaignId !== context.campaignId || shard.releaseSha !== context.releaseSha ||
      shard.profileSha256 !== profileResult.sha256 || shard.cell?.cellId !== plan.cell?.cellId ||
      !canonicalCell || JSON.stringify(plan.cell) !== JSON.stringify(canonicalCell) ||
      JSON.stringify(shard.cell) !== JSON.stringify(canonicalCell) ||
      !Number.isSafeInteger(execution) || execution < 1 ||
      execution > 1 + profileResult.profile.replacementExecutionsPerCell ||
      (shard.execution ?? 1) !== execution ||
      !/^[a-f0-9]{64}$/.test(plan.expectedManifestSha256 ?? '') ||
      !/^[a-f0-9]{64}$/.test(plan.fixtureManifestSha256 ?? '')) {
    throw new Error('Cell plan or shard does not match the confirmed staging campaign.');
  }
  const plannedShard = plan.shardFiles?.find((item) => item.generatorIndex === shard.generatorIndex);
  const generatorCount = canonicalCell.topology === 'laptop-single' ? 1 : 2;
  const wantedPayments = canonicalCell.totalUsers / generatorCount;
  const paymentSequences = new Set((shard.payments ?? []).map((payment) => payment.globalSequence));
  if (!Array.isArray(plan.shardFiles) || plan.shardFiles.length !== generatorCount ||
      new Set(plan.shardFiles.map((item) => item.generatorIndex)).size !== generatorCount ||
      !Array.isArray(shard.payments) || !plannedShard ||
      plannedShard.paymentCount !== shard.payments?.length ||
      path.basename(shardPath) !== plannedShard.file ||
      plannedShard.sha256 !== sha256(shardText) || shard.generatorCount !== generatorCount ||
      !Number.isSafeInteger(shard.generatorIndex) || shard.generatorIndex < 0 ||
      shard.generatorIndex >= generatorCount || shard.payments.length !== wantedPayments ||
      paymentSequences.size !== shard.payments.length ||
      shard.payments.some((payment) => {
        const expectedGlobalSequence = canonicalCell.ordinal * 1000 +
          (execution - 1) * 500 + payment.localSequence;
        const sequenceId = String(expectedGlobalSequence).padStart(6, '0');
        return !Number.isSafeInteger(payment.localSequence) || payment.localSequence < 0 ||
          payment.localSequence >= canonicalCell.totalUsers ||
          payment.globalSequence !== expectedGlobalSequence ||
          payment.generatorIndex !== shard.generatorIndex ||
          payment.generatorIndex !== assignedGenerator({
            topology: canonicalCell.topology,
            usersPerDriver: canonicalCell.usersPerDriver,
            localSequence: payment.localSequence,
          }) ||
          payment.clientRequestId !== `lt_${context.campaignId}_${canonicalCell.phase}_${sequenceId}` ||
          payment.requestId !== `lt-${context.campaignId}-${canonicalCell.phase}-${sequenceId}` ||
          typeof payment.studentId !== 'string' || !payment.studentId ||
          typeof payment.driverId !== 'string' || !payment.driverId ||
          typeof payment.studentToken !== 'string' || !payment.studentToken ||
          !/^\d{4}$/.test(payment.studentPin ?? '') ||
          payment.amount !== profileResult.profile.paymentAmountNgn ||
          payment.driverAmount !== profileResult.profile.paymentAmountNgn ||
          payment.serviceChargeAmount !== profileResult.profile.serviceChargeNgn ||
          payment.walletDebitAmount !== profileResult.profile.paymentAmountNgn +
            profileResult.profile.serviceChargeNgn ||
          payment.pricingPolicyVersion !== profileResult.profile.pricingPolicyVersion;
      })) {
    throw new Error('Secret shard does not match the immutable cell plan.');
  }
  const referenceNowMs = Date.now() - clockOffsetMs;
  if (!Number.isSafeInteger(burstEpochMs) ||
      burstEpochMs - referenceNowMs < profileResult.profile.rendezvousLeadSeconds * 1000 ||
      burstEpochMs - referenceNowMs > (
        profileResult.profile.rendezvousLeadSeconds +
        profileResult.profile.generatorStartupBufferSeconds
      ) * 1000 ||
      !Number.isFinite(clockOffsetMs) ||
      Math.abs(clockOffsetMs) > profileResult.profile.clockOffsetMaxMs) {
    throw new Error('Burst epoch lead time or generator clock offset is outside the profile gate.');
  }
  const head = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: path.resolve(__dirname, '..'), encoding: 'utf8', shell: false,
  });
  if (head.status !== 0 || head.stdout.trim().toLowerCase() !== context.releaseSha) {
    throw new Error('Checked-out Git HEAD must exactly equal the confirmed staging release SHA.');
  }
  await validateHealth(context.apiBaseUrl, context.campaignId);
  const outputDirectory = path.resolve(values.output ?? path.join(
    RESULTS_ROOT,
    `payment-admission-ab-${context.campaignId}`,
    plan.cell.cellId,
    generatorId
  ));
  if (existsSync(outputDirectory)) throw new Error(`Evidence directory already exists: ${outputDirectory}`);
  await mkdir(outputDirectory, { recursive: true });
  const rawPath = path.join(outputDirectory, 'raw.jsonl');
  const summaryPath = path.join(outputDirectory, 'summary.json');
  const consolePath = path.join(outputDirectory, 'console.txt');
  const manifestPath = path.join(outputDirectory, 'manifest.json');
  const k6Version = spawnSync(process.platform === 'win32' ? 'k6.exe' : 'k6', ['version'], {
    encoding: 'utf8', shell: false,
  });
  if (k6Version.status !== 0) throw new Error('k6 version check failed.');
  const manifest = {
    schemaVersion: 1,
    manifestType: 'payment-admission-ab-generator-run',
    campaignId: context.campaignId,
    releaseSha: context.releaseSha,
    projectId: context.projectId,
    apiBaseUrl: context.apiBaseUrl,
    profileSha256: profileResult.sha256,
    planSha256: sha256(planText),
    shardSha256: sha256(shardText),
    cell: plan.cell,
    execution,
    generatorId,
    generatorIndex: shard.generatorIndex,
    clockOffsetMs,
    burstEpochMs,
    host: {
      platform: process.platform,
      architecture: process.arch,
      osRelease: os.release(),
      logicalCpuCount: os.cpus().length,
      totalMemoryBytes: os.totalmem(),
      nodeVersion: process.version,
      k6Version: k6Version.stdout.trim(),
    },
    startedAt: new Date().toISOString(),
    completedAt: null,
    exitCode: null,
    signal: null,
    files: {},
  };
  await atomicWrite(manifestPath, manifest);
  const result = await runProcess(process.platform === 'win32' ? 'k6.exe' : 'k6', [
    'run', '--out', `json=${rawPath}`, PROBE,
  ], {
    cwd: path.resolve(__dirname, '..'),
    env: safeEnvironment({
      API_BASE_URL: context.apiBaseUrl,
      LOAD_TEST_TARGET_ENV: 'staging',
      RELEASE_ENV: 'staging',
      LOAD_TEST_CONFIRM_RELEASE_ENV: 'staging',
      LOAD_TEST_CONFIRM_API_BASE_URL: context.apiBaseUrl,
      LOAD_TEST_FIREBASE_PROJECT_ID: context.projectId,
      LOAD_TEST_CONFIRM_PROJECT: context.projectId,
      LOAD_TEST_RUN_ID: context.campaignId,
      LOAD_TEST_RELEASE_SHA: context.releaseSha,
      LOAD_TEST_CONFIRM_PROFILE_SHA256: profileResult.sha256,
      LOAD_TEST_AB_PROFILE: profilePath,
      LOAD_TEST_AB_SHARD: shardPath,
      LOAD_TEST_AB_CONFIRM_SHARD_SHA256: manifest.shardSha256,
      LOAD_TEST_AB_GENERATOR_ID: generatorId,
      LOAD_TEST_AB_BURST_EPOCH_MS: String(burstEpochMs),
      LOAD_TEST_AB_CLOCK_OFFSET_MS: String(clockOffsetMs),
      LOAD_TEST_AB_SUMMARY_PATH: summaryPath,
    }),
  });
  await writeFile(consolePath,
    `${result.stdout}${result.stderr ? `\n[stderr]\n${result.stderr}` : ''}`, 'utf8');
  manifest.completedAt = new Date().toISOString();
  manifest.exitCode = result.exitCode;
  manifest.signal = result.signal;
  for (const [name, filePath] of Object.entries({ raw: rawPath, summary: summaryPath, console: consolePath })) {
    manifest.files[name] = existsSync(filePath)
      ? { file: path.basename(filePath), sha256: await sha256File(filePath) }
      : null;
  }
  await atomicWrite(manifestPath, manifest);
  process.stdout.write(`Evidence: ${outputDirectory}\n`);
  process.stdout.write(`k6 result: ${result.exitCode === 0 ? 'PASS' : 'FAIL'}\n`);
  if (!existsSync(rawPath) || !existsSync(summaryPath)) process.exitCode = 1;
  else if (result.exitCode !== 0) process.exitCode = 2;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { safeEnvironment, validateGeneratorId };
