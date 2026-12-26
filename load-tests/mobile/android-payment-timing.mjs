import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const STAGING_API = 'https://uniride-api-staging.onrender.com';
const STAGING_PACKAGE = 'com.neurax.uniride.staging';
const STAGING_ACTIVITY = 'com.neurax.uniride.MainActivity';
const elementKey = 'element-6066-11e4-a52e-4f735466cecf';

function required(name, pattern) {
  const value = String(process.env[name] ?? '').trim();
  if (!value || (pattern && !pattern.test(value))) throw new Error(`${name} is missing or invalid.`);
  return value;
}

function assertStaging() {
  const api = required('API_BASE_URL');
  const apkSha = required('LOAD_TEST_APK_SHA256', /^[a-f0-9]{64}$/);
  if (process.env.LOAD_TEST_TARGET_ENV !== 'staging' || api !== STAGING_API ||
      process.env.LOAD_TEST_CONFIRM_API_BASE_URL !== api ||
      process.env.LOAD_TEST_ANDROID_PACKAGE !== STAGING_PACKAGE ||
      process.env.LOAD_TEST_CONFIRM_ANDROID_PACKAGE !== STAGING_PACKAGE ||
      process.env.LOAD_TEST_CONFIRM_APK_SHA256 !== apkSha) {
    throw new Error('Refusing mobile timing outside the exactly confirmed staging APK and API.');
  }
  return {
    api,
    apkSha,
    runId: required('LOAD_TEST_RUN_ID', /^[a-z0-9]{1,20}$/),
    releaseSha: required('LOAD_TEST_RELEASE_SHA', /^[a-f0-9]{7,40}$/),
    direction: required(
      'LOAD_TEST_DEVICE_DIRECTION',
      /^(low_end_student_typical_driver|typical_student_low_end_driver)$/
    ),
    networkProfile: required('LOAD_TEST_NETWORK_PROFILE', /^(healthy|degraded)$/),
  };
}

class AppiumSession {
  constructor(baseUrl, sessionId, label) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.sessionId = sessionId;
    this.label = label;
  }

  static async create(baseUrl, udid, label) {
    const root = baseUrl.replace(/\/$/, '');
    const response = await fetch(`${root}/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capabilities: { alwaysMatch: {
        platformName: 'Android',
        'appium:automationName': 'UiAutomator2',
        'appium:udid': udid,
        'appium:appPackage': STAGING_PACKAGE,
        'appium:appActivity': STAGING_ACTIVITY,
        'appium:noReset': true,
        'appium:newCommandTimeout': 180,
      } } }),
    });
    const body = await response.json();
    if (!response.ok || !body.value?.sessionId) {
      throw new Error(`Unable to create ${label} Appium session: ${JSON.stringify(body.value)}`);
    }
    return new AppiumSession(root, body.value.sessionId, label);
  }

  async command(method, suffix, body) {
    const response = await fetch(`${this.baseUrl}/session/${this.sessionId}${suffix}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok || result.value?.error) {
      throw new Error(`${this.label} Appium command failed: ${JSON.stringify(result.value)}`);
    }
    return result.value;
  }

  async elements(xpath) {
    return this.command('POST', '/elements', { using: 'xpath', value: xpath });
  }

  async waitElements(xpath, timeoutMs = 30_000) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      const matches = await this.elements(xpath);
      if (matches.length) return matches;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`${this.label} timed out waiting for ${xpath}.`);
  }

  async clickText(text, { last = false, timeoutMs = 30_000 } = {}) {
    const literal = text.replace(/'/g, "\\'");
    const matches = await this.waitElements(
      `//*[@text='${literal}' or @content-desc='${literal}' or contains(@content-desc,'${literal}')]`,
      timeoutMs
    );
    const element = matches[last ? matches.length - 1 : 0][elementKey];
    await this.command('POST', `/element/${element}/click`, {});
  }

  async setLastEditText(value, timeoutMs = 30_000) {
    const matches = await this.waitElements('//android.widget.EditText', timeoutMs);
    const element = matches[matches.length - 1][elementKey];
    await this.command('POST', `/element/${element}/clear`, {});
    await this.command('POST', `/element/${element}/value`, { text: value, value: [...value] });
  }

  async source() {
    return this.command('GET', '/source');
  }

  async close() {
    try { await this.command('DELETE', '', undefined); } catch (_) { /* best-effort cleanup */ }
  }
}

function receiptReferences(source) {
  return new Set([...String(source).matchAll(/Ref\s+([A-Z0-9]{4,16})/g)].map((match) => match[1]));
}

async function waitForNewDriverReceipt(driver, prior, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const current = receiptReferences(await driver.source());
    const added = [...current].find((reference) => !prior.has(reference));
    if (added) return added;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Driver app did not visibly render a new server-confirmed receipt.');
}

async function clockSnapshot(api, label) {
  const localBefore = Date.now();
  const response = await fetch(`${api}/health/deep`, { headers: { 'X-Request-Id': `mobile-clock-${label}` } });
  const localAfter = Date.now();
  const health = await response.json();
  if (!response.ok || health.ok !== true || health.status !== 'ok') {
    throw new Error(`Staging deep health is not clean at ${label}.`);
  }
  return {
    label,
    localBefore,
    localAfter,
    serverNow: health.now,
    midpointOffsetMs: health.now - Math.round((localBefore + localAfter) / 2),
    roundTripMs: localAfter - localBefore,
  };
}

async function main() {
  const context = assertStaging();
  const pin = required('LOAD_TEST_STUDENT_PIN', /^\d{4}$/);
  const amount = required('LOAD_TEST_PAYMENT_AMOUNT_NGN', /^\d+$/);
  const appiumUrl = required('APPIUM_SERVER_URL', /^https?:\/\//);
  const sampleCount = Number(process.env.LOAD_TEST_MOBILE_SAMPLES ?? 25);
  const canary = process.env.LOAD_TEST_MOBILE_CANARY === 'true';
  if (!Number.isSafeInteger(sampleCount) || sampleCount < 1 || sampleCount > 25 ||
      (!canary && sampleCount !== 25)) {
    throw new Error('A formal direction requires exactly 25 samples; canaries may use 1-25.');
  }
  const timeoutMs = Number(process.env.LOAD_TEST_MOBILE_VISIBILITY_TIMEOUT_MS ?? 60_000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 5_000 || timeoutMs > 180_000) {
    throw new Error('LOAD_TEST_MOBILE_VISIBILITY_TIMEOUT_MS must be 5000-180000.');
  }
  const minimumIntervalMs = Number(process.env.LOAD_TEST_MOBILE_MIN_INTERVAL_MS ?? 7000);
  if (!Number.isSafeInteger(minimumIntervalMs) || minimumIntervalMs < 6000 ||
      minimumIntervalMs > 60000) {
    throw new Error('LOAD_TEST_MOBILE_MIN_INTERVAL_MS must be 6000-60000.');
  }
  const student = await AppiumSession.create(
    appiumUrl,
    required('LOAD_TEST_STUDENT_UDID'),
    'student'
  );
  let driver;
  try {
    driver = await AppiumSession.create(
      appiumUrl,
      required('LOAD_TEST_DRIVER_UDID'),
      'driver'
    );
  } catch (error) {
    await student.close();
    throw error;
  }
  const report = {
    schemaVersion: 1,
    ...context,
    amountNgn: Number(amount),
    sampleCount,
    minimumIntervalMs,
    canary,
    startedAt: new Date().toISOString(),
    clocks: [],
    samples: [],
  };
  try {
    report.clocks.push(await clockSnapshot(context.api, 'before'));
    await student.waitElements("//*[@text='Scan to pay' or contains(@content-desc,'Scan to pay')]", timeoutMs);
    await driver.waitElements("//*[@text='Receive Payment' or contains(@content-desc,'Receive Payment')]", timeoutMs);
    let priorConfirmationWallMs = null;
    for (let index = 0; index < sampleCount; index += 1) {
      if (priorConfirmationWallMs != null) {
        const remainingMs = minimumIntervalMs - (Date.now() - priorConfirmationWallMs);
        if (remainingMs > 0) await new Promise((resolve) => setTimeout(resolve, remainingMs));
      }
      const priorReceipts = receiptReferences(await driver.source());
      await student.clickText('Pay with QR Code', { timeoutMs });
      await student.waitElements("//*[@text='Pay Driver' or contains(@content-desc,'Pay Driver')]", timeoutMs);
      await student.setLastEditText(amount, timeoutMs);
      await student.clickText('Pay Now', { timeoutMs });
      await student.waitElements("//*[@text='Confirm Payment' or contains(@content-desc,'Confirm Payment')]", timeoutMs);
      await student.setLastEditText(pin, timeoutMs);
      const confirmedWallMs = Date.now();
      priorConfirmationWallMs = confirmedWallMs;
      const confirmedMonotonicMs = performance.now();
      await student.clickText('Pay Now', { last: true, timeoutMs });
      await student.waitElements(
        "//*[@text='Payment Successful' or contains(@content-desc,'Payment Successful')]",
        timeoutMs
      );
      const successMonotonicMs = performance.now();
      const reference = await waitForNewDriverReceipt(driver, priorReceipts, timeoutMs);
      const driverVisibleMonotonicMs = performance.now();
      report.samples.push({
        sequence: index,
        confirmedWallMs,
        senderSuccessMs: Math.round((successMonotonicMs - confirmedMonotonicMs) * 1000) / 1000,
        driverReceiptVisibleMs:
          Math.round((driverVisibleMonotonicMs - confirmedMonotonicMs) * 1000) / 1000,
        driverReceiptReference: reference,
      });
      await student.clickText('Done', { timeoutMs });
      await student.waitElements("//*[@text='Scan to pay' or contains(@content-desc,'Scan to pay')]", timeoutMs);
    }
    report.clocks.push(await clockSnapshot(context.api, 'after'));
    report.completedAt = new Date().toISOString();
    report.passed = report.samples.length === sampleCount;
  } finally {
    await Promise.all([student.close(), driver.close()]);
  }
  const output = path.resolve(process.env.LOAD_TEST_MOBILE_OUTPUT ??
    `load-tests/results/${context.runId}-android-${context.direction}-${context.networkProfile}.json`);
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  process.stdout.write(`${output}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
