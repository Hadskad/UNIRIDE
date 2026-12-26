const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");

const { decodeHmacSecret, signGatewayRequest } = require("../payoutGatewayAuth");
const {
  createGatewayHandler,
  createNonceStore,
  createRateLimiter,
} = require("../../payout-gateway/server");
const { createMemoryGatewayJournal } = require("../../payout-gateway/journal");

const HMAC_SECRET = Buffer.alloc(32, 11).toString("base64");
const HMAC_KEYS = new Map([["v1", decodeHmacSecret(HMAC_SECRET)]]);
const NOW_MS = 1786800000000;

function createLogger() {
  return { info() {}, warn() {}, error() {} };
}

function signedHeaders(
  path,
  rawBody,
  nonce = "0123456789abcdef0123456789abcdef",
  timestamp = NOW_MS
) {
  return {
    "content-type": "application/json",
    ...signGatewayRequest({
      keyId: "v1",
      secret: HMAC_SECRET,
      timestamp: timestamp.toString(),
      nonce,
      method: "POST",
      path,
      rawBody,
    }),
  };
}

async function requestHandler(handler, { path, body, headers }) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    return await new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: "127.0.0.1",
          port: address.port,
          method: "POST",
          path,
          headers: { "content-length": Buffer.byteLength(body), ...headers },
        },
        (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () => {
            resolve({
              statusCode: response.statusCode,
              body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
            });
          });
        }
      );
      request.on("error", reject);
      request.end(body);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function createHandler(flutterwave, overrides = {}) {
  return createGatewayHandler({
    flutterwave,
    hmacKeys: HMAC_KEYS,
    callbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    logger: createLogger(),
    now: () => NOW_MS,
    nonceStore: createNonceStore(),
    rateLimiter: createRateLimiter(),
    ...overrides,
  });
}

function validCreateBody(overrides = {}) {
  return {
    bankCode: "058",
    accountNumber: "0123456789",
    amountNaira: 990,
    currency: "NGN",
    callbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    narration: "UniRide Driver Withdrawal",
    reference: "UNIRIDEWDdriver120260815abc123",
    providerIdempotencyKey: "UNIRIDEWD1234567890abcdef",
    providerTraceId: "UNIRIDEWDdriver120260815abc123",
    withdrawalId: "withdrawal_123456",
    attemptId: "withdrawal_123456_attempt_1",
    ...overrides,
  };
}

test("gateway creates only a validated NGN transfer and returns no bank details", async () => {
  const calls = [];
  const flutterwave = {
    async getTransferAccessToken() {
      return "token";
    },
    async createDirectBankTransfer(input) {
      calls.push(input);
      return {
        id: "trf_123",
        reference: input.reference,
        status: "NEW",
        amount: { value: input.amountNaira },
        destination_currency: "NGN",
        recipient: { bank: { account_number: input.accountNumber } },
      };
    },
  };
  const path = "/internal/v1/transfers:create";
  const rawBody = JSON.stringify(validCreateBody());
  const response = await requestHandler(createHandler(flutterwave), {
    path,
    body: rawBody,
    headers: signedHeaders(path, rawBody),
  });

  assert.equal(response.statusCode, 201);
  assert.deepEqual(calls[0], {
    accountBank: "058",
    accountNumber: "0123456789",
    amountNaira: 990,
    currency: "NGN",
    callbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    narration: "UniRide Driver Withdrawal",
    reference: "UNIRIDEWDdriver120260815abc123",
    idempotencyKey: "UNIRIDEWD1234567890abcdef",
    traceId: "UNIRIDEWDdriver120260815abc123",
    meta: { withdrawalId: "withdrawal_123456", attemptId: "withdrawal_123456_attempt_1" },
  });
  assert.deepEqual(response.body.transfer, {
    id: "trf_123",
    reference: "UNIRIDEWDdriver120260815abc123",
    status: "NEW",
    amount: 990,
    amountNormalization: { policyVersion: "ngn_half_up_v1", reportedNgn: "990", amountKobo: 99000, roundingDifferenceNgn: "0.00" },
    currency: "NGN",
  });
  assert.equal(response.body.transfer.accountNumber, undefined);
  assert.equal(response.body.transfer.recipient, undefined);
});

test("gateway preserves incomplete provider amount and currency as null", async () => {
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer(input) {
      return {
        id: "trf_incomplete",
        reference: input.reference,
        status: "PENDING",
        amount: null,
        destination_currency: null,
      };
    },
  };
  const path = "/internal/v1/transfers:create";
  const rawBody = JSON.stringify(validCreateBody());
  const response = await requestHandler(createHandler(flutterwave), {
    path,
    body: rawBody,
    headers: signedHeaders(path, rawBody),
  });

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.transfer.amount, null);
  assert.equal(response.body.transfer.currency, null);
});

test("gateway rejects a signed create command with a different callback URL", async () => {
  let providerCalled = false;
  const flutterwave = {
    async getTransferAccessToken() {
      return "token";
    },
    async createDirectBankTransfer() {
      providerCalled = true;
    },
  };
  const path = "/internal/v1/transfers:create";
  const rawBody = JSON.stringify({
    ...validCreateBody(),
    callbackUrl: "https://attacker.example/webhook",
  });
  const response = await requestHandler(createHandler(flutterwave), {
    path,
    body: rawBody,
    headers: signedHeaders(path, rawBody),
  });

  assert.equal(response.statusCode, 400);
  assert.equal(providerCalled, false);
  assert.equal(response.body.error.dispatchOutcome, "not_sent");
});

test("gateway rejects invalid signatures before invoking Flutterwave", async () => {
  let providerCalls = 0;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer() {
      providerCalls += 1;
    },
  };
  const path = "/internal/v1/transfers:create";
  const rawBody = JSON.stringify(validCreateBody());
  const headers = signedHeaders(path, rawBody);
  headers["x-digicamp-signature"] = Buffer.alloc(32).toString("base64");

  const response = await requestHandler(createHandler(flutterwave), {
    path,
    body: rawBody,
    headers,
  });

  assert.equal(response.statusCode, 401);
  assert.equal(response.body.error.dispatchOutcome, "not_sent");
  assert.equal(providerCalls, 0);
});

test("gateway rejects a replayed authenticated request nonce", async () => {
  let providerCalls = 0;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer(input) {
      providerCalls += 1;
      return { id: "trf_123", reference: input.reference, status: "NEW", amount: 990 };
    },
  };
  const nonceStore = createNonceStore();
  const handler = createHandler(flutterwave, { nonceStore });
  const path = "/internal/v1/transfers:create";
  const rawBody = JSON.stringify(validCreateBody());
  const request = { path, body: rawBody, headers: signedHeaders(path, rawBody) };

  const first = await requestHandler(handler, request);
  const replay = await requestHandler(handler, request);

  assert.equal(first.statusCode, 201);
  assert.equal(replay.statusCode, 409);
  assert.equal(replay.body.error.code, "REPLAYED_REQUEST");
  assert.equal(providerCalls, 1);
});

test("gateway journal replays a completed idempotent transfer across fresh request nonces", async () => {
  let providerCalls = 0;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer(input) {
      providerCalls += 1;
      return {
        id: "trf_journal_1",
        reference: input.reference,
        status: "NEW",
        amount: { value: input.amountNaira },
        destination_currency: input.currency,
      };
    },
  };
  const handler = createHandler(flutterwave);
  const path = "/internal/v1/transfers:create";
  const rawBody = JSON.stringify(validCreateBody());
  const first = await requestHandler(handler, {
    path,
    body: rawBody,
    headers: signedHeaders(path, rawBody, "11111111111111111111111111111111"),
  });
  const replay = await requestHandler(handler, {
    path,
    body: rawBody,
    headers: signedHeaders(path, rawBody, "22222222222222222222222222222222"),
  });

  assert.equal(first.statusCode, 201);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.replayed, true);
  assert.equal(replay.body.transfer.id, "trf_journal_1");
  assert.equal(providerCalls, 1);
});

test("gateway journal rejects reuse of an idempotency key with a different payload", async () => {
  let providerCalls = 0;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer(input) {
      providerCalls += 1;
      return {
        id: "trf_journal_2",
        reference: input.reference,
        status: "NEW",
        amount: { value: input.amountNaira },
        destination_currency: input.currency,
      };
    },
  };
  const handler = createHandler(flutterwave);
  const path = "/internal/v1/transfers:create";
  const firstBody = JSON.stringify(validCreateBody());
  const conflictingBody = JSON.stringify(validCreateBody({ amountNaira: 991 }));
  await requestHandler(handler, {
    path,
    body: firstBody,
    headers: signedHeaders(path, firstBody, "33333333333333333333333333333333"),
  });
  const conflict = await requestHandler(handler, {
    path,
    body: conflictingBody,
    headers: signedHeaders(path, conflictingBody, "44444444444444444444444444444444"),
  });

  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.body.error.code, "IDEMPOTENCY_PAYLOAD_MISMATCH");
  assert.equal(providerCalls, 1);
});

test("gateway distinguishes provider rejection from an ambiguous provider outcome", async () => {
  const path = "/internal/v1/transfers:create";
  const rawBody = JSON.stringify(validCreateBody());
  let calls = 0;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer() {
      calls += 1;
      const error = new Error("provider failure");
      error.statusCode = calls === 1 ? 422 : 500;
      throw error;
    },
  };
  const handler = createHandler(flutterwave);

  const rejected = await requestHandler(handler, {
    path,
    body: rawBody,
    headers: signedHeaders(path, rawBody, "0123456789abcdef0123456789abcdef"),
  });
  const secondBody = JSON.stringify(
    validCreateBody({
      providerIdempotencyKey: "UNIRIDEWDIDEMPOTENCYKEY99999",
      providerTraceId: "UNIRIDEWDTRACEID99999",
    })
  );
  const unknown = await requestHandler(handler, {
    path,
    body: secondBody,
    headers: signedHeaders(path, secondBody, "fedcba9876543210fedcba9876543210"),
  });
  const replayedRejection = await requestHandler(handler, {
    path,
    body: rawBody,
    headers: signedHeaders(path, rawBody, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
  });
  const repeatedUnknown = await requestHandler(handler, {
    path,
    body: secondBody,
    headers: signedHeaders(path, secondBody, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
  });

  assert.equal(rejected.statusCode, 422);
  assert.equal(rejected.body.error.dispatchOutcome, "provider_rejected");
  assert.equal(unknown.statusCode, 502);
  assert.equal(unknown.body.error.dispatchOutcome, "outcome_unknown");
  assert.equal(repeatedUnknown.statusCode, 409);
  assert.equal(repeatedUnknown.body.error.code, "DISPATCH_REPLAY_UNRESOLVED");
  assert.equal(replayedRejection.statusCode, 422);
  assert.equal(replayedRejection.body.replayed, true);
  assert.equal(calls, 2);
});

test("gateway readiness proves Flutterwave OAuth is usable", async () => {
  let tokenCalls = 0;
  const flutterwave = {
    async getTransferAccessToken() {
      tokenCalls += 1;
      return "token";
    },
    async createDirectBankTransfer() {},
  };
  const path = "/internal/v1/readiness";
  const rawBody = "{}";
  const response = await requestHandler(createHandler(flutterwave), {
    path,
    body: rawBody,
    headers: signedHeaders(path, rawBody),
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.status, "ready");
  assert.equal(tokenCalls, 1);
});

test("gateway safely translates legacy retrieve headers without changing transfer identity", async () => {
  const calls = [];
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer() {},
    async retrieveTransfer(transferId, headers) {
      calls.push({ transferId, headers });
      return {
        id: transferId,
        reference: "UNIRIDE_WD_driver_legacy",
        status: "PENDING",
        amount: { value: 990 },
        destination_currency: "NGN",
      };
    },
  };
  const path = "/internal/v1/transfers:retrieve";
  const rawBody = JSON.stringify({
    transferId: "trf_legacy_1",
    providerIdempotencyKey: "driver_1_withdraw_123",
    providerTraceId: "UNIRIDE_WD_driver_legacy",
  });
  const response = await requestHandler(createHandler(flutterwave), {
    path,
    body: rawBody,
    headers: signedHeaders(path, rawBody),
  });

  assert.equal(response.statusCode, 200);
  assert.equal(calls[0].transferId, "trf_legacy_1");
  assert.match(calls[0].headers.traceId, /^[A-Za-z0-9]{12,255}$/);
  assert.equal(calls[0].headers.idempotencyKey, undefined);
  assert.equal(response.body.transfer.id, "trf_legacy_1");
});

test("gateway does not expose a transfer retry operation", async () => {
  let retryCalls = 0;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer() {},
    async retrieveTransfer() {},
    async retryTransfer() {
      retryCalls += 1;
    },
  };
  const path = "/internal/v1/transfers:retry";
  const rawBody = JSON.stringify({ transferId: "trf_legacy_1" });

  const response = await requestHandler(createHandler(flutterwave), {
    path,
    body: rawBody,
    headers: signedHeaders(path, rawBody),
  });

  assert.equal(response.statusCode, 404);
  assert.equal(retryCalls, 0);
});

test("gateway recovery against an older journal never sends a new transfer", async () => {
  const { mkdtemp, rm } = require("node:fs/promises");
  const os = require("node:os");
  const pathModule = require("node:path");
  const { createSqliteGatewayJournal } = require("../../payout-gateway/journal");
  const { backupJournal } = require("../../payout-gateway/backup-journal");
  const directory = await mkdtemp(pathModule.join(os.tmpdir(), "digicamp-dispatch-restore-"));
  let calls = 0;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer(input) {
      calls += 1;
      return { id: "trf_backup_test", reference: input.reference, status: "NEW",
        amount: { value: input.amountNaira }, destination_currency: "NGN" };
    },
  };
  const livePath = pathModule.join(directory, "live.sqlite");
  const restorePath = pathModule.join(directory, "restore.sqlite");
  const journal = createSqliteGatewayJournal({ path: livePath, hmacSecret: HMAC_SECRET });
  let restoredJournal;
  const rawBody = JSON.stringify(validCreateBody());
  try {
    await backupJournal(livePath, restorePath);
    const send = (handler, path, nonce) => requestHandler(handler,
      { path, body: rawBody, headers: signedHeaders(path, rawBody, nonce.repeat(32)) });
    assert.equal((await send(createHandler(flutterwave, { journal }),
      "/internal/v1/transfers:create", "1")).statusCode, 201);
    assert.equal((await send(createHandler(flutterwave, { journal, submissionsPaused: true }),
      "/internal/v1/transfers:replay", "2")).body.replayed, true);
    restoredJournal = createSqliteGatewayJournal({ path: restorePath, hmacSecret: HMAC_SECRET });
    const replay = await send(createHandler(flutterwave, { journal: restoredJournal }),
      "/internal/v1/transfers:replay", "3");
    assert.equal(replay.body.error.code, "DISPATCH_REPLAY_UNRESOLVED");
    assert.equal(replay.body.error.dispatchOutcome, "outcome_unknown");
    assert.equal(calls, 1);
  } finally {
    journal.close();
    restoredJournal?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("gateway self-heals an ambiguous submission with the exact original provider command", async () => {
  let calls = 0;
  const providerInputs = [];
  let acceptedTransfer = null;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer(input) {
      calls += 1;
      providerInputs.push(input);
      if (calls === 1) {
        acceptedTransfer = {
          id: "trf_recovered_1",
          reference: input.reference,
          status: "NEW",
          amount: { value: input.amountNaira },
          destination_currency: input.currency,
        };
        const error = new Error("response lost");
        error.statusCode = 500;
        throw error;
      }
      return acceptedTransfer;
    },
  };
  const journal = createMemoryGatewayJournal();
  const pausedHandler = createHandler(flutterwave, {
    ambiguousRecoveryEnabled: true,
    providerIdempotencyTtlMs: 86_400_000,
    submissionsPaused: true,
    journal,
  });
  const body = JSON.stringify(validCreateBody());
  const createPath = "/internal/v1/transfers:create";
  const recoverPath = "/internal/v1/transfers:recover";

  // A pause blocks new money movement, but an admitted ambiguous operation is
  // allowed to converge under its original provider idempotency key.
  const pausedCreate = await requestHandler(pausedHandler, {
    path: createPath,
    body,
    headers: signedHeaders(createPath, body, "cccccccccccccccccccccccccccccccc"),
  });
  assert.equal(pausedCreate.body.error.code, "PAYOUT_SUBMISSIONS_PAUSED");
  assert.equal(pausedCreate.body.error.dispatchOutcome, "not_sent");

  const admissionHandler = createHandler(flutterwave, {
    ambiguousRecoveryEnabled: true,
    providerIdempotencyTtlMs: 86_400_000,
    journal,
  });
  const ambiguous = await requestHandler(admissionHandler, {
    path: createPath,
    body,
    headers: signedHeaders(createPath, body, "dddddddddddddddddddddddddddddddd"),
  });
  assert.equal(ambiguous.body.error.dispatchOutcome, "outcome_unknown");

  const recovered = await requestHandler(pausedHandler, {
    path: recoverPath,
    body,
    headers: signedHeaders(recoverPath, body, "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"),
  });
  assert.equal(recovered.statusCode, 201);
  assert.equal(recovered.body.recovered, true);
  assert.equal(recovered.body.transfer.id, "trf_recovered_1");
  assert.deepEqual(providerInputs[1], providerInputs[0]);
});

test("gateway recovers after crashing between provider response and journal completion", async () => {
  const durableJournal = createMemoryGatewayJournal();
  let failFirstCompletion = true;
  const journal = {
    ...durableJournal,
    completeOperation(input) {
      if (failFirstCompletion) {
        failFirstCompletion = false;
        throw new Error("simulated crash before durable completion");
      }
      return durableJournal.completeOperation(input);
    },
  };
  let providerCalls = 0;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer(input) {
      providerCalls += 1;
      return {
        id: "trf_crash_recovered",
        reference: input.reference,
        status: "NEW",
        amount: { value: input.amountNaira },
        destination_currency: input.currency,
      };
    },
  };
  const handler = createHandler(flutterwave, {
    journal,
    ambiguousRecoveryEnabled: true,
    providerIdempotencyTtlMs: 86_400_000,
  });
  const body = JSON.stringify(validCreateBody());
  const createPath = "/internal/v1/transfers:create";
  const recoverPath = "/internal/v1/transfers:recover";
  const ambiguous = await requestHandler(handler, {
    path: createPath,
    body,
    headers: signedHeaders(createPath, body, "56565656565656565656565656565656"),
  });
  assert.equal(ambiguous.body.error.dispatchOutcome, "outcome_unknown");
  const recovered = await requestHandler(handler, {
    path: recoverPath,
    body,
    headers: signedHeaders(recoverPath, body, "78787878787878787878787878787878"),
  });
  assert.equal(recovered.statusCode, 201);
  assert.equal(recovered.body.transfer.id, "trf_crash_recovered");
  assert.equal(providerCalls, 2);
});

test("gateway recovery keeps an unproven provider rejection unknown", async () => {
  let calls = 0;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer() {
      calls += 1;
      const error = new Error(calls === 1 ? "response lost" : "credentials changed");
      error.statusCode = calls === 1 ? 500 : 403;
      throw error;
    },
  };
  const handler = createHandler(flutterwave, {
    ambiguousRecoveryEnabled: true,
    providerIdempotencyTtlMs: 86_400_000,
  });
  const body = JSON.stringify(validCreateBody());
  const createPath = "/internal/v1/transfers:create";
  const recoverPath = "/internal/v1/transfers:recover";
  await requestHandler(handler, {
    path: createPath,
    body,
    headers: signedHeaders(createPath, body, "ffffffffffffffffffffffffffffffff"),
  });
  const recovery = await requestHandler(handler, {
    path: recoverPath,
    body,
    headers: signedHeaders(recoverPath, body, "99999999999999999999999999999999"),
  });
  assert.equal(recovery.statusCode, 502);
  assert.equal(recovery.body.error.dispatchOutcome, "outcome_unknown");
  assert.equal(recovery.body.error.recoveryProven, false);
  assert.equal(calls, 2);
});

test("gateway journals a cache-proven recovery rejection as terminal evidence", async () => {
  let calls = 0;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer() {
      calls += 1;
      const error = new Error(calls === 1 ? "response lost" : "original validation rejection");
      error.statusCode = calls === 1 ? 500 : 422;
      if (calls === 2) error.idempotencyCacheHit = true;
      throw error;
    },
  };
  const handler = createHandler(flutterwave, {
    ambiguousRecoveryEnabled: true,
    providerIdempotencyTtlMs: 86_400_000,
  });
  const body = JSON.stringify(validCreateBody());
  const createPath = "/internal/v1/transfers:create";
  const recoverPath = "/internal/v1/transfers:recover";
  await requestHandler(handler, {
    path: createPath,
    body,
    headers: signedHeaders(createPath, body, "abababababababababababababababab"),
  });
  const rejected = await requestHandler(handler, {
    path: recoverPath,
    body,
    headers: signedHeaders(recoverPath, body, "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"),
  });
  assert.equal(rejected.statusCode, 422);
  assert.equal(rejected.body.error.dispatchOutcome, "provider_rejected");
  assert.equal(rejected.body.error.recoveryProven, true);
  const replay = await requestHandler(handler, {
    path: "/internal/v1/transfers:replay",
    body,
    headers: signedHeaders(
      "/internal/v1/transfers:replay",
      body,
      "efefefefefefefefefefefefefefefef"
    ),
  });
  assert.equal(replay.body.replayed, true);
  assert.equal(replay.body.error.dispatchOutcome, "provider_rejected");
  assert.equal(calls, 2);
});

test("gateway never POST-recovers after ninety percent of the confirmed provider TTL", async () => {
  let currentTime = NOW_MS;
  let calls = 0;
  const flutterwave = {
    async getTransferAccessToken() {},
    async createDirectBankTransfer() {
      calls += 1;
      const error = new Error("response lost");
      error.statusCode = 500;
      throw error;
    },
  };
  const handler = createHandler(flutterwave, {
    now: () => currentTime,
    ambiguousRecoveryEnabled: true,
    providerIdempotencyTtlMs: 100_000,
  });
  const body = JSON.stringify(validCreateBody());
  const createPath = "/internal/v1/transfers:create";
  const recoverPath = "/internal/v1/transfers:recover";
  await requestHandler(handler, {
    path: createPath,
    body,
    headers: signedHeaders(createPath, body, "12121212121212121212121212121212"),
  });
  currentTime += 90_000;
  const recovery = await requestHandler(handler, {
    path: recoverPath,
    body,
    headers: signedHeaders(
      recoverPath,
      body,
      "34343434343434343434343434343434",
      currentTime
    ),
  });
  assert.equal(recovery.body.error.code, "RECOVERY_WINDOW_EXPIRED");
  assert.equal(recovery.body.error.dispatchOutcome, "outcome_unknown");
  assert.equal(calls, 1);
});
