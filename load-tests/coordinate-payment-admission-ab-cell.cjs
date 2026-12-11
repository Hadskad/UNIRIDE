const { createHash } = require('node:crypto');
const { createReadStream, existsSync } = require('node:fs');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { parseArgs } = require('node:util');

const { assertStagingCampaignEnvironment, readProfile } =
  require('../server/loadTest/paymentAdmissionAb');

function validateHost(value) {
  const host = String(value ?? '').trim();
  if (!/^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$/.test(host) || /production/i.test(host)) {
    throw new Error('--remote-host must be an explicit user@host without shell characters.');
  }
  return host;
}

function validateRemotePath(value) {
  const remotePath = String(value ?? '').trim();
  if (!/^\/[a-zA-Z0-9._/-]+$/.test(remotePath) || remotePath.includes('..')) {
    throw new Error('--remote-repo must be an absolute safe POSIX path.');
  }
  return remotePath.replace(/\/$/, '');
}

function run(executable, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on('data', (chunk) => stderr.push(Buffer.from(chunk)));
    child.once('error', reject);
    if (options.stdin) {
      child.stdin.end(options.stdin);
    } else {
      child.stdin.end();
    }
    child.once('close', (code) => resolve({
      exitCode: code ?? 1,
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
    }));
  });
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

async function main() {
  const { values } = parseArgs({ options: {
    profile: { type: 'string' },
    plan: { type: 'string' },
    'local-shard': { type: 'string' },
    'remote-encrypted-shard': { type: 'string' },
    'remote-host': { type: 'string' },
    'remote-repo': { type: 'string' },
    'local-clock-offset-ms': { type: 'string' },
    'remote-clock-offset-ms': { type: 'string' },
    output: { type: 'string' },
  } });
  for (const name of ['profile', 'plan', 'local-shard', 'remote-encrypted-shard',
    'remote-host', 'remote-repo', 'local-clock-offset-ms', 'remote-clock-offset-ms', 'output']) {
    if (values[name] == null) throw new Error(`--${name} is required.`);
  }
  const context = assertStagingCampaignEnvironment(process.env);
  const profileResult = await readProfile(path.resolve(values.profile));
  if (process.env.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileResult.sha256) {
    throw new Error('The confirmed A/B profile hash does not match.');
  }
  const plan = JSON.parse((await readFile(values.plan, 'utf8')).replace(/^\uFEFF/, ''));
  if (plan?.manifestType !== 'payment-admission-ab-cell-plan' ||
      plan.campaignId !== context.campaignId || plan.releaseSha !== context.releaseSha ||
      plan.profileSha256 !== profileResult.sha256 ||
      plan.cell?.topology !== 'laptop-cloud-split') {
    throw new Error('Coordinator accepts only a matching split-topology staging cell plan.');
  }
  const localOffset = Number(values['local-clock-offset-ms']);
  const remoteOffset = Number(values['remote-clock-offset-ms']);
  if (!Number.isFinite(localOffset) || !Number.isFinite(remoteOffset) ||
      Math.abs(localOffset) > profileResult.profile.clockOffsetMaxMs ||
      Math.abs(remoteOffset) > profileResult.profile.clockOffsetMaxMs) {
    throw new Error('Both measured clock offsets must pass the profile gate.');
  }
  const key = String(process.env.LOAD_TEST_AB_SHARD_KEY_B64 ?? '').trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error('A valid shard key is required.');
  const host = validateHost(values['remote-host']);
  const remoteRepo = validateRemotePath(values['remote-repo']);
  const output = path.resolve(values.output);
  if (existsSync(output)) throw new Error(`Coordinator evidence already exists: ${output}`);
  await mkdir(output, { recursive: false });
  const remoteWork = `/tmp/uniride-ab-${context.campaignId}-${plan.cell.cellId}`;
  const remoteResult = `${remoteWork}/result`;
  const remoteProfile = `${remoteWork}/profile.json`;
  const remotePlan = `${remoteWork}/cell-plan.json`;
  const remoteShard = `${remoteWork}/shard.enc.json`;
  const remoteSetup = await run('ssh', [host, 'mkdir', '-m', '700', '--', remoteWork]);
  if (remoteSetup.exitCode !== 0) throw new Error(`Remote setup failed: ${remoteSetup.stderr}`);
  let localResult;
  let cloudResult;
  let remoteEvidenceVerified = false;
  const startedAt = new Date().toISOString();
  try {
    for (const [source, destination] of [
      [values.profile, remoteProfile],
      [values.plan, remotePlan],
      [values['remote-encrypted-shard'], remoteShard],
    ]) {
      const copy = await run('scp', [path.resolve(source), `${host}:${destination}`]);
      if (copy.exitCode !== 0) throw new Error(`Encrypted campaign input transfer failed: ${copy.stderr}`);
    }
    const burstEpochMs = Date.now() - localOffset + (
      profileResult.profile.rendezvousLeadSeconds +
      profileResult.profile.generatorStartupBufferSeconds
    ) * 1000;
    const envPairs = {
      LOAD_TEST_TARGET_ENV: 'staging',
      RELEASE_ENV: 'staging',
      LOAD_TEST_CONFIRM_RELEASE_ENV: 'staging',
      API_BASE_URL: context.apiBaseUrl,
      LOAD_TEST_CONFIRM_API_BASE_URL: context.apiBaseUrl,
      LOAD_TEST_FIREBASE_PROJECT_ID: context.projectId,
      LOAD_TEST_CONFIRM_PROJECT: context.projectId,
      LOAD_TEST_RUN_ID: context.campaignId,
      LOAD_TEST_RELEASE_SHA: context.releaseSha,
      LOAD_TEST_CONFIRM_PROFILE_SHA256: profileResult.sha256,
    };
    const remoteCommand = [
      'env', ...Object.entries(envPairs).map(([name, value]) => `${name}=${value}`),
      'node', `${remoteRepo}/load-tests/run-payment-admission-ab-remote.cjs`,
      '--profile', remoteProfile,
      '--plan', remotePlan,
      '--encrypted', remoteShard,
      '--generator-id', 'frankfurt-cloud',
      '--burst-epoch-ms', String(burstEpochMs),
      '--clock-offset-ms', String(remoteOffset),
      '--output', remoteResult,
    ];
    [localResult, cloudResult] = await Promise.all([
      run(process.execPath, [
        path.resolve(__dirname, 'run-payment-admission-ab-cell.cjs'),
        '--profile', path.resolve(values.profile),
        '--plan', path.resolve(values.plan),
        '--shard', path.resolve(values['local-shard']),
        '--generator-id', 'windows-laptop',
        '--burst-epoch-ms', String(burstEpochMs),
        '--clock-offset-ms', String(localOffset),
        '--output', path.join(output, 'windows-laptop'),
      ], { cwd: path.resolve(__dirname, '..'), env: process.env }),
      run('ssh', [host, ...remoteCommand], { stdin: `${key}\n` }),
    ]);
    await writeFile(path.join(output, 'local-coordinator-console.txt'),
      `${localResult.stdout}${localResult.stderr ? `\n[stderr]\n${localResult.stderr}` : ''}`, {
        encoding: 'utf8', flag: 'wx',
      });
    await writeFile(path.join(output, 'remote-coordinator-console.txt'),
      `${cloudResult.stdout}${cloudResult.stderr ? `\n[stderr]\n${cloudResult.stderr}` : ''}`, {
        encoding: 'utf8', flag: 'wx',
      });
    const copyBack = await run('scp', ['-r', `${host}:${remoteResult}`, path.join(output, 'frankfurt-cloud')]);
    if (copyBack.exitCode !== 0) throw new Error(`Remote evidence copy failed: ${copyBack.stderr}`);
    const manifests = [
      path.join(output, 'windows-laptop', 'manifest.json'),
      path.join(output, 'frankfurt-cloud', 'manifest.json'),
    ];
    if (manifests.some((file) => !existsSync(file))) throw new Error('One generator manifest is missing.');
    const report = {
      schemaVersion: 1,
      manifestType: 'payment-admission-ab-coordination',
      campaignId: context.campaignId,
      releaseSha: context.releaseSha,
      profileSha256: profileResult.sha256,
      cell: plan.cell,
      startedAt,
      completedAt: new Date().toISOString(),
      generators: [
        { id: 'windows-laptop', exitCode: localResult.exitCode, manifestSha256: await sha256File(manifests[0]) },
        { id: 'frankfurt-cloud', exitCode: cloudResult.exitCode, manifestSha256: await sha256File(manifests[1]) },
      ],
      passed: localResult.exitCode === 0 && cloudResult.exitCode === 0,
    };
    await writeFile(path.join(output, 'coordination.json'), `${JSON.stringify(report, null, 2)}\n`, {
      encoding: 'utf8', flag: 'wx',
    });
    remoteEvidenceVerified = true;
    process.stdout.write(`${plan.cell.cellId}: ${report.passed ? 'PASS' : 'FAIL'} across both generators.\n`);
    if (!report.passed) process.exitCode = 2;
  } finally {
    if (remoteEvidenceVerified) {
      await run('ssh', [host, 'rm', '-rf', '--', remoteWork]).catch(() => null);
    } else {
      process.stderr.write(`Remote encrypted inputs/evidence were preserved after failure at ${host}:${remoteWork}.\n`);
    }
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { validateHost, validateRemotePath };
