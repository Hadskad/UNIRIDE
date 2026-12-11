const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');

const {
  QR_PAYMENT_PRICING_POLICY_VERSION,
  QR_PAYMENT_SERVICE_CHARGE_NGN,
} = require('../qrPaymentPricing');
const {
  STAGING_API_BASE_URL,
  STAGING_PROJECT_ID,
} = require('./qrPaymentLoad');

const CAMPAIGN_ID_PATTERN = /^[a-z0-9]{1,20}$/;
const FIXTURE_POOL_ID_PATTERN = /^[a-z0-9]{1,20}$/;
const FULL_SHA_PATTERN = /^[a-f0-9]{40}$/;
const CELL_ID_PATTERN = /^i[123]-(?:laptop-single|laptop-cloud-split)-(?:cold|warm)-u(?:300|500)-r[1-9][0-9]*$/;
const CELL_SEQUENCE_STRIDE = 1000;

function integer(value, name, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}.`);
  }
  return value;
}

function number(value, name, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isFinite(value) ||
      value < minimum || value > maximum) {
    throw new Error(`${name} must be a number from ${minimum} to ${maximum}.`);
  }
  return value;
}

function uniqueArray(value, name, allowed = null) {
  if (!Array.isArray(value) || value.length === 0 || new Set(value).size !== value.length) {
    throw new Error(`${name} must be a non-empty array without duplicates.`);
  }
  if (allowed && value.some((item) => !allowed.includes(item))) {
    throw new Error(`${name} contains an unsupported value.`);
  }
  return value.slice();
}

function validateProfile(input) {
  if (input?.schemaVersion !== 1 || input.profileName !== 'staging-payment-admission-ab-v1') {
    throw new Error('Unsupported payment-admission A/B profile identity.');
  }
  if (input.fixturePoolId == null || !FIXTURE_POOL_ID_PATTERN.test(input.fixturePoolId)) {
    throw new Error('fixturePoolId must be 1-20 lowercase letters or numbers.');
  }
  if (input.stagingProjectId !== STAGING_PROJECT_ID ||
      input.stagingBaseUrl !== STAGING_API_BASE_URL) {
    throw new Error('The A/B profile must target only the frozen staging project and URL.');
  }
  for (const [name, minimum, maximum] of [
    ['driverCount', 50, 50],
    ['studentCount', 520, 5000],
    ['observedDriverCount', 50, 50],
    ['repetitions', 1, 10],
    ['paymentAmountNgn', 50, 5000],
    ['serviceChargeNgn', 0, 1000],
    ['requestTimeoutSeconds', 1, 120],
    ['rendezvousLeadSeconds', 10, 300],
    ['generatorStartupBufferSeconds', 5, 120],
    ['warmupSpreadSeconds', 1, 120],
    ['warmupSettleSeconds', 0, 60],
    ['interCellCooldownSeconds', 10, 600],
    ['deepHealthConsecutivePasses', 1, 10],
    ['clockOffsetMaxMs', 1, 1000],
    ['burstStartSkewP95Ms', 1, 5000],
    ['burstStartSkewMaxMs', 1, 10000],
    ['balanceSafetyReserveNgn', 0, 10000],
    ['maximumTargetBalanceNgn', 1, 20000],
    ['replacementExecutionsPerCell', 0, 1],
  ]) integer(input[name], name, minimum, maximum);
  if (input.serviceChargeNgn !== QR_PAYMENT_SERVICE_CHARGE_NGN ||
      input.pricingPolicyVersion !== QR_PAYMENT_PRICING_POLICY_VERSION) {
    throw new Error('The A/B profile must match the server-authoritative pricing policy.');
  }
  if (input.rendezvousLeadSeconds < input.warmupSpreadSeconds + input.warmupSettleSeconds) {
    throw new Error('rendezvousLeadSeconds must cover warmup spread and settle time.');
  }
  if (input.burstStartSkewMaxMs < input.burstStartSkewP95Ms) {
    throw new Error('burstStartSkewMaxMs must be at least burstStartSkewP95Ms.');
  }
  number(input.warmConnectionReuseMinimumRate,
    'warmConnectionReuseMinimumRate', 0.9, 1);
  uniqueArray(input.connectionModes, 'connectionModes', ['cold', 'warm']);
  uniqueArray(input.topologies, 'topologies', ['laptop-single', 'laptop-cloud-split']);
  const stages = uniqueArray(input.apiInstanceStages, 'apiInstanceStages');
  for (const stage of stages) integer(stage, 'apiInstanceStages item', 1, 3);
  if (stages.join(',') !== '1,2,3' || input.conditionalApiInstanceStage !== 3) {
    throw new Error('apiInstanceStages must be [1,2,3] with stage 3 conditional.');
  }
  const levels = uniqueArray(input.transportConcurrencyLevels, 'transportConcurrencyLevels');
  let previous = 0;
  for (const level of levels) {
    integer(level, 'transportConcurrencyLevels item', 1, 5000);
    if (level <= previous) throw new Error('transportConcurrencyLevels must increase strictly.');
    previous = level;
  }
  if (!levels.includes(300) || !levels.includes(500)) {
    throw new Error('transportConcurrencyLevels must include 300 and 500.');
  }
  if (!Array.isArray(input.loads) || input.loads.length !== 2) {
    throw new Error('loads must contain exactly the 300 and 500 payment waves.');
  }
  const expectedLoads = [
    { phase: 'distributed_6', usersPerDriver: 6, totalUsers: 300 },
    { phase: 'distributed_10', usersPerDriver: 10, totalUsers: 500 },
  ];
  for (let index = 0; index < expectedLoads.length; index += 1) {
    const actual = input.loads[index];
    const wanted = expectedLoads[index];
    if (actual?.phase !== wanted.phase || actual?.usersPerDriver !== wanted.usersPerDriver ||
        actual?.totalUsers !== wanted.totalUsers ||
        actual.totalUsers !== input.driverCount * actual.usersPerDriver) {
      throw new Error('loads must be distributed_6=300 followed by distributed_10=500.');
    }
  }
  const profile = {
    ...input,
    loads: input.loads.map((item) => ({ ...item })),
    connectionModes: input.connectionModes.slice(),
    topologies: input.topologies.slice(),
    apiInstanceStages: stages,
    transportConcurrencyLevels: levels,
  };
  const maximumRequired = Math.max(...requiredBalancesForCampaign({
    profile,
    cells: buildCells(profile),
  }).values());
  if (maximumRequired > profile.maximumTargetBalanceNgn) {
    throw new Error(
      `maximumTargetBalanceNgn must be at least ${maximumRequired} for the full matrix.`
    );
  }
  return profile;
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

async function readProfile(profilePath) {
  const text = await readFile(profilePath, 'utf8');
  return {
    profile: validateProfile(JSON.parse(text.replace(/^\uFEFF/, ''))),
    text,
    sha256: sha256(text),
  };
}

function validateCampaignId(value) {
  const campaignId = String(value ?? '').trim();
  if (!CAMPAIGN_ID_PATTERN.test(campaignId)) {
    throw new Error('campaignId must be 1-20 lowercase letters or numbers.');
  }
  return campaignId;
}

function assertStagingCampaignEnvironment(env = process.env) {
  const campaignId = validateCampaignId(env.LOAD_TEST_RUN_ID);
  const releaseSha = String(env.LOAD_TEST_RELEASE_SHA ?? '').trim().toLowerCase();
  const projectId = String(env.GCLOUD_PROJECT ?? env.LOAD_TEST_FIREBASE_PROJECT_ID ?? '').trim();
  const apiBaseUrl = String(env.API_BASE_URL ?? '').trim().replace(/\/$/, '');
  if (env.LOAD_TEST_TARGET_ENV !== 'staging' ||
      env.LOAD_TEST_CONFIRM_RELEASE_ENV !== 'staging' ||
      (env.RELEASE_ENV != null && env.RELEASE_ENV !== 'staging') ||
      projectId !== STAGING_PROJECT_ID ||
      env.LOAD_TEST_CONFIRM_PROJECT !== projectId || apiBaseUrl !== STAGING_API_BASE_URL ||
      env.LOAD_TEST_CONFIRM_API_BASE_URL !== apiBaseUrl) {
    throw new Error('The payment-admission A/B campaign is restricted to confirmed staging.');
  }
  if (!FULL_SHA_PATTERN.test(releaseSha)) {
    throw new Error('LOAD_TEST_RELEASE_SHA must be the full 40-character staging SHA.');
  }
  return { campaignId, runId: campaignId, releaseSha, projectId, apiBaseUrl };
}

function buildCells(profile) {
  const cells = [];
  let ordinal = 0;
  for (const apiInstances of profile.apiInstanceStages) {
    for (const topology of profile.topologies) {
      for (const mode of profile.connectionModes) {
        for (const load of profile.loads) {
          for (let repetition = 1; repetition <= profile.repetitions; repetition += 1) {
            cells.push({
              ordinal,
              cellId: `i${apiInstances}-${topology}-${mode}-u${load.totalUsers}-r${repetition}`,
              apiInstances,
              conditional: apiInstances === profile.conditionalApiInstanceStage,
              topology,
              mode,
              phase: load.phase,
              usersPerDriver: load.usersPerDriver,
              totalUsers: load.totalUsers,
              repetition,
            });
            ordinal += 1;
          }
        }
      }
    }
  }
  if (cells.some((cell) => !CELL_ID_PATTERN.test(cell.cellId))) {
    throw new Error('Generated an invalid cell ID.');
  }
  return cells;
}

function orderCellsForCampaign(profile, campaignId) {
  validateCampaignId(campaignId);
  const cells = buildCells(profile);
  const seed = sha256(`${campaignId}:${profile.profileName}`);
  const ordered = [];
  for (const apiInstances of profile.apiInstanceStages) {
    for (let repetition = 1; repetition <= profile.repetitions; repetition += 1) {
      const group = cells.filter((cell) =>
        cell.apiInstances === apiInstances && cell.repetition === repetition);
      group.sort((left, right) => {
        const leftHash = sha256(`${seed}:${left.topology}:${left.mode}:${left.totalUsers}`);
        const rightHash = sha256(`${seed}:${right.topology}:${right.mode}:${right.totalUsers}`);
        return leftHash.localeCompare(rightHash);
      });
      if (repetition % 2 === 0) group.reverse();
      ordered.push(...group);
    }
  }
  return { seed, cells: ordered };
}

function assignedGenerator({ topology, usersPerDriver, localSequence }) {
  if (topology === 'laptop-single') return 0;
  if (topology !== 'laptop-cloud-split') throw new Error('Unsupported topology.');
  return (localSequence % usersPerDriver) % 2;
}

function buildCellPayments({ profile, fixtures, campaignId, cell, execution = 1 }) {
  validateCampaignId(campaignId);
  if (!CELL_ID_PATTERN.test(cell?.cellId ?? '')) throw new Error('Invalid cell.');
  integer(execution, 'execution', 1, 1 + profile.replacementExecutionsPerCell);
  if (!Array.isArray(fixtures?.students) || fixtures.students.length < profile.studentCount ||
      !Array.isArray(fixtures?.drivers) || fixtures.drivers.length < profile.driverCount) {
    throw new Error('Fixture pool does not have enough actors.');
  }
  const payments = [];
  for (let localSequence = 0; localSequence < cell.totalUsers; localSequence += 1) {
    const driverIndex = Math.floor(localSequence / cell.usersPerDriver);
    const studentIndex = localSequence;
    const replacementOffset = (execution - 1) * 500;
    const globalSequence = cell.ordinal * CELL_SEQUENCE_STRIDE + replacementOffset + localSequence;
    const sequenceId = String(globalSequence).padStart(6, '0');
    const student = fixtures.students[studentIndex];
    const driver = fixtures.drivers[driverIndex];
    payments.push({
      clientRequestId: `lt_${campaignId}_${cell.phase}_${sequenceId}`,
      requestId: `lt-${campaignId}-${cell.phase}-${sequenceId}`,
      phase: cell.phase,
      cellId: cell.cellId,
      cellOrdinal: cell.ordinal,
      localSequence,
      globalSequence,
      execution,
      generatorIndex: assignedGenerator({
        topology: cell.topology,
        usersPerDriver: cell.usersPerDriver,
        localSequence,
      }),
      studentIndex,
      studentId: student.uid,
      studentDisplayName: student.displayName,
      driverIndex,
      driverId: driver.uid,
      driverDisplayName: driver.displayName,
      amount: profile.paymentAmountNgn,
      driverAmount: profile.paymentAmountNgn,
      serviceChargeAmount: profile.serviceChargeNgn,
      walletDebitAmount: profile.paymentAmountNgn + profile.serviceChargeNgn,
      commissionAmount: 0,
      totalPlatformFeeAmount: profile.serviceChargeNgn,
      pricingPolicyVersion: profile.pricingPolicyVersion,
      expectedStatus: 'successful',
      measured: true,
    });
  }
  return payments;
}

function requiredBalancesForCampaign({ profile, cells }) {
  const totals = new Map(Array.from({ length: profile.studentCount }, (_, index) => [index, 0]));
  const copies = 1 + profile.replacementExecutionsPerCell;
  const debit = profile.paymentAmountNgn + profile.serviceChargeNgn;
  for (const cell of cells) {
    for (let sequence = 0; sequence < cell.totalUsers; sequence += 1) {
      totals.set(sequence, totals.get(sequence) + debit * copies);
    }
  }
  for (const [index, total] of totals) {
    totals.set(index, total + profile.balanceSafetyReserveNgn);
  }
  return totals;
}

function validateFixturePool({ fixtures, profile }) {
  if (fixtures?.schemaVersion !== 2 || fixtures.projectId !== STAGING_PROJECT_ID ||
      fixtures.apiBaseUrl !== STAGING_API_BASE_URL || fixtures.runId !== profile.fixturePoolId ||
      !Array.isArray(fixtures.students) || fixtures.students.length < profile.studentCount ||
      !Array.isArray(fixtures.drivers) || fixtures.drivers.length < profile.driverCount) {
    throw new Error('Existing fixture manifest does not match the confirmed staging fixture pool.');
  }
  const seen = new Set();
  for (const [role, actors, count] of [
    ['student', fixtures.students, profile.studentCount],
    ['driver', fixtures.drivers, profile.driverCount],
  ]) {
    for (const actor of actors.slice(0, count)) {
      if (actor.role !== role || !actor.uid?.startsWith(`loadtest_${profile.fixturePoolId}_`) ||
          typeof actor.email !== 'string' || !actor.email.includes('@') ||
          typeof actor.password !== 'string' || actor.password.length < 12 ||
          !/^\d{4}$/.test(actor.pin ?? '') || !actor.displayName?.trim() || seen.has(actor.uid)) {
        throw new Error(`Invalid or duplicate ${role} in the reusable fixture pool.`);
      }
      seen.add(actor.uid);
    }
  }
  return {
    students: fixtures.students.slice(0, profile.studentCount),
    drivers: fixtures.drivers.slice(0, profile.driverCount),
  };
}

function shardPayments(payments, topology, generatorIndex) {
  const expectedGenerators = topology === 'laptop-single' ? 1 : 2;
  integer(generatorIndex, 'generatorIndex', 0, expectedGenerators - 1);
  return payments.filter((payment) => payment.generatorIndex === generatorIndex);
}

module.exports = {
  CAMPAIGN_ID_PATTERN,
  CELL_ID_PATTERN,
  CELL_SEQUENCE_STRIDE,
  FULL_SHA_PATTERN,
  assertStagingCampaignEnvironment,
  assignedGenerator,
  buildCellPayments,
  buildCells,
  orderCellsForCampaign,
  readProfile,
  requiredBalancesForCampaign,
  sha256,
  shardPayments,
  validateCampaignId,
  validateFixturePool,
  validateProfile,
};
