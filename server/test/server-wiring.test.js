const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const serverSource = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

function routeBlock(route) {
  const marker = `"${route}"`;
  const routeRegistrationsStart = serverSource.indexOf("  app.get(");
  const markerIndex = serverSource.indexOf(marker, routeRegistrationsStart);
  assert.notEqual(markerIndex, -1, `Missing route ${route}`);
  const start = serverSource.lastIndexOf("  app.", markerIndex);
  const end = serverSource.indexOf("\n  app.", markerIndex);
  return serverSource.slice(start, end === -1 ? serverSource.length : end);
}

function manifestEnvironmentValue(source, key) {
  const match = source.match(
    new RegExp(`- key: ${key}\\s+value: "([^"]+)"`)
  );
  assert.ok(match, `Missing manifest value for ${key}`);
  return match[1];
}

test("wallet-only API keeps every public and authenticated product route", () => {
  for (const route of [
    "/health",
    "/health/deep",
    "/payments/flutterwave/redirect",
    "/webhooks/flutterwave",
    "/fcm-tokens",
    "/wallet/me",
    "/wallet/funding/intents",
    "/wallet/funding/intents/:intentId",
    "/wallet/funding/intents/:intentId/check",
    "/wallet/funding/recovery",
    "/wallet/funding/intents/:intentId/acknowledge",
    "/wallet/deposit/initiate",
    "/wallet/deposit/verify",
    "/wallet/funding/intents",
    "/wallet/funding/intents/:intentId/check",
    "/wallet/pin/status",
    "/wallet/pin/setup",
    "/wallet/pay-driver",
    "/wallet/pay-driver/status/:clientRequestId",
    "/payments/driver-profile/:driverId",
    "/payments/driver-qr/me",
    "/payments/driver-qr/generate",
    "/drivers/bank-accounts",
    "/wallet/withdrawals/request",
    "/wallet/withdrawals",
    "/account/delete",
    "/admin/wallet-summary",
    "/admin/deposits",
    "/admin/payments",
    "/admin/withdrawals",
    "/admin/deposits/:id/resolve-review",
  ]) {
    assert.match(serverSource, new RegExp(`["]${route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["]`));
  }
});

test("ride, location, pickup, billing, and notification-test routes are absent", () => {
  for (const forbidden of [
    /["']\/rides?(?:\/|["'])/,
    /["']\/ride-/,
    /["']\/locations?(?:\/|["'])/,
    /["']\/pickups?(?:\/|["'])/,
    /["']\/billing(?:\/|["'])/,
    /["']\/test-notification(?:\/|["'])/,
    /driver-efficiency/,
    /\/admin\/manual-payout/,
    /\/admin\/payout-banks/,
    /\/admin\/drivers\/.*bank-account/,
  ]) {
    assert.doesNotMatch(serverSource, forbidden);
  }
});

test("fund movement and account deletion reject revoked Firebase tokens", () => {
  for (const route of [
    "/wallet/deposit/initiate",
    "/wallet/deposit/verify",
    "/wallet/pay-driver",
    "/wallet/withdrawals/request",
    "/account/delete",
  ]) {
    assert.match(routeBlock(route), /requireRevocationCheckedToken/);
  }
});

test("signed Flutterwave webhook is not vulnerable to the generic write limiter", () => {
  const block = routeBlock("/webhooks/flutterwave");
  assert.match(block, /handleFlutterwaveDepositWebhook/);
  assert.doesNotMatch(block, /publicWriteLimiter/);
});

test("wallet administration routes require an admin claim", () => {
  for (const route of [
    "/admin/wallet-summary",
    "/admin/deposits",
    "/admin/payments",
    "/admin/withdrawals",
    "/admin/deposits/:id/resolve-review",
  ]) {
    assert.match(routeBlock(route), /requireAdmin/);
  }
});

test("driver profile resolution remains student-only", () => {
  assert.match(routeBlock("/payments/driver-profile/:driverId"), /requireStudent/);
});

test("native funding routes remain student-only", () => {
  for (const route of [
    "/wallet/funding/intents",
    "/wallet/funding/intents/:intentId",
    "/wallet/funding/intents/:intentId/check",
    "/wallet/funding/recovery",
    "/wallet/funding/intents/:intentId/acknowledge",
  ]) {
    assert.match(routeBlock(route), /requireStudent/);
  }
});

test("deployment manifests contain only API and wallet-worker services", () => {
  for (const manifest of ["render.staging.yaml", "render.production.yaml"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "..", manifest), "utf8");
    const services = [...source.matchAll(/^\s*- name:\s+([^\s]+)$/gm)].map((match) => match[1]);
    assert.equal(services.length, 2);
    assert.ok(services.some((name) => name.includes("api")));
    assert.ok(services.some((name) => name.includes("wallet-worker")));
    assert.match(source, /WITHDRAWAL_PROVIDER_TRANSPORT/);
    assert.match(source, /PAYOUT_GATEWAY_HMAC_SECRET/);
    assert.match(
      source,
      /FUNDING_RECONCILE_INTERVAL_MS[\s\S]*value: "5000"/
    );
    assert.match(source, /PFA_RECONCILE_INTERVAL_MS[\s\S]*value: "1000"/);
    assert.match(
      source,
      /PFA_PROVISIONING_FOREGROUND_DEADLINE_MS[\s\S]*value: "25000"/
    );
    assert.match(
      source,
      /PFA_PROVISIONING_RECONCILIATION_DEADLINE_MS[\s\S]*value: "300000"/
    );
    assert.match(source, /PFA_PROVISIONING_RESUME_AFTER_MS[\s\S]*value: "90000"/);
    assert.match(source, /PFA_ACTIVATION_REQUEST_BUDGET_MS[\s\S]*value: "20000"/);
    assert.match(
      source,
      /FUNDING_RESOLUTION_NOTIFICATIONS_ENABLED[\s\S]*value: "false"/
    );
    assert.doesNotMatch(source, /SUPABASE_|HYBRID_|student-web|campaign-worker/);
  }
  const staging = fs.readFileSync(
    path.join(__dirname, "..", "..", "render.staging.yaml"),
    "utf8"
  );
  const production = fs.readFileSync(
    path.join(__dirname, "..", "..", "render.production.yaml"),
    "utf8"
  );
  assert.match(staging, /DIRECT_BANK_TRANSFER_ENABLED[\s\S]*value: "true"/);
  assert.match(production, /DIRECT_BANK_TRANSFER_ENABLED[\s\S]*value: "false"/);
});

test("staging worker capacity settings match production", () => {
  const staging = fs.readFileSync(
    path.join(__dirname, "..", "..", "render.staging.yaml"),
    "utf8"
  );
  const production = fs.readFileSync(
    path.join(__dirname, "..", "..", "render.production.yaml"),
    "utf8"
  );
  for (const key of [
    "WALLET_RECONCILE_INTERVAL_MS",
    "FUNDING_RECONCILE_INTERVAL_MS",
    "PFA_RECONCILE_INTERVAL_MS",
    "WALLET_RECONCILE_BATCH_SIZE",
    "WALLET_RECONCILE_CONCURRENCY",
  ]) {
    assert.equal(
      manifestEnvironmentValue(staging, key),
      manifestEnvironmentValue(production, key),
      `${key} differs between staging and production`
    );
  }
  assert.deepEqual(
    [...staging.matchAll(/^\s+plan:\s+(\S+)$/gm)].map((match) => match[1]),
    [...production.matchAll(/^\s+plan:\s+(\S+)$/gm)].map((match) => match[1])
  );
  assert.deepEqual(
    [...staging.matchAll(/^\s+region:\s+(\S+)$/gm)].map((match) => match[1]),
    [...production.matchAll(/^\s+region:\s+(\S+)$/gm)].map((match) => match[1])
  );
});

test("new orchestration collections are backend-only", () => {
  const rules = fs.readFileSync(path.join(__dirname, "..", "..", "firestore.rules"), "utf8");
  for (const collection of [
    "wallet_worker_runtime",
    "account_deletion_requests",
    "driver_identity_reservations",
    "driver_registration_operations",
    "funding_intents",
    "provider_webhook_events",
    "deposit_provider_transaction_claims",
    "funding_review_audit",
    "funding_notification_outbox",
  ]) {
    const expression = new RegExp(
      `match /${collection}/\\{[^}]+\\} \\{\\s*allow read, write: if false;\\s*\\}`,
      "m"
    );
    assert.match(rules, expression);
  }
  assert.match(
    rules,
    /match \/users\/\{userId\}\/notification_tokens\/\{tokenId\} \{\s*allow read, write: if false;\s*\}/m
  );
});
