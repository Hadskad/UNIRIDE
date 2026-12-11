const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');

const {
  assertStagingCampaignEnvironment,
  readProfile,
  sha256,
} = require('../server/loadTest/paymentAdmissionAb');

const API = 'https://api.render.com/v1';
const STAGING_SERVICE_NAME = 'uniride-api-staging';

function required(value, name) {
  const result = String(value ?? '').trim();
  if (!result) throw new Error(`${name} is required.`);
  return result;
}

function iso(value, name) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error(`${name} must be an ISO-8601 timestamp.`);
  return new Date(time).toISOString();
}

async function getJson(url, apiKey) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* reported below */ }
  if (!response.ok || body == null) {
    throw new Error(`Render read-only API request failed (${response.status}) for ${new URL(url).pathname}.`);
  }
  return body;
}

async function listEvents({ serviceId, startTime, endTime, apiKey }) {
  const events = [];
  let cursor = null;
  for (let page = 0; page < 100; page += 1) {
    const url = new URL(`${API}/services/${encodeURIComponent(serviceId)}/events`);
    url.searchParams.set('startTime', startTime);
    url.searchParams.set('endTime', endTime);
    url.searchParams.set('limit', '100');
    if (cursor) url.searchParams.set('cursor', cursor);
    const rows = await getJson(url, apiKey);
    if (!Array.isArray(rows)) throw new Error('Render events response was invalid.');
    events.push(...rows.map((row) => row.event));
    const next = rows.at(-1)?.cursor;
    if (rows.length < 100 || !next || next === cursor) break;
    cursor = next;
  }
  return events;
}

async function listLogs({ ownerId, serviceId, startTime, endTime, apiKey, type }) {
  const logs = [];
  let nextStart = startTime;
  let nextEnd = endTime;
  for (let page = 0; page < 200; page += 1) {
    const url = new URL(`${API}/logs`);
    url.searchParams.set('ownerId', ownerId);
    url.searchParams.set('resource', serviceId);
    url.searchParams.set('startTime', nextStart);
    url.searchParams.set('endTime', nextEnd);
    url.searchParams.set('direction', 'forward');
    url.searchParams.set('limit', '100');
    url.searchParams.set('type', type);
    const body = await getJson(url, apiKey);
    if (!Array.isArray(body.logs)) throw new Error('Render logs response was invalid.');
    logs.push(...body.logs);
    if (!body.hasMore) break;
    if (!body.nextStartTime || !body.nextEndTime ||
        (body.nextStartTime === nextStart && body.nextEndTime === nextEnd)) {
      throw new Error('Render log pagination did not advance.');
    }
    nextStart = body.nextStartTime;
    nextEnd = body.nextEndTime;
  }
  return logs;
}

async function metric(name, { serviceId, startTime, endTime, apiKey, extra = {} }) {
  const url = new URL(`${API}/metrics/${name}`);
  url.searchParams.set('resource', serviceId);
  url.searchParams.set('startTime', startTime);
  url.searchParams.set('endTime', endTime);
  url.searchParams.set('resolutionSeconds', '30');
  for (const [key, values] of Object.entries(extra)) {
    for (const value of Array.isArray(values) ? values : [values]) url.searchParams.append(key, value);
  }
  return getJson(url, apiKey);
}

async function getLiveDeploy(serviceId, apiKey) {
  const url = new URL(`${API}/services/${encodeURIComponent(serviceId)}/deploys`);
  url.searchParams.append('status', 'live');
  url.searchParams.set('limit', '1');
  const rows = await getJson(url, apiKey);
  const deploy = Array.isArray(rows) ? rows[0]?.deploy : null;
  if (!deploy || deploy.status !== 'live') throw new Error('Render returned no live staging deploy.');
  return deploy;
}

function filterCampaignLogs(logs, campaignId, requestIds = []) {
  const needles = [
    ...requestIds,
    `lt-${campaignId}-`,
    `lt_${campaignId}_`,
    `ab-${campaignId}-`,
  ];
  return logs.filter((entry) => {
    const serialized = JSON.stringify(entry);
    return needles.some((needle) => serialized.includes(needle));
  });
}

function isPaymentRequestLog(entry) {
  return (entry?.labels ?? []).some((label) =>
    label?.name === 'path' && label?.value === '/wallet/pay-driver');
}

function metricEqualsThroughout(series, expected) {
  const values = (Array.isArray(series) ? series : [])
    .flatMap((row) => row?.values ?? [])
    .map((point) => Number(point?.value))
    .filter(Number.isFinite);
  return values.length > 0 && values.every((value) => value === expected);
}

function disruptiveEvents(events) {
  return events.filter((event) =>
    /deploy|restart|suspend|resume|scale|maintenance|crash|fail/i.test(String(event?.type ?? '')));
}

async function main() {
  const { values } = parseArgs({ options: {
    profile: {
      type: 'string',
      default: path.resolve(__dirname, 'payment-admission-ab-profile.json'),
    },
    expected: { type: 'string' },
    run: { type: 'string', multiple: true },
    'window-padding-seconds': { type: 'string', default: '5' },
    'expected-instances': { type: 'string' },
    output: { type: 'string' },
  } });
  if (!values.expected || !values.run?.length ||
      !values['expected-instances'] || !values.output) {
    throw new Error('--expected, at least one --run, --expected-instances, and --output are required.');
  }
  const context = assertStagingCampaignEnvironment(process.env);
  const profileResult = await readProfile(path.resolve(values.profile));
  if (process.env.LOAD_TEST_CONFIRM_PROFILE_SHA256 !== profileResult.sha256) {
    throw new Error('LOAD_TEST_CONFIRM_PROFILE_SHA256 must match the A/B profile.');
  }
  const expectedText = await readFile(path.resolve(values.expected), 'utf8');
  const expected = JSON.parse(expectedText.replace(/^\uFEFF/, ''));
  if (expected?.manifestType !== 'payment-admission-ab-expected-cell' ||
      expected.campaignId !== context.campaignId || expected.releaseSha !== context.releaseSha ||
      expected.profileSha256 !== profileResult.sha256 || !Array.isArray(expected.payments) ||
      expected.payments.length === 0) {
    throw new Error('Expected manifest does not match the confirmed Render evidence campaign.');
  }
  const wantedGeneratorCount = expected.cell?.topology === 'laptop-single' ? 1 : 2;
  if (values.run.length !== wantedGeneratorCount) {
    throw new Error(`The cell requires exactly ${wantedGeneratorCount} generator manifest(s).`);
  }
  const generatorIndexes = new Set();
  const generatorIds = new Set();
  const burstEpochs = new Set();
  const runManifests = [];
  for (const runPath of values.run) {
    const run = JSON.parse((await readFile(path.resolve(runPath), 'utf8')).replace(/^\uFEFF/, ''));
    const startedAtMs = Date.parse(run?.startedAt);
    const completedAtMs = Date.parse(run?.completedAt);
    if (run?.manifestType !== 'payment-admission-ab-generator-run' ||
        run.campaignId !== context.campaignId || run.releaseSha !== context.releaseSha ||
        run.profileSha256 !== profileResult.sha256 ||
        run.cell?.cellId !== expected.cell?.cellId ||
        run.execution !== (expected.execution ?? 1) ||
        !Number.isSafeInteger(run.generatorIndex) ||
        generatorIndexes.has(run.generatorIndex) ||
        typeof run.generatorId !== 'string' || !run.generatorId ||
        generatorIds.has(run.generatorId) ||
        !Number.isFinite(run.clockOffsetMs) ||
        Math.abs(run.clockOffsetMs) > profileResult.profile.clockOffsetMaxMs ||
        !Number.isFinite(startedAtMs) || !Number.isFinite(completedAtMs) ||
        completedAtMs < startedAtMs || !Number.isSafeInteger(run.burstEpochMs)) {
      throw new Error(`Generator manifest does not match the Render evidence cell: ${runPath}`);
    }
    generatorIndexes.add(run.generatorIndex);
    generatorIds.add(run.generatorId);
    burstEpochs.add(run.burstEpochMs);
    runManifests.push({
      generatorId: run.generatorId,
      clockOffsetMs: run.clockOffsetMs,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      referenceStartedAtMs: startedAtMs - run.clockOffsetMs,
      referenceCompletedAtMs: completedAtMs - run.clockOffsetMs,
    });
  }
  const completeGeneratorIndexes = Array.from({ length: wantedGeneratorCount }, (_, index) => index)
    .every((index) => generatorIndexes.has(index));
  if (!completeGeneratorIndexes || generatorIndexes.size !== wantedGeneratorCount ||
      burstEpochs.size !== 1) {
    throw new Error('Generator manifests do not prove one complete coordinated execution.');
  }
  const apiKey = required(process.env.RENDER_READ_API_KEY, 'RENDER_READ_API_KEY');
  const ownerId = required(process.env.RENDER_OWNER_ID, 'RENDER_OWNER_ID');
  const serviceId = required(process.env.RENDER_STAGING_SERVICE_ID, 'RENDER_STAGING_SERVICE_ID');
  if (!/^srv-[a-z0-9]+$/.test(serviceId) ||
      process.env.LOAD_TEST_CONFIRM_RENDER_SERVICE_ID !== serviceId) {
    throw new Error('Render staging service ID must be explicitly confirmed.');
  }
  const paddingSeconds = Number(values['window-padding-seconds']);
  if (!Number.isSafeInteger(paddingSeconds) || paddingSeconds < 0 || paddingSeconds > 30) {
    throw new Error('--window-padding-seconds must be an integer from 0 to 30.');
  }
  const startTime = new Date(
    Math.min(...runManifests.map((run) => run.referenceStartedAtMs)) - paddingSeconds * 1000
  ).toISOString();
  const endTime = new Date(
    Math.max(...runManifests.map((run) => run.referenceCompletedAtMs)) + paddingSeconds * 1000
  ).toISOString();
  const expectedInstances = Number(values['expected-instances']);
  if (![1, 2, 3].includes(expectedInstances)) throw new Error('--expected-instances must be 1, 2, or 3.');
  if (expected.cell?.apiInstances !== expectedInstances) {
    throw new Error('--expected-instances must match the immutable cell manifest.');
  }
  const serviceBody = await getJson(`${API}/services/${encodeURIComponent(serviceId)}`, apiKey);
  const service = serviceBody.service ?? serviceBody;
  const serviceUrl = String(service.serviceDetails?.url ?? '').replace(/\/$/, '');
  if (service.id !== serviceId || service.ownerId !== ownerId ||
      service.name !== STAGING_SERVICE_NAME || service.type !== 'web_service' ||
      serviceUrl !== context.apiBaseUrl || /production/i.test(service.name)) {
    throw new Error('Render service identity is not the confirmed staging API.');
  }
  const [liveDeploy, instances, instanceCount, cpu, memory, memoryLimit, httpRequests,
    httpLatency, events, appLogs, requestLogs] = await Promise.all([
    getLiveDeploy(serviceId, apiKey),
    getJson(`${API}/services/${encodeURIComponent(serviceId)}/instances`, apiKey),
    metric('instance-count', { serviceId, startTime, endTime, apiKey }),
    metric('cpu', { serviceId, startTime, endTime, apiKey, extra: { aggregationMethod: 'MAX' } }),
    metric('memory', { serviceId, startTime, endTime, apiKey, extra: { aggregationMethod: 'MAX' } }),
    metric('memory-limit', { serviceId, startTime, endTime, apiKey }),
    metric('http-requests', { serviceId, startTime, endTime, apiKey }),
    metric('http-latency', {
      serviceId, startTime, endTime, apiKey,
      extra: { path: '/wallet/pay-driver', quantile: ['0.5', '0.95', '0.99'] },
    }),
    listEvents({ serviceId, startTime, endTime, apiKey }),
    listLogs({ ownerId, serviceId, startTime, endTime, apiKey, type: 'app' }),
    listLogs({ ownerId, serviceId, startTime, endTime, apiKey, type: 'request' }),
  ]);
  const currentInstances = Array.isArray(instances) ? instances.length : null;
  const currentInstanceIds = Array.isArray(instances)
    ? instances.map((instance) => instance?.id).filter(Boolean).sort()
    : [];
  const currentInstanceIdentityValid = currentInstanceIds.length === expectedInstances &&
    new Set(currentInstanceIds).size === expectedInstances;
  const deployedCommit = String(liveDeploy.commit?.id ?? '').toLowerCase();
  const instanceCountStable = metricEqualsThroughout(instanceCount, expectedInstances);
  const disruptive = disruptiveEvents(events);
  const passed = currentInstances === expectedInstances && currentInstanceIdentityValid &&
    deployedCommit === context.releaseSha && instanceCountStable && disruptive.length === 0;
  const requestIds = expected.payments.flatMap((payment) =>
    [payment.clientRequestId, payment.requestId].filter(Boolean));
  const campaignAppLogs = filterCampaignLogs(appLogs, context.campaignId, requestIds);
  const campaignRequestLogs = filterCampaignLogs(
    requestLogs.filter(isPaymentRequestLog), context.campaignId, requestIds
  );
  const report = {
    schemaVersion: 1,
    manifestType: 'payment-admission-ab-render-evidence',
    campaignId: context.campaignId,
    cellId: expected.cell.cellId,
    execution: expected.execution ?? 1,
    releaseSha: context.releaseSha,
    profileSha256: profileResult.sha256,
    projectId: context.projectId,
    apiBaseUrl: context.apiBaseUrl,
    service: {
      id: service.id,
      name: service.name,
      ownerId: service.ownerId,
      type: service.type,
      region: service.serviceDetails?.region ?? service.region ?? null,
      url: serviceUrl,
      plan: service.serviceDetails?.plan ?? service.serviceDetails?.buildPlan ?? null,
    },
    window: { startTime, endTime, paddingSeconds, generators: runManifests },
    expectedInstances,
    currentInstances,
    currentInstanceIds,
    currentInstanceIdentityValid,
    expectedManifestSha256: sha256(expectedText),
    instanceCountStable,
    liveDeploy: {
      id: liveDeploy.id,
      status: liveDeploy.status,
      commitId: deployedCommit || null,
      startedAt: liveDeploy.startedAt ?? null,
      finishedAt: liveDeploy.finishedAt ?? null,
    },
    passed,
    instances,
    metrics: { instanceCount, cpu, memory, memoryLimit, httpRequests, httpLatency },
    events,
    disruptiveEvents: disruptive,
    logs: {
      application: campaignAppLogs,
      request: campaignRequestLogs,
      exactWindowUnfilteredCounts: { application: appLogs.length, request: requestLogs.length },
    },
    capturedAt: new Date().toISOString(),
  };
  await mkdir(path.dirname(path.resolve(values.output)), { recursive: true });
  await writeFile(values.output, `${JSON.stringify(report, null, 2)}\n`, {
    encoding: 'utf8', flag: 'wx',
  });
  process.stdout.write(`Render evidence: ${passed ? 'PASS' : 'FAIL'}; ` +
    `expected ${expectedInstances}, currently ${currentInstances}.\n`);
  if (!passed) process.exitCode = 2;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  filterCampaignLogs,
  disruptiveEvents,
  getJson,
  getLiveDeploy,
  iso,
  listEvents,
  listLogs,
  isPaymentRequestLog,
  metric,
  metricEqualsThroughout,
};
