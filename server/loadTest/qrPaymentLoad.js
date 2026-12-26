const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const {
  QR_PAYMENT_PRICING_POLICY_VERSION,
  QR_PAYMENT_SERVICE_CHARGE_NGN,
} = require('../qrPaymentPricing');

const STAGING_PROJECT_ID = 'uniride-staging';
const STAGING_API_BASE_URL = 'https://uniride-api-staging.onrender.com';
const RUN_ID_PATTERN = /^[a-z0-9]{1,20}$/;
const RELEASE_SHA_PATTERN = /^[a-f0-9]{7,40}$/;
const PAYMENT_LIMIT_PER_ACTOR_PER_MINUTE = 10;

function requireInteger(value, name, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}.`);
  }
  return value;
}

function requireIntegerArray(value, name, { minimum, maximum }) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${name} must be a non-empty array.`);
  }
  const seen = new Set();
  return value.map((item) => {
    requireInteger(item, `${name} item`, minimum, maximum);
    if (seen.has(item)) throw new Error(`${name} must not contain duplicates.`);
    seen.add(item);
    return item;
  });
}

function parseDurationSeconds(value, name) {
  if (Number.isSafeInteger(value)) return requireInteger(value, name, 1, 86400);
  const match = /^(\d+)(s|m|h)$/.exec(String(value ?? '').trim());
  if (!match) throw new Error(`${name} must be seconds or a duration such as 30m.`);
  const unit = { s: 1, m: 60, h: 3600 }[match[2]];
  return requireInteger(Number(match[1]) * unit, name, 1, 86400);
}

function validateProfile(input) {
  if (input?.schemaVersion !== 1) throw new Error('Unsupported QR load profile schemaVersion.');
  if (!['characterization', 'certification'].includes(input.mode)) {
    throw new Error('mode must be characterization or certification.');
  }
  const profile = {
    ...input,
    paymentAmountsNgn: requireIntegerArray(input.paymentAmountsNgn, 'paymentAmountsNgn', {
      minimum: 50, maximum: 5000,
    }),
    hotDriverConcurrentUsers: requireIntegerArray(
      input.hotDriverConcurrentUsers,
      'hotDriverConcurrentUsers',
      { minimum: 1, maximum: 500 }
    ),
    distributedUsersPerDriver: requireIntegerArray(
      input.distributedUsersPerDriver,
      'distributedUsersPerDriver',
      { minimum: 1, maximum: 100 }
    ),
    steadyDurationSeconds: parseDurationSeconds(input.steadyDurationSeconds, 'steadyDurationSeconds'),
    warmupDurationSeconds: parseDurationSeconds(input.warmupDurationSeconds, 'warmupDurationSeconds'),
  };
  if (profile.serviceChargeNgn !== QR_PAYMENT_SERVICE_CHARGE_NGN ||
      profile.pricingPolicyVersion !== QR_PAYMENT_PRICING_POLICY_VERSION) {
    throw new Error('The QR load profile must match the server-authoritative pricing policy.');
  }
  for (const [name, minimum, maximum] of [
    ['serviceChargeNgn', 0, 1000],
    ['driverCount', 1, 500],
    ['minimumStudents', 1, 5000],
    ['observedDriverCount', 1, profile.driverCount],
    ['smokeIterations', 1, 100],
    ['warmupRatePerSecond', 1, 1000],
    ['steadyRatePerSecond', 1, 1000],
    ['phaseGapSeconds', 10, 3600],
    ['burstRendezvousDelayMs', 250, 10000],
    ['requestTimeoutSeconds', 1, 120],
    ['cooldownSeconds', 10, 600],
    ['burstStartSkewP95Ms', 1, 5000],
    ['burstStartSkewMaxMs', profile.burstStartSkewP95Ms, 10000],
    ['openingBalanceNgn', 1, 20000],
    ['balanceSafetyReserveNgn', 0, 10000],
    ['formalRuns', 1, 10],
  ]) requireInteger(profile[name], name, minimum, maximum);
  const largestWave = profile.driverCount * Math.max(...profile.distributedUsersPerDriver);
  let maximumContinuousRate = Math.max(
    profile.warmupRatePerSecond,
    profile.steadyRatePerSecond
  );
  if (profile.reliability != null) {
    if (typeof profile.reliability !== 'object' || Array.isArray(profile.reliability)) {
      throw new Error('reliability must be an object.');
    }
    for (const [name, minimum, maximum] of [
      ['lostResponseCases', 1, 100],
      ['timeoutCases', 1, 100],
      ['restartRatePerSecond', 1, 100],
      ['restartDurationSeconds', 10, 600],
      ['recoveryDeadlineSeconds', 10, 300],
      ['forcedClientTimeoutMs', 1, 1000],
    ]) requireInteger(profile.reliability[name], `reliability.${name}`, minimum, maximum);
    maximumContinuousRate = Math.max(
      maximumContinuousRate,
      profile.reliability.restartRatePerSecond
    );
  }
  const actorPoolForRateLimit = Math.ceil(
    maximumContinuousRate * 60 / PAYMENT_LIMIT_PER_ACTOR_PER_MINUTE
  );
  const minimumActorPool = profile.reliability == null
    ? Math.max(520, largestWave, actorPoolForRateLimit)
    : Math.max(largestWave, actorPoolForRateLimit);
  if (profile.minimumStudents < minimumActorPool) {
    throw new Error(`minimumStudents must be at least ${minimumActorPool}.`);
  }
  const largestDebit = Math.max(...profile.paymentAmountsNgn) + profile.serviceChargeNgn;
  const cleanPaymentSlotsPerActor = phaseDefinitions(profile).reduce(
    (total, phase) => total + Math.ceil(phase.count / profile.minimumStudents),
    0
  );
  let requiredOpeningBalance = cleanPaymentSlotsPerActor * largestDebit +
    profile.balanceSafetyReserveNgn;
  if (profile.reliability != null) {
    const largestReliabilityGroup = Math.max(
      profile.reliability.lostResponseCases,
      profile.reliability.timeoutCases,
      profile.reliability.restartRatePerSecond * profile.reliability.restartDurationSeconds
    );
    requiredOpeningBalance = Math.max(
      requiredOpeningBalance,
      Math.ceil(largestReliabilityGroup / profile.minimumStudents) * largestDebit +
        profile.balanceSafetyReserveNgn
    );
  }
  if (profile.openingBalanceNgn < requiredOpeningBalance) {
    throw new Error(
      `openingBalanceNgn must be at least ${requiredOpeningBalance} for the configured workload and reserve.`
    );
  }
  if (profile.reliability == null && profile.driverCount < 50) {
    throw new Error('A clean QR load profile requires at least 50 drivers.');
  }
  if (profile.mode === 'certification') {
    if (!profile.latencyThresholds) throw new Error('Certification mode requires latencyThresholds.');
    requireInteger(profile.latencyThresholds.apiReceiptP95Ms, 'apiReceiptP95Ms', 1, 120000);
    requireInteger(profile.latencyThresholds.apiReceiptP99Ms, 'apiReceiptP99Ms', 1, 120000);
    if (profile.latencyThresholds.apiReceiptP99Ms < profile.latencyThresholds.apiReceiptP95Ms) {
      throw new Error('apiReceiptP99Ms must be at least apiReceiptP95Ms.');
    }
  }
  return profile;
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

async function readProfile(path) {
  const text = await readFile(path, 'utf8');
  return { profile: validateProfile(JSON.parse(text.replace(/^\uFEFF/, ''))), text, sha256: sha256(text) };
}

function assertStagingEnvironment(env = process.env, { requireApi = true } = {}) {
  if (String(env.LOAD_TEST_TARGET_ENV ?? '').trim() !== 'staging') {
    throw new Error('LOAD_TEST_TARGET_ENV must be exactly staging.');
  }
  const projectId = String(env.GCLOUD_PROJECT ?? env.LOAD_TEST_FIREBASE_PROJECT_ID ?? '').trim();
  if (projectId !== STAGING_PROJECT_ID || env.LOAD_TEST_CONFIRM_PROJECT !== projectId) {
    throw new Error(`The load test is restricted to confirmed ${STAGING_PROJECT_ID}.`);
  }
  const apiBaseUrl = String(env.API_BASE_URL ?? '').trim().replace(/\/$/, '');
  if (requireApi &&
      (apiBaseUrl !== STAGING_API_BASE_URL || env.LOAD_TEST_CONFIRM_API_BASE_URL !== apiBaseUrl)) {
    throw new Error(`The load test is restricted to ${STAGING_API_BASE_URL}.`);
  }
  const runId = String(env.LOAD_TEST_RUN_ID ?? '').trim();
  const releaseSha = String(env.LOAD_TEST_RELEASE_SHA ?? '').trim().toLowerCase();
  if (!RUN_ID_PATTERN.test(runId)) throw new Error('LOAD_TEST_RUN_ID must be 1-20 lowercase letters or numbers.');
  if (!RELEASE_SHA_PATTERN.test(releaseSha)) throw new Error('LOAD_TEST_RELEASE_SHA must be a 7-40 character Git SHA.');
  return { projectId, apiBaseUrl, runId, releaseSha };
}

function phaseDefinitions(profile) {
  return [
    { name: 'smoke', kind: 'smoke', count: profile.smokeIterations, actorOffset: 0, measured: false },
    {
      name: 'warmup', kind: 'distributed',
      count: profile.warmupRatePerSecond * profile.warmupDurationSeconds,
      perDriver: 1, actorOffset: 20, measured: false,
    },
    ...profile.hotDriverConcurrentUsers.map((count, index) => ({
      name: `hot_${count}`, kind: 'hot', count, perDriver: count,
      actorOffset: 100 + profile.hotDriverConcurrentUsers.slice(0, index)
        .reduce((total, value) => total + value, 0), measured: true,
    })),
    ...profile.distributedUsersPerDriver.map((perDriver) => ({
      name: `distributed_${perDriver}`, kind: 'distributed',
      count: profile.driverCount * perDriver, perDriver, actorOffset: 0, measured: true,
    })),
    {
      name: 'steady', kind: 'steady',
      count: profile.steadyRatePerSecond * profile.steadyDurationSeconds,
      perDriver: 1, actorOffset: 0, measured: true,
    },
  ];
}

function expectedPaymentCount(profile) {
  return phaseDefinitions(profile).reduce((total, phase) => total + phase.count, 0);
}

function plannedRunDurationSeconds(profile) {
  const measuredBurstCount = profile.hotDriverConcurrentUsers.length +
    profile.distributedUsersPerDriver.length;
  return 30 + profile.warmupDurationSeconds + profile.phaseGapSeconds +
    measuredBurstCount * (profile.requestTimeoutSeconds + 15 + profile.phaseGapSeconds) +
    profile.steadyDurationSeconds + profile.requestTimeoutSeconds + 10 +
    profile.cooldownSeconds;
}

function actorForPayment({ phase, sequence, fixtures, profile }) {
  let driverIndex;
  if (phase.kind === 'hot' || phase.kind === 'smoke') driverIndex = 0;
  else if (phase.name.startsWith('distributed_')) driverIndex = Math.floor(sequence / phase.perDriver);
  else driverIndex = sequence % profile.driverCount;
  const studentIndex = (phase.actorOffset + sequence) % fixtures.students.length;
  return { studentIndex, driverIndex };
}

function buildExpectedPayments({ profile, fixtures, runId }) {
  const records = [];
  for (const phase of phaseDefinitions(profile)) {
    for (let sequence = 0; sequence < phase.count; sequence += 1) {
      const { studentIndex, driverIndex } = actorForPayment({ phase, sequence, fixtures, profile });
      const student = fixtures.students[studentIndex];
      const driver = fixtures.drivers[driverIndex];
      const amount = profile.paymentAmountsNgn[sequence % profile.paymentAmountsNgn.length];
      records.push({
        clientRequestId: `lt_${runId}_${phase.name}_${sequence}`,
        requestId: `lt-${runId}-${phase.name}-${sequence}`,
        phase: phase.name,
        measured: phase.measured,
        sequence,
        studentId: student.uid,
        studentDisplayName: student.displayName,
        driverId: driver.uid,
        driverDisplayName: driver.displayName,
        amount,
        serviceChargeAmount: profile.serviceChargeNgn,
        commissionAmount: 0,
        totalPlatformFeeAmount: profile.serviceChargeNgn,
        pricingPolicyVersion: profile.pricingPolicyVersion,
        walletDebitAmount: amount + profile.serviceChargeNgn,
        driverAmount: amount,
        expectedStatus: 'successful',
      });
    }
  }
  return records;
}

function requiredOpeningBalances(records) {
  const totals = new Map();
  for (const record of records) {
    totals.set(record.studentId, (totals.get(record.studentId) ?? 0) + record.walletDebitAmount);
  }
  return totals;
}

function validateFixtureManifest({ fixtures, profile, context, profileSha256 }) {
  if (fixtures?.schemaVersion !== 2 || fixtures.projectId !== context.projectId ||
      fixtures.runId !== context.runId || fixtures.releaseSha !== context.releaseSha ||
      fixtures.profileSha256 !== profileSha256) {
    throw new Error('Fixture manifest does not match the confirmed run.');
  }
  if (!Array.isArray(fixtures.students) || fixtures.students.length < profile.minimumStudents ||
      !Array.isArray(fixtures.drivers) || fixtures.drivers.length < profile.driverCount) {
    throw new Error('Fixture manifest does not contain enough students or drivers.');
  }
  const seen = new Set();
  for (const [role, actors] of [['student', fixtures.students], ['driver', fixtures.drivers]]) {
    for (const actor of actors) {
      if (!actor.uid?.startsWith(`loadtest_${context.runId}_`) || actor.role !== role ||
          typeof actor.token !== 'string' || actor.token.length < 20 ||
          typeof actor.displayName !== 'string' || !actor.displayName.trim() ||
          typeof actor.email !== 'string' || !actor.email.includes('@') ||
          typeof actor.password !== 'string' || actor.password.length < 12 ||
          !/^\d{4}$/.test(actor.pin ?? '') || seen.has(actor.uid) ||
          !Number.isSafeInteger(actor.openingBalanceNgn) || actor.openingBalanceNgn < 0 ||
          !Number.isSafeInteger(actor.openingPendingWithdrawalNgn) ||
          actor.openingPendingWithdrawalNgn < 0 ||
          !Number.isSafeInteger(actor.openingFractionalKobo) ||
          actor.openingFractionalKobo < 0 || actor.openingFractionalKobo > 99 ||
          !Number.isSafeInteger(actor.openingWalletVersion) || actor.openingWalletVersion < 0 ||
          !Number.isSafeInteger(actor.openingTotalSpentNgn) || actor.openingTotalSpentNgn < 0 ||
          !Number.isSafeInteger(actor.openingTotalReceivedNgn) ||
          actor.openingTotalReceivedNgn < 0) {
        throw new Error(`Invalid or duplicate ${role} fixture.`);
      }
      seen.add(actor.uid);
    }
  }
  const expected = buildExpectedPayments({ profile, fixtures, runId: context.runId });
  const required = requiredOpeningBalances(expected);
  for (const actor of fixtures.students) {
    if (actor.openingBalanceNgn < (required.get(actor.uid) ?? 0)) {
      throw new Error(`${actor.uid} does not have enough opening balance for its assigned payments.`);
    }
  }
  return { expected, required };
}

module.exports = {
  RELEASE_SHA_PATTERN,
  RUN_ID_PATTERN,
  STAGING_API_BASE_URL,
  STAGING_PROJECT_ID,
  actorForPayment,
  assertStagingEnvironment,
  buildExpectedPayments,
  expectedPaymentCount,
  plannedRunDurationSeconds,
  phaseDefinitions,
  readProfile,
  requiredOpeningBalances,
  sha256,
  validateFixtureManifest,
  validateProfile,
};
