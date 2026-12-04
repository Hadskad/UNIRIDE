const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const API = 'https://uniride-api-staging.onrender.com';
const PROJECT = 'uniride-staging';
const RUN_ID = 'inspectonly';
const RELEASE_SHA = '0000000';

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function actor(role, index, openingBalanceNgn) {
  return {
    uid: `loadtest_${RUN_ID}_${role}_${String(index + 1).padStart(5, '0')}`,
    role,
    pin: '0000',
    token: 'offline-inspect-token',
    openingBalanceNgn,
  };
}

async function inspect({ script, profileFile, temporaryDirectory }) {
  const profilePath = path.resolve(__dirname, profileFile);
  const profileText = await readFile(profilePath, 'utf8');
  const profile = JSON.parse(profileText.replace(/^\uFEFF/, ''));
  const profileSha256 = sha256(profileText);
  const fixturePath = path.join(temporaryDirectory, `${path.basename(script)}-fixtures.json`);
  await writeFile(fixturePath, JSON.stringify({
    schemaVersion: 2,
    projectId: PROJECT,
    runId: RUN_ID,
    releaseSha: RELEASE_SHA,
    profileSha256,
    students: Array.from({ length: profile.minimumStudents }, (_, index) =>
      actor('student', index, profile.openingBalanceNgn)),
    drivers: Array.from({ length: profile.driverCount }, (_, index) => actor('driver', index, 0)),
  }), 'utf8');
  const result = spawnSync('k6', [
    'inspect', '--include-system-env-vars', path.resolve(__dirname, script),
  ], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      LOAD_TEST_TARGET_ENV: 'staging',
      API_BASE_URL: API,
      LOAD_TEST_CONFIRM_API_BASE_URL: API,
      LOAD_TEST_FIREBASE_PROJECT_ID: PROJECT,
      LOAD_TEST_CONFIRM_PROJECT: PROJECT,
      LOAD_TEST_RUN_ID: RUN_ID,
      LOAD_TEST_RELEASE_SHA: RELEASE_SHA,
      LOAD_TEST_CONFIRM_PROFILE_SHA256: profileSha256,
      LOAD_TEST_QR_PROFILE: profilePath,
      LOAD_TEST_WALLET_FIXTURES: fixturePath,
      ...(script.includes('reliability') ? { LOAD_TEST_RELIABILITY_MODE: 'timeout' } : {}),
    },
  });
  if (result.status !== 0) {
    throw new Error(`${script} failed k6 inspect:\n${result.stderr || result.stdout}`);
  }
  process.stdout.write(`${script}: k6 inspect passed.\n`);
}

async function main() {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'uniride-qr-k6-inspect-'));
  try {
    await inspect({
      script: 'qr-payment-flow.js',
      profileFile: 'qr-payment-profile.json',
      temporaryDirectory,
    });
    await inspect({
      script: 'qr-payment-reliability.js',
      profileFile: 'qr-payment-reliability-profile.json',
      temporaryDirectory,
    });
  } finally {
    const resolved = path.resolve(temporaryDirectory);
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)) {
      throw new Error('Refusing to remove an unexpected temporary path.');
    }
    await rm(resolved, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
