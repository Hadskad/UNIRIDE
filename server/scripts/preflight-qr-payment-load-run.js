const { createHash } = require('node:crypto');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const {
  assertStagingEnvironment,
  plannedRunDurationSeconds,
  readProfile,
  validateFixtureManifest,
} = require('../loadTest/qrPaymentLoad');

function decodeJwtPayload(token) {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3) throw new Error('Fixture contains a malformed Firebase token.');
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('Fixture contains an unreadable Firebase token.');
  }
}

function validateActorTokens({ fixtures, profile, context, nowMs = Date.now() }) {
  const validThroughMs = nowMs + (plannedRunDurationSeconds(profile) + 300) * 1000;
  for (const actor of [...fixtures.students, ...fixtures.drivers]) {
    const claims = decodeJwtPayload(actor.token);
    const wantedRole = actor.role === 'driver' ? 'rider' : 'student';
    if (claims.aud !== context.projectId || claims.sub !== actor.uid ||
        claims.app_role !== wantedRole || claims.load_test !== true ||
        claims.load_test_run_id !== context.runId ||
        !Number.isSafeInteger(claims.exp) || claims.exp * 1000 < validThroughMs) {
      throw new Error(`Fixture token is stale or has invalid staging claims for ${actor.uid}.`);
    }
  }
  return { actorCount: fixtures.students.length + fixtures.drivers.length, validThroughMs };
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function command(commandName, args) {
  const result = spawnSync(commandName, args, { encoding: 'utf8', shell: process.platform === 'win32' });
  if (result.status !== 0) throw new Error(`${commandName} ${args.join(' ')} failed.`);
  return result.stdout.trim();
}

function serviceBlocks(text) {
  const starts = [...text.matchAll(/^  - name:\s*(\S+)\s*$/gm)];
  return starts.map((match, index) => ({
    name: match[1],
    text: text.slice(match.index, starts[index + 1]?.index ?? text.length),
  }));
}

function property(block, name) {
  return new RegExp(`^    ${name}:\\s*(.+?)\\s*$`, 'm').exec(block)?.[1] ?? null;
}

function environmentValue(block, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^      - key: ${escaped}\\s*\\r?\\n(?:        value: (.+?)\\s*$|        sync: false\\s*$)`, 'm')
    .exec(block);
  return match?.[1] ?? (match ? '<secret>' : null);
}

function compareManifests(stagingText, productionText) {
  const staging = serviceBlocks(stagingText);
  const production = serviceBlocks(productionText);
  if (staging.length !== 2 || production.length !== 2) {
    throw new Error('Expected exactly one API and one worker in each Render manifest.');
  }
  const mismatches = [];
  const commonProperties = [
    'type', 'runtime', 'plan', 'region', 'rootDir', 'buildCommand',
    'startCommand', 'maxShutdownDelaySeconds', 'autoDeployTrigger',
  ];
  const operationalEnvironment = [
    'NODE_ENV', 'LOG_LEVEL', 'PERMANENT_FUNDING_PROCESSING_MODE',
    'PFA_AUTO_CREDIT_MAX_NGN', 'PFA_PROVIDER_REQUESTS_PER_MINUTE',
    'PFA_PROVISIONING_FOREGROUND_DEADLINE_MS',
    'PFA_PROVISIONING_RECONCILIATION_DEADLINE_MS', 'PFA_PROVISIONING_RESUME_AFTER_MS',
    'PFA_ACTIVATION_PROVIDER_TIMEOUT_MS', 'PFA_ACTIVATION_REQUEST_BUDGET_MS',
    'FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES', 'WITHDRAWAL_PROVIDER_TRANSPORT',
    'PAYOUT_GATEWAY_HMAC_KEY_ID', 'FCM_MAX_DEVICES_PER_USER',
    'WALLET_RECONCILE_INTERVAL_MS', 'FUNDING_RECONCILE_INTERVAL_MS',
    'PFA_RECONCILE_INTERVAL_MS', 'WALLET_RECONCILE_BATCH_SIZE',
    'WALLET_RECONCILE_CONCURRENCY', 'WITHDRAWAL_JOB_RUNNER_ENABLED',
  ];
  for (let index = 0; index < staging.length; index += 1) {
    for (const name of commonProperties) {
      const left = property(staging[index].text, name);
      const right = property(production[index].text, name);
      if (left !== right) mismatches.push(`${staging[index].name}/${name}: ${left} != ${right}`);
    }
    for (const key of operationalEnvironment) {
      const left = environmentValue(staging[index].text, key);
      const right = environmentValue(production[index].text, key);
      if (left !== right) mismatches.push(`${staging[index].name}/${key}: ${left} != ${right}`);
    }
  }
  return mismatches;
}

async function main() {
  const { values } = parseArgs({ options: {
    profile: { type: 'string' },
    fixtures: { type: 'string' },
    expected: { type: 'string' },
    output: { type: 'string' },
  } });
  if (!values.profile || !values.fixtures || !values.expected) {
    throw new Error('--profile, --fixtures, and --expected are required.');
  }
  const context = assertStagingEnvironment(process.env);
  const [profileResult, fixtureText, expectedText, stagingRender, productionRender,
    firebaseConfig, firestoreRules, firestoreIndexes] = await Promise.all([
    readProfile(values.profile),
    readFile(values.fixtures, 'utf8'),
    readFile(values.expected, 'utf8'),
    readFile(path.resolve(__dirname, '../../render.staging.yaml'), 'utf8'),
    readFile(path.resolve(__dirname, '../../render.production.yaml'), 'utf8'),
    readFile(path.resolve(__dirname, '../../firebase.json'), 'utf8'),
    readFile(path.resolve(__dirname, '../../firestore.rules'), 'utf8'),
    readFile(path.resolve(__dirname, '../../firestore.indexes.json'), 'utf8'),
  ]);
  if (process.env.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileResult.sha256) {
    throw new Error('Profile hash confirmation does not match the selected profile.');
  }
  const fixtures = JSON.parse(fixtureText.replace(/^\uFEFF/, ''));
  const validated = validateFixtureManifest({
    fixtures,
    profile: profileResult.profile,
    context,
    profileSha256: profileResult.sha256,
  });
  const tokenValidation = validateActorTokens({
    fixtures,
    profile: profileResult.profile,
    context,
  });
  const expected = JSON.parse(expectedText.replace(/^\uFEFF/, ''));
  if (expected.projectId !== context.projectId || expected.runId !== context.runId ||
      expected.releaseSha !== context.releaseSha ||
      expected.profileSha256 !== profileResult.sha256 ||
      expected.payments?.length !== validated.expected.length) {
    throw new Error('Expected-payment manifest does not match the validated fixture assignment.');
  }
  const headSha = command('git', ['rev-parse', 'HEAD']).toLowerCase();
  if (!headSha.startsWith(context.releaseSha) && !context.releaseSha.startsWith(headSha)) {
    throw new Error(`Checked-out Git SHA ${headSha} is not the confirmed release ${context.releaseSha}.`);
  }
  const manifestMismatches = compareManifests(stagingRender, productionRender);
  if (manifestMismatches.length) {
    throw new Error(`Render staging/production capacity differs:\n${manifestMismatches.join('\n')}`);
  }
  const healthStartedAt = Date.now();
  const healthResponse = await fetch(`${context.apiBaseUrl}/health/deep`, {
    headers: { 'X-Request-Id': `load-preflight-${context.runId}` },
  });
  const health = await healthResponse.json();
  if (!healthResponse.ok || health.ok !== true || health.status !== 'ok') {
    throw new Error('Staging deep health is degraded; the run must not start.');
  }
  const report = {
    schemaVersion: 1,
    passed: true,
    checkedAt: new Date().toISOString(),
    runId: context.runId,
    releaseSha: context.releaseSha,
    checkedOutGitSha: headSha,
    projectId: context.projectId,
    apiBaseUrl: context.apiBaseUrl,
    profileSha256: profileResult.sha256,
    fixtureManifestSha256: sha256(fixtureText),
    expectedManifestSha256: sha256(expectedText),
    expectedPayments: validated.expected.length,
    tokenValidation,
    generator: {
      platform: process.platform,
      architecture: process.arch,
      node: process.version,
      k6: command('k6', ['version']),
    },
    repositoryConfig: {
      renderStagingSha256: sha256(stagingRender),
      renderProductionSha256: sha256(productionRender),
      firebaseConfigSha256: sha256(firebaseConfig),
      firestoreRulesSha256: sha256(firestoreRules),
      firestoreIndexesSha256: sha256(firestoreIndexes),
      renderCapacityParity: true,
    },
    deepHealth: health,
    deepHealthRoundTripMs: Date.now() - healthStartedAt,
  };
  const output = path.resolve(values.output ??
    path.join(__dirname, '../../load-tests/results', `${context.runId}-qr-payment-preflight.json`));
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { compareManifests, decodeJwtPayload, validateActorTokens };
