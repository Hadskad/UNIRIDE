import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, test } from "node:test";

import { createQrLostResponseProxy } from "../src/proxy.js";

const CONTROL_TOKEN = "test-control-token-that-is-at-least-32-characters";
const STUDENT_UID = "student_123456";
const DRIVER_UID = "driver_123456";
const CLIENT_REQUEST_ID = "qrpay_student_123456_1000_deadbeef";
const PIN = "7184";

const servers = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise((resolve) => {
          server.closeAllConnections?.();
          server.close(() => resolve());
        })
    )
  );
});

function fakeToken(uid) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({ sub: uid, user_id: uid })}.signature`;
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  servers.push(server);
  const address = server.address();
  return new URL(`http://127.0.0.1:${address.port}`);
}

async function request(base, path, { method = "GET", headers = {}, json } = {}) {
  const url = new URL(path, base);
  const body = json === undefined ? null : Buffer.from(JSON.stringify(json));
  return new Promise((resolve, reject) => {
    const outgoing = http.request(
      url,
      {
        method,
        headers: {
          ...headers,
          ...(body == null
            ? {}
            : {
                "content-type": "application/json",
                "content-length": body.length,
              }),
        },
      },
      (incoming) => {
        const chunks = [];
        incoming.on("data", (chunk) => chunks.push(chunk));
        incoming.on("aborted", () => reject(new Error("response aborted")));
        incoming.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = raw === "" ? null : JSON.parse(raw);
          } catch {
            parsed = raw;
          }
          resolve({ status: incoming.statusCode, headers: incoming.headers, body: parsed });
        });
      }
    );
    outgoing.once("error", reject);
    if (body != null) outgoing.write(body);
    outgoing.end();
  });
}

async function readJsonBody(incoming) {
  const chunks = [];
  for await (const chunk of incoming) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function jsonResponse(response, status, body) {
  const encoded = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": encoded.length,
  });
  response.end(encoded);
}

async function createFixture({
  statusTxId = "wtx_qr_committed",
  postDelayMs = 0,
  statusDelayMs = 0,
} = {}) {
  const calls = [];
  const committed = new Map();
  const upstream = http.createServer(async (incoming, response) => {
    const url = new URL(incoming.url, "http://upstream.invalid");
    if (incoming.method === "POST" && url.pathname === "/wallet/pay-driver") {
      const body = await readJsonBody(incoming);
      calls.push({ method: "POST", path: url.pathname, body });
      if (postDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, postDelayMs));
      const receipt = {
        success: true,
        idempotent: committed.has(body.clientRequestId),
        status: "successful",
        clientRequestId: body.clientRequestId,
        txId: "wtx_qr_committed",
        driverId: body.driverId,
        driverDisplayName: "Test Driver",
        amount: body.amount,
        driverAmount: body.amount - 10,
        commissionAmount: 0,
        serviceChargeAmount: 10,
        walletDebitAmount: body.amount + 10,
        totalPlatformFeeAmount: 10,
        currency: "NGN",
        walletBalance: 1000,
      };
      committed.set(body.clientRequestId, receipt);
      jsonResponse(response, 200, receipt);
      return;
    }
    if (incoming.method === "GET" && url.pathname.startsWith("/wallet/pay-driver/status/")) {
      const clientRequestId = decodeURIComponent(url.pathname.split("/").at(-1));
      calls.push({ method: "GET", path: url.pathname });
      const receipt = committed.get(clientRequestId);
      if (statusDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, statusDelayMs));
      }
      if (receipt == null) {
        jsonResponse(response, 200, { status: "not_found", clientRequestId });
        return;
      }
      jsonResponse(response, 200, { ...receipt, txId: statusTxId });
      return;
    }
    const body = incoming.method === "GET" ? null : await readJsonBody(incoming);
    calls.push({ method: incoming.method, path: url.pathname, body });
    jsonResponse(response, 200, {
      ok: true,
      method: incoming.method,
      path: url.pathname,
      body,
      authorizationPresent: typeof incoming.headers.authorization === "string",
    });
  });
  const upstreamBaseUrl = await listen(upstream);
  const logs = [];
  let nowMs = Date.parse("2026-11-20T12:00:00.000Z");
  const { server, state } = createQrLostResponseProxy({
    config: {
      environment: "staging",
      upstreamBaseUrl,
      controlToken: CONTROL_TOKEN,
      requestBodyLimitBytes: 1_048_576,
      responseBodyLimitBytes: 1_048_576,
      upstreamTimeoutMs: 5_000,
      statusTimeoutMs: 2_000,
      evidenceHistoryLimit: 20,
    },
    logger: (entry) => logs.push(entry),
    now: () => nowMs,
  });
  const proxyBaseUrl = await listen(server);
  return {
    calls,
    committed,
    logs,
    proxyBaseUrl,
    state,
    advanceTime(milliseconds) {
      nowMs += milliseconds;
    },
  };
}

async function arm(proxyBaseUrl, overrides = {}) {
  return request(proxyBaseUrl, "/__fault/arm", {
    method: "POST",
    headers: { "x-fault-control-token": CONTROL_TOKEN },
    json: {
      expectedStudentUid: STUDENT_UID,
      expectedAmount: 300,
      expectedDriverId: DRIVER_UID,
      ttlSeconds: 300,
      ...overrides,
    },
  });
}

function paymentRequest(overrides = {}) {
  return {
    method: "POST",
    headers: {
      authorization: `Bearer ${fakeToken(STUDENT_UID)}`,
      "x-request-id": "transport-request-1",
    },
    json: {
      driverId: DRIVER_UID,
      amount: 300,
      clientRequestId: CLIENT_REQUEST_ID,
      pin: PIN,
      ...overrides,
    },
  };
}

test("health is public while control routes require the constant-time token", async () => {
  const fixture = await createFixture();
  const health = await request(fixture.proxyBaseUrl, "/healthz");
  assert.equal(health.status, 200);
  assert.equal(health.body.environment, "staging");

  const denied = await request(fixture.proxyBaseUrl, "/__fault/state");
  assert.equal(denied.status, 401);
  assert.equal(denied.body.code, "CONTROL_AUTH_REQUIRED");

  const allowed = await request(fixture.proxyBaseUrl, "/__fault/state", {
    headers: { "x-fault-control-token": CONTROL_TOKEN },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.active, null);
});

test("ordinary traffic passes through without logging credentials or bodies", async () => {
  const fixture = await createFixture();
  const token = fakeToken(STUDENT_UID);
  const result = await request(fixture.proxyBaseUrl, "/echo", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    json: { harmless: true, pin: PIN },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.authorizationPresent, true);
  assert.deepEqual(result.body.body, { harmless: true, pin: PIN });
  const serializedLogs = JSON.stringify(fixture.logs);
  assert.doesNotMatch(serializedLogs, new RegExp(PIN));
  assert.doesNotMatch(serializedLogs, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("a matching payment is confirmed through status before exactly one response is dropped", async () => {
  const fixture = await createFixture();
  const armed = await arm(fixture.proxyBaseUrl);
  assert.equal(armed.status, 201);
  assert.equal(armed.body.phase, "armed");
  assert.equal(armed.body.filter.expectedAmount, 300);
  assert.equal(armed.body.filter.expectedStudentUid, undefined);

  await assert.rejects(
    request(fixture.proxyBaseUrl, PAYMENT_PATH, paymentRequest()),
    /socket hang up|aborted/i
  );

  const evidence = fixture.state().history[0];
  assert.equal(evidence.outcome, "commit_confirmed_response_dropped");
  assert.equal(evidence.clientRequestId, CLIENT_REQUEST_ID);
  assert.equal(evidence.txId, "wtx_qr_committed");
  assert.equal(evidence.confirmationCode, "COMMIT_CONFIRMED");
  assert.ok(evidence.commitConfirmedAt);
  assert.equal(evidence.commitConfirmedAt, evidence.responseDroppedAt);
  assert.equal(fixture.calls.filter((call) => call.method === "POST").length, 1);
  assert.equal(fixture.calls.filter((call) => call.method === "GET").length, 1);

  const recovered = await request(
    fixture.proxyBaseUrl,
    `/wallet/pay-driver/status/${CLIENT_REQUEST_ID}?driverId=${DRIVER_UID}&amount=300`,
    { headers: { authorization: `Bearer ${fakeToken(STUDENT_UID)}` } }
  );
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.status, "successful");
  assert.equal(recovered.body.clientRequestId, CLIENT_REQUEST_ID);
  assert.equal(recovered.body.txId, evidence.txId);
  assert.equal(fixture.calls.filter((call) => call.method === "POST").length, 1);

  const serializedEvidence = JSON.stringify(fixture.state());
  const serializedLogs = JSON.stringify(fixture.logs);
  assert.doesNotMatch(serializedEvidence, new RegExp(PIN));
  assert.doesNotMatch(serializedEvidence, new RegExp(fakeToken(STUDENT_UID).split(".")[1]));
  assert.doesNotMatch(serializedLogs, new RegExp(PIN));
  assert.doesNotMatch(serializedLogs, new RegExp(CLIENT_REQUEST_ID));
  assert.doesNotMatch(serializedLogs, new RegExp(DRIVER_UID));
});

test("a confirmation mismatch forwards the successful response and records a failed drill", async () => {
  const fixture = await createFixture({ statusTxId: "wtx_qr_wrong" });
  assert.equal((await arm(fixture.proxyBaseUrl)).status, 201);

  const payment = await request(fixture.proxyBaseUrl, PAYMENT_PATH, paymentRequest());
  assert.equal(payment.status, 200);
  assert.equal(payment.body.txId, "wtx_qr_committed");
  const evidence = fixture.state().history[0];
  assert.equal(evidence.outcome, "commit_confirmation_failed_response_forwarded");
  assert.equal(evidence.confirmationCode, "STATUS_CONFIRMATION_MISMATCH");
  assert.equal(fixture.state().active, null);
});

test("nonmatching payments pass through and leave the one-shot fault armed", async () => {
  const fixture = await createFixture();
  assert.equal((await arm(fixture.proxyBaseUrl)).status, 201);

  const payment = await request(
    fixture.proxyBaseUrl,
    PAYMENT_PATH,
    paymentRequest({ json: undefined, amount: 301 })
  );
  assert.equal(payment.status, 200);
  assert.equal(fixture.state().active.phase, "armed");
  assert.equal(fixture.state().history.length, 0);
});

test("expiry disables the fault before forwarding a later matching payment", async () => {
  const fixture = await createFixture();
  assert.equal((await arm(fixture.proxyBaseUrl, { ttlSeconds: 30 })).status, 201);
  fixture.advanceTime(30_001);

  const payment = await request(fixture.proxyBaseUrl, PAYMENT_PATH, paymentRequest());
  assert.equal(payment.status, 200);
  assert.equal(fixture.state().active, null);
  assert.equal(fixture.state().history[0].outcome, "expired_without_match");
});

test("concurrent matching requests can consume only one drop slot", async () => {
  const fixture = await createFixture({ postDelayMs: 30 });
  assert.equal((await arm(fixture.proxyBaseUrl)).status, 201);

  const outcomes = await Promise.allSettled([
    request(fixture.proxyBaseUrl, PAYMENT_PATH, paymentRequest()),
    request(fixture.proxyBaseUrl, PAYMENT_PATH, paymentRequest()),
  ]);
  assert.equal(outcomes.filter((outcome) => outcome.status === "rejected").length, 1);
  assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
  const forwarded = outcomes.find((outcome) => outcome.status === "fulfilled");
  assert.equal(forwarded.value.status, 409);
  assert.equal(forwarded.value.body.code, "FAULT_MATCH_ALREADY_IN_PROGRESS");
  assert.equal(fixture.calls.filter((call) => call.method === "POST").length, 1);
  assert.equal(fixture.state().history.length, 1);
  assert.equal(fixture.state().history[0].outcome, "commit_confirmed_response_dropped");
});

test("a client disconnect before commit confirmation is not reported as a valid proxy drop", async () => {
  const fixture = await createFixture({ statusDelayMs: 100 });
  assert.equal((await arm(fixture.proxyBaseUrl)).status, 201);
  const url = new URL(PAYMENT_PATH, fixture.proxyBaseUrl);
  const body = Buffer.from(JSON.stringify(paymentRequest().json));
  await new Promise((resolve) => {
    const outgoing = http.request(url, {
      method: "POST",
      headers: {
        ...paymentRequest().headers,
        "content-type": "application/json",
        "content-length": body.length,
      },
    });
    outgoing.on("error", resolve);
    outgoing.write(body);
    outgoing.end();
    setTimeout(() => outgoing.destroy(), 20);
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(fixture.state().history.length, 1);
  assert.equal(
    fixture.state().history[0].outcome,
    "client_disconnected_before_confirmation"
  );
});

test("arm validation rejects broad, ambiguous, and concurrent fault definitions", async () => {
  const fixture = await createFixture();
  const missingRecipient = await arm(fixture.proxyBaseUrl, {
    expectedDriverId: undefined,
  });
  assert.equal(missingRecipient.status, 400);
  assert.equal(missingRecipient.body.code, "INVALID_RECIPIENT");

  const armed = await arm(fixture.proxyBaseUrl);
  assert.equal(armed.status, 201);
  const duplicate = await arm(fixture.proxyBaseUrl);
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "FAULT_ALREADY_ACTIVE");

  const disarmed = await request(fixture.proxyBaseUrl, "/__fault/disarm", {
    method: "POST",
    headers: { "x-fault-control-token": CONTROL_TOKEN },
    json: {},
  });
  assert.equal(disarmed.status, 200);
  assert.equal(disarmed.body.disarmed, true);
  assert.equal(fixture.state().history[0].outcome, "disarmed_by_operator");
});

const PAYMENT_PATH = "/wallet/pay-driver";
