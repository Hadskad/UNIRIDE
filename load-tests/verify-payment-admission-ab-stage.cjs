const { mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');

const { assertStagingCampaignEnvironment } = require('../server/loadTest/paymentAdmissionAb');
const { getJson, getLiveDeploy } = require('./capture-payment-admission-ab-render.cjs');

const RENDER_API = 'https://api.render.com/v1';
const STAGING_SERVICE_NAME = 'uniride-api-staging';

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function validateRenderIdentity({ service, serviceId, ownerId, apiBaseUrl }) {
  const serviceUrl = String(service?.serviceDetails?.url ?? '').replace(/\/$/, '');
  if (!/^srv-[a-z0-9]+$/.test(serviceId) || service?.id !== serviceId ||
      service?.ownerId !== ownerId || service?.name !== STAGING_SERVICE_NAME ||
      service?.type !== 'web_service' || serviceUrl !== apiBaseUrl ||
      /production/i.test(`${service?.name} ${serviceUrl}`)) {
    throw new Error('Render service is not the explicitly confirmed staging API.');
  }
  return serviceUrl;
}

async function deepHealth(apiBaseUrl, campaignId) {
  const response = await fetch(`${apiBaseUrl}/health?deep=1`, {
    headers: {
      Accept: 'application/json',
      'User-Agent': `UniRide-Payment-Admission-Stage-Check/${campaignId}`,
      'X-Request-Id': `ab-${campaignId}-stage-check`,
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.json().catch(() => null);
  return {
    status: response.status,
    body,
    passed: response.status === 200 && body?.ok === true && body?.status === 'ok' &&
      body?.service === 'wallet-api' && body?.releaseEnv === 'staging',
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    instances: { type: 'string' },
    samples: { type: 'string', default: '3' },
    'interval-seconds': { type: 'string', default: '30' },
    output: { type: 'string' },
  } });
  if (!values.instances || !values.output) {
    throw new Error('--instances and --output are required.');
  }
  const context = assertStagingCampaignEnvironment(process.env);
  const expectedInstances = Number(values.instances);
  const sampleCount = Number(values.samples);
  const intervalSeconds = Number(values['interval-seconds']);
  if (![1, 2, 3].includes(expectedInstances) || !Number.isSafeInteger(sampleCount) ||
      sampleCount < 1 || sampleCount > 10 || !Number.isFinite(intervalSeconds) ||
      intervalSeconds < 0 || intervalSeconds > 300) {
    throw new Error('Instance, sample, or interval value is outside its safe range.');
  }
  const apiKey = String(process.env.RENDER_READ_API_KEY ?? '').trim();
  const ownerId = String(process.env.RENDER_OWNER_ID ?? '').trim();
  const serviceId = String(process.env.RENDER_STAGING_SERVICE_ID ?? '').trim();
  if (!apiKey || !ownerId || process.env.LOAD_TEST_CONFIRM_RENDER_SERVICE_ID !== serviceId) {
    throw new Error('Read-only Render credentials and an exact staging service confirmation are required.');
  }
  const body = await getJson(`${RENDER_API}/services/${encodeURIComponent(serviceId)}`, apiKey);
  const service = body.service ?? body;
  validateRenderIdentity({ service, serviceId, ownerId, apiBaseUrl: context.apiBaseUrl });
  const liveDeploy = await getLiveDeploy(serviceId, apiKey);
  const deployedCommit = String(liveDeploy.commit?.id ?? '').toLowerCase();
  if (deployedCommit !== context.releaseSha) {
    throw new Error('The live staging API deploy does not match LOAD_TEST_RELEASE_SHA.');
  }
  const samples = [];
  for (let index = 0; index < sampleCount; index += 1) {
    const instances = await getJson(
      `${RENDER_API}/services/${encodeURIComponent(serviceId)}/instances`, apiKey
    );
    if (!Array.isArray(instances)) throw new Error('Render instance response was invalid.');
    const health = await deepHealth(context.apiBaseUrl, context.campaignId);
    const instanceIds = instances.map((item) => item.id).filter(Boolean).sort();
    samples.push({
      capturedAt: new Date().toISOString(),
      instanceCount: instances.length,
      instanceIds,
      health,
      passed: instances.length === expectedInstances &&
        instanceIds.length === expectedInstances && new Set(instanceIds).size === expectedInstances &&
        health.passed,
    });
    if (index + 1 < sampleCount) await wait(intervalSeconds * 1000);
  }
  const identityStable = samples.every((sample) =>
    JSON.stringify(sample.instanceIds) === JSON.stringify(samples[0].instanceIds));
  const report = {
    schemaVersion: 1,
    manifestType: 'payment-admission-ab-stage-verification',
    campaignId: context.campaignId,
    releaseSha: context.releaseSha,
    projectId: context.projectId,
    apiBaseUrl: context.apiBaseUrl,
    service: { id: serviceId, name: service.name, ownerId },
    liveDeploy: { id: liveDeploy.id, status: liveDeploy.status, commitId: deployedCommit },
    expectedInstances,
    sampleCount,
    intervalSeconds,
    identityStable,
    passed: identityStable && samples.every((sample) => sample.passed),
    samples,
  };
  await mkdir(path.dirname(path.resolve(values.output)), { recursive: true });
  await writeFile(values.output, `${JSON.stringify(report, null, 2)}\n`, {
    encoding: 'utf8', flag: 'wx',
  });
  process.stdout.write(`Stage verification: ${report.passed ? 'PASS' : 'FAIL'} ` +
    `(${expectedInstances} instance(s), ${sampleCount} sample(s)).\n`);
  if (!report.passed) process.exitCode = 2;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { deepHealth, validateRenderIdentity };
