const fs = require("node:fs");
const express = require("express");
const http = require("node:http");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const { createVerifyTokenMiddleware } = require("../authMiddleware");
const { requireAdmin } = require("../authz");

function extractCallOptionsBlock(source, marker) {
  const markerIndex = source.indexOf(marker);
  assert.notEqual(markerIndex, -1, `Missing marker ${marker}`);

  const openIndex = source.indexOf("{", markerIndex);
  assert.notEqual(openIndex, -1, `Missing options object for ${marker}`);

  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    const char = source[i];
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex, i + 1);
    }
  }

  throw new Error(`Unclosed options object for ${marker}`);
}

function extractRouteRegistration(source, marker) {
  let markerIndex = source.indexOf(marker);

  while (markerIndex !== -1) {
    const postStart = source.lastIndexOf("app.post(", markerIndex);
    const getStart = source.lastIndexOf("app.get(", markerIndex);
    const routeStart = Math.max(postStart, getStart);
    if (routeStart !== -1) {
      const previousRoute = source.lastIndexOf("\n  app.", markerIndex);
      if (previousRoute <= routeStart) {
        const nextRoute = source.indexOf("\n  app.", markerIndex + marker.length);
        return source.slice(routeStart, nextRoute === -1 ? source.length : nextRoute);
      }
    }

    markerIndex = source.indexOf(marker, markerIndex + marker.length);
  }

  throw new Error(`Missing route registration for ${marker}`);
}

test("server wires realtimePublisher to driver-location, not acceptRide", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  const driverLocationOptions = extractCallOptionsBlock(
    source,
    "driverController.postDriverLocation"
  );
  const acceptRideOptions = extractCallOptionsBlock(
    source,
    "rideController.acceptRide"
  );

  assert.match(driverLocationOptions, /\brealtimePublisher\b/);
  assert.doesNotMatch(acceptRideOptions, /\brealtimePublisher\b/);
});

test("wallet Flutterwave webhook bypasses generic public write limiter", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  const walletWebhookRoute = extractRouteRegistration(
    source,
    '"/webhooks/flutterwave"'
  );
  const billingWebhookRoute = extractRouteRegistration(
    source,
    '"/billing/flutterwave-webhook"'
  );

  assert.doesNotMatch(walletWebhookRoute, /\bpublicWriteLimiter\b/);
  assert.match(
    walletWebhookRoute,
    /walletController\.handleFlutterwaveDepositWebhook/
  );
  assert.match(billingWebhookRoute, /\bpublicWriteLimiter\b/);
});

test("admin withdrawal routes require Firebase admin auth and are not public", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  const publicRouteBlock = extractCallOptionsBlock(source, "function isPublicRoutePath");
  assert.doesNotMatch(publicRouteBlock, /admin\/withdrawals/);

  for (const marker of [
    '"/admin/withdrawals"',
    '"/admin/withdrawals/health"',
    '"/admin/withdrawals/:id"',
  ]) {
    const route = extractRouteRegistration(source, marker);
    assert.match(route, /\brequireVerifiedToken\b/, `${marker} must verify token`);
    assert.match(route, /\brequireAdmin\b/, `${marker} must require admin`);
    assert.doesNotMatch(route, /\bpublicReadLimiter\b/, `${marker} must not be public read`);
    assert.doesNotMatch(route, /\bpublicWriteLimiter\b/, `${marker} must not be public write`);
  }
  for (const marker of [
    '"/admin/withdrawals/:id/retry"',
    '"/admin/withdrawals/:id/mark-review"',
    '"/admin/withdrawals/:id/reverify"',
    '"/admin/withdrawals/:id/return-funds"',
  ]) {
    const route = extractRouteRegistration(source, marker);
    assert.match(
      route,
      /\brequireRevocationCheckedToken\b/,
      `${marker} must reject revoked tokens`
    );
    assert.match(route, /\brequireAdmin\b/, `${marker} must require admin`);
    assert.doesNotMatch(route, /\bpublicReadLimiter\b/, `${marker} must not be public read`);
    assert.doesNotMatch(route, /\bpublicWriteLimiter\b/, `${marker} must not be public write`);
  }
});

test("manual payout routes enforce admin auth and revocation checks", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const publicRouteBlock = extractCallOptionsBlock(source, "function isPublicRoutePath");
  const candidateRoute = extractRouteRegistration(
    source,
    '"/admin/manual-payout-candidates"'
  );
  assert.doesNotMatch(publicRouteBlock, /admin\/manual-payout/);
  assert.match(candidateRoute, /\brequireVerifiedToken\b/);
  assert.match(candidateRoute, /\bauthReadLimiter\b/);
  assert.match(candidateRoute, /\brequireAdmin\b/);

  for (const marker of [
    '"/admin/manual-payout-intents"',
    '"/admin/manual-payout-intents/:id"',
    '"/admin/manual-payout-intents/:id/confirm"',
    '"/admin/manual-payout-intents/:id/cancel"',
  ]) {
    const route = extractRouteRegistration(source, marker);
    assert.match(route, /\brequireRevocationCheckedToken\b/, `${marker} must reject revoked tokens`);
    assert.match(route, /\brequireAdmin\b/, `${marker} must require admin`);
    assert.doesNotMatch(route, /\bpublic(Read|Write)Limiter\b/);
  }
});
test("driver efficiency route requires Firebase admin auth and is not public", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );
  const marker = '"/admin/driver-efficiency"';
  const publicRouteBlock = extractCallOptionsBlock(
    source,
    "function isPublicRoutePath"
  );
  const route = extractRouteRegistration(source, marker);

  assert.doesNotMatch(publicRouteBlock, /admin\/driver-efficiency/);
  assert.match(route, /\brequireVerifiedToken\b/);
  assert.match(route, /\brequireAdmin\b/);
  assert.match(route, /\bauthReadLimiter\b/);
  assert.doesNotMatch(route, /\bpublicReadLimiter\b/);
  assert.doesNotMatch(route, /\bpublicWriteLimiter\b/);
});
test("admin deposit routes require Firebase admin auth and are not public", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  const publicRouteBlock = extractCallOptionsBlock(source, "function isPublicRoutePath");
  assert.doesNotMatch(publicRouteBlock, /admin\/deposits/);

  for (const marker of [
    '"/admin/deposits"',
    '"/admin/deposits/:id"',
    '"/admin/deposits/:id/reverify"',
  ]) {
    const route = extractRouteRegistration(source, marker);
    assert.match(route, /\brequireAdmin\b/, `${marker} must require admin`);
    assert.doesNotMatch(route, /\bpublicReadLimiter\b/, `${marker} must not be public`);
    assert.doesNotMatch(route, /\bpublicWriteLimiter\b/, `${marker} must not be public`);
  }

  assert.match(
    extractRouteRegistration(source, '"/admin/deposits"'),
    /\brequireVerifiedToken\b/
  );
  assert.match(
    extractRouteRegistration(source, '"/admin/deposits/:id/reverify"'),
    /\brequireRevocationCheckedToken\b/
  );
});

test("admin payment routes require Firebase admin auth and are not public", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  const publicRouteBlock = extractCallOptionsBlock(source, "function isPublicRoutePath");
  assert.doesNotMatch(publicRouteBlock, /admin\/payments/);

  for (const marker of [
    '"/admin/payments"',
    '"/admin/payments/:id"',
    '"/admin/payments/:id/reconcile"',
  ]) {
    const route = extractRouteRegistration(source, marker);
    assert.match(route, /\brequireAdmin\b/, `${marker} must require admin`);
    assert.doesNotMatch(route, /\bpublicReadLimiter\b/, `${marker} must not be public`);
    assert.doesNotMatch(route, /\bpublicWriteLimiter\b/, `${marker} must not be public`);
  }

  assert.match(
    extractRouteRegistration(source, '"/admin/payments"'),
    /\brequireVerifiedToken\b/
  );
  assert.match(
    extractRouteRegistration(source, '"/admin/payments/:id/reconcile"'),
    /\brequireRevocationCheckedToken\b/
  );
});

test("fund movement routes require revocation-checked Firebase auth", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  for (const marker of [
    '"/wallet/deposit/initiate"',
    '"/wallet/deposit/verify"',
    '"/wallet/pay-driver"',
    '"/wallet/withdrawals/request"',
  ]) {
    const route = extractRouteRegistration(source, marker);
    assert.match(
      route,
      /\brequireRevocationCheckedToken\b/,
      `${marker} must reject revoked tokens before moving funds`
    );
  }
});

test("driver profile resolution is student-only and the pricing quote route is removed", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  for (const marker of [
    '"/payments/driver-profile/code/:paymentCode"',
    '"/payments/driver-profile/:driverId"',
  ]) {
    const route = extractRouteRegistration(source, marker);
    assert.match(route, /\brequireStudent\b/);
  }
  assert.doesNotMatch(source, /\/wallet\/pay-driver\/quote/);
});

test("production Render services route withdrawals through Fly without transfer OAuth secrets", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "..", "render.production.yaml"),
    "utf8"
  );
  const apiStart = source.indexOf("- name: uniride-api-production");
  const workerStart = source.indexOf("- name: uniride-worker-production");
  const campaignStart = source.indexOf("- name: uniride-campaign-worker-production");
  assert.notEqual(apiStart, -1);
  assert.notEqual(workerStart, -1);
  assert.notEqual(campaignStart, -1);

  const apiService = source.slice(apiStart, workerStart);
  const workerService = source.slice(workerStart, campaignStart);
  for (const service of [apiService, workerService]) {
    assert.match(service, /WITHDRAWAL_PROVIDER_TRANSPORT\s*\n\s*value: "fly_gateway_v1"/);
    assert.match(service, /PAYOUT_GATEWAY_HMAC_SECRET/);
    assert.match(service, /WALLET_BANK_ACCOUNT_ENCRYPTION_KEY/);
    assert.doesNotMatch(service, /FLW_CLIENT_ID|FLW_CLIENT_SECRET/);
    assert.doesNotMatch(service, /FLW_TRANSFER_API_BASE_URL|FLW_IDP_BASE_URL/);
  }
  assert.match(apiService, /WITHDRAWAL_ASYNC_DISPATCH_ENABLED\s*\n\s*value: "true"/);
  assert.match(workerService, /WITHDRAWAL_JOB_RUNNER_ENABLED\s*\n\s*value: "true"/);
});

test("staging Render services enable the durable withdrawal path", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "..", "render.staging.yaml"),
    "utf8"
  );
  const apiStart = source.indexOf("- name: uniride-api-staging");
  const workerStart = source.indexOf("- name: uniride-worker-staging");
  const campaignStart = source.indexOf("- name: uniride-campaign-worker-staging");
  assert.notEqual(apiStart, -1);
  assert.notEqual(workerStart, -1);
  assert.notEqual(campaignStart, -1);

  const apiService = source.slice(apiStart, workerStart);
  const workerService = source.slice(workerStart, campaignStart);
  for (const service of [apiService, workerService]) {
    assert.match(service, /WITHDRAWAL_PROVIDER_TRANSPORT\s*\n\s*value: "fly_gateway_v1"/);
    assert.match(service, /PAYOUT_GATEWAY_BASE_URL/);
    assert.match(service, /PAYOUT_GATEWAY_HMAC_SECRET/);
    assert.match(service, /WALLET_BANK_ACCOUNT_ENCRYPTION_KEY/);
  }
  assert.match(apiService, /WITHDRAWAL_ASYNC_DISPATCH_ENABLED\s*\n\s*value: "true"/);
  assert.match(workerService, /WITHDRAWAL_JOB_RUNNER_ENABLED\s*\n\s*value: "true"/);
});

test("non-fund wallet routes keep normal token verification", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );

  for (const marker of [
    '"/wallet/me"',
    '"/drivers/bank-accounts/resolve"',
    '"/drivers/bank-accounts"',
    '"/wallet/withdrawals"',
    '"/wallet/withdrawals/quote"',
    '"/wallet/withdrawals/:id"',
    '"/payments/driver-profile/code/:paymentCode"',
    '"/payments/driver-profile/:driverId"',
    '"/wallet/pin/status"',
    '"/wallet/pay-driver/status/:clientRequestId"',
    '"/wallet/pin/setup"',
    '"/payments/driver-qr/me"',
    '"/payments/driver-qr/generate"',
  ]) {
    const route = extractRouteRegistration(source, marker);
    assert.doesNotMatch(
      route,
      /\brequireRevocationCheckedToken\b/,
      `${marker} should not use revocation checks in Phase 1`
    );
  }
});

test("Firestore rules keep accounting collections backend-owned", () => {
  const rules = fs.readFileSync(path.join(__dirname, "..", "..", "firestore.rules"), "utf8");

  for (const collection of [
    "accounting_accounts",
    "accounting_journals",
    "accounting_entries",
    "accounting_opening_balances",
    "provider_settlements",
  ]) {
    const matchBlock = new RegExp(
      `match /${collection}/\\{[^}]+\\} \\{\\s*allow read, write: if false;\\s*\\}`,
      "m"
    );
    assert.match(rules, matchBlock, `${collection} must deny all client reads and writes`);
  }
});

test("Firestore rules keep wallet payment attempts backend-owned", () => {
  const rules = fs.readFileSync(
    path.join(__dirname, "..", "..", "firestore.rules"),
    "utf8"
  );
  assert.match(
    rules,
    /match \/wallet_payment_attempts\/\{attemptId\} \{\s*allow read, write: if false;\s*\}/m
  );
});

test("Firestore rules keep withdrawal orchestration state backend-owned", () => {
  const rules = fs.readFileSync(
    path.join(__dirname, "..", "..", "firestore.rules"),
    "utf8"
  );
  for (const collection of [
    "withdrawal_attempts",
    "withdrawal_jobs",
    "withdrawal_webhook_events",
    "withdrawal_runtime",
  ]) {
    const matchBlock = new RegExp(
      `match /${collection}/\\{[^}]+\\} \\{\\s*allow read, write: if false;\\s*\\}`,
      "m"
    );
    assert.match(rules, matchBlock, `${collection} must deny client access`);
  }
});

test("Firestore rules keep manual payout collections backend-owned", () => {
  const rules = fs.readFileSync(
    path.join(__dirname, "..", "..", "firestore.rules"),
    "utf8"
  );
  for (const collection of [
    "manual_payout_intents",
    "manual_payout_locks",
    "manual_payout_idempotency",
    "manual_payout_reference_index",
  ]) {
    const matchBlock = new RegExp(
      `match /${collection}/\\{[^}]+\\} \\{\\s*allow read, write: if false;\\s*\\}`,
      "m"
    );
    assert.match(rules, matchBlock, `${collection} must deny client access`);
  }
});

test("withdrawal quote route is registered before the dynamic withdrawal detail route", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "server.js"),
    "utf8"
  );
  const quoteIndex = source.indexOf('"/wallet/withdrawals/quote"');
  const detailIndex = source.indexOf('"/wallet/withdrawals/:id"');
  assert.notEqual(quoteIndex, -1);
  assert.notEqual(detailIndex, -1);
  assert.ok(
    quoteIndex < detailIndex,
    "withdrawal quote route must be declared before the dynamic withdrawal detail route"
  );
});
test("Firestore indexes cover wallet withdrawal production queries", () => {
  const indexConfig = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "..", "firestore.indexes.json"), "utf8")
  );
  const indexes = indexConfig.indexes;

  function hasIndex(collectionGroup, fields) {
    return indexes.some(
      (index) =>
        index.collectionGroup === collectionGroup &&
        JSON.stringify(index.fields) === JSON.stringify(fields)
    );
  }

  assert.equal(
    hasIndex("wallet_transactions", [
      { fieldPath: "type", order: "ASCENDING" },
      { fieldPath: "provider", order: "ASCENDING" },
      { fieldPath: "createdAt", order: "DESCENDING" },
    ]),
    true
  );
  assert.equal(
    hasIndex("wallet_transactions", [
      { fieldPath: "type", order: "ASCENDING" },
      { fieldPath: "createdAt", order: "DESCENDING" },
    ]),
    true
  );
  assert.equal(
    hasIndex("wallet_payment_attempts", [
      { fieldPath: "currency", order: "ASCENDING" },
      { fieldPath: "createdAt", order: "DESCENDING" },
    ]),
    true
  );
  assert.deepEqual(
    indexConfig.fieldOverrides.find(
      (override) =>
        override.collectionGroup === "wallet_payment_attempts" &&
        override.fieldPath === "journal"
    ),
    {
      collectionGroup: "wallet_payment_attempts",
      fieldPath: "journal",
      indexes: [],
    }
  );
  assert.equal(
    hasIndex("wallet_transactions", [
      { fieldPath: "type", order: "ASCENDING" },
      { fieldPath: "provider", order: "ASCENDING" },
      { fieldPath: "adminResolutionBucket", order: "ASCENDING" },
      { fieldPath: "createdAt", order: "DESCENDING" },
    ]),
    true
  );
  assert.equal(
    hasIndex("wallet_payment_attempts", [
      { fieldPath: "currency", order: "ASCENDING" },
      { fieldPath: "adminResolutionBucket", order: "ASCENDING" },
      { fieldPath: "createdAt", order: "DESCENDING" },
    ]),
    true
  );
  assert.equal(
    hasIndex("wallet_payment_attempts", [
      { fieldPath: "status", order: "ASCENDING" },
      { fieldPath: "updatedAt", order: "ASCENDING" },
    ]),
    true
  );
  assert.equal(
    hasIndex("withdrawals", [
      { fieldPath: "status", order: "ASCENDING" },
      { fieldPath: "createdAt", order: "DESCENDING" },
    ]),
    true
  );
  assert.equal(
    hasIndex("withdrawals", [
      { fieldPath: "status", order: "ASCENDING" },
      { fieldPath: "updatedAt", order: "ASCENDING" },
    ]),
    true
  );
  assert.equal(
    hasIndex("withdrawals", [
      { fieldPath: "driverId", order: "ASCENDING" },
      { fieldPath: "createdAt", order: "DESCENDING" },
    ]),
    true
  );
  assert.equal(
    hasIndex("withdrawal_attempts", [
      { fieldPath: "status", order: "ASCENDING" },
      { fieldPath: "createdAt", order: "ASCENDING" },
    ]),
    true
  );
  assert.equal(
    hasIndex("withdrawal_jobs", [
      { fieldPath: "status", order: "ASCENDING" },
      { fieldPath: "nextAttemptAt", order: "ASCENDING" },
    ]),
    true
  );
  assert.equal(
    hasIndex("withdrawal_jobs", [
      { fieldPath: "status", order: "ASCENDING" },
      { fieldPath: "leaseExpiresAt", order: "ASCENDING" },
    ]),
    true
  );
  assert.deepEqual(
    indexConfig.fieldOverrides.find(
      (override) =>
        override.collectionGroup === "withdrawal_webhook_events" &&
        override.fieldPath === "expireAt"
    ),
    {
      collectionGroup: "withdrawal_webhook_events",
      fieldPath: "expireAt",
      ttl: true,
      indexes: [],
    }
  );
  assert.equal(
    hasIndex("driver_bank_accounts", [
      { fieldPath: "userId", order: "ASCENDING" },
      { fieldPath: "isDeleted", order: "ASCENDING" },
    ]),
    true
  );
});

test("admin withdrawal route middleware returns 401, 403, and 200 correctly", async () => {
  const app = express();
  app.use(express.json());
  const calls = [];
  const verifyToken = createVerifyTokenMiddleware({
    firebaseAuth: {
      async verifyIdToken(token) {
        if (token === "admin-token") {
          return { uid: "admin_1", is_admin: true };
        }
        if (token === "user-token") {
          return { uid: "user_1", is_admin: false };
        }
        throw new Error("invalid token");
      },
    },
  });
  for (const [method, route] of [
    ["get", "/admin/withdrawals"],
    ["get", "/admin/withdrawals/:id"],
    ["post", "/admin/withdrawals/:id/retry"],
    ["post", "/admin/withdrawals/:id/mark-review"],
    ["post", "/admin/withdrawals/:id/reverify"],
    ["post", "/admin/withdrawals/:id/return-funds"],
  ]) {
    app[method](route, verifyToken, requireAdmin, (req, res) => {
      calls.push(`${req.method} ${req.route.path}`);
      res.status(200).json({ ok: true });
    });
  }

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  async function request(method, route, token = null) {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: token == null ? {} : { Authorization: `Bearer ${token}` },
    });
    await response.arrayBuffer();
    return response.status;
  }

  try {
    for (const [method, route] of [
      ["GET", "/admin/withdrawals"],
      ["GET", "/admin/withdrawals/wd_1"],
      ["POST", "/admin/withdrawals/wd_1/retry"],
      ["POST", "/admin/withdrawals/wd_1/mark-review"],
      ["POST", "/admin/withdrawals/wd_1/reverify"],
      ["POST", "/admin/withdrawals/wd_1/return-funds"],
    ]) {
      assert.equal(await request(method, route), 401);
      assert.equal(await request(method, route, "user-token"), 403);
      assert.equal(await request(method, route, "admin-token"), 200);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  assert.equal(calls.length, 6);
});
