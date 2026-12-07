const assert = require("node:assert/strict");
const test = require("node:test");

const {
  decodeHmacSecret,
  signGatewayRequest,
  verifyGatewayRequest,
} = require("../payoutGatewayAuth");
const {
  GATEWAY_TRANSPORT,
  PayoutGatewayError,
  createPayoutGatewayClient,
  createProviderIdempotencyKey,
  transferToProviderShape,
} = require("../payoutGatewayClient");
const { configureWithdrawalProvider } = require("../withdrawalProvider");

const HMAC_SECRET = Buffer.alloc(32, 7).toString("base64");

test("payout gateway signatures authenticate the exact method, path, and body", () => {
  const rawBody = JSON.stringify({ amountNaira: 990 });
  const headers = signGatewayRequest({
    keyId: "v1",
    secret: HMAC_SECRET,
    timestamp: "1786800000000",
    nonce: "0123456789abcdef0123456789abcdef",
    method: "POST",
    path: "/internal/v1/transfers:create",
    rawBody,
  });

  assert.equal(
    verifyGatewayRequest({
      headers,
      method: "POST",
      path: "/internal/v1/transfers:create",
      rawBody,
      keys: new Map([["v1", decodeHmacSecret(HMAC_SECRET)]]),
      nowMs: 1786800000000,
    }).ok,
    true
  );
  assert.equal(
    verifyGatewayRequest({
      headers,
      method: "POST",
      path: "/internal/v1/transfers:create",
      rawBody: JSON.stringify({ amountNaira: 1000 }),
      keys: new Map([["v1", decodeHmacSecret(HMAC_SECRET)]]),
      nowMs: 1786800000000,
    }).reason,
    "body_digest"
  );
});

test("provider idempotency keys are deterministic and Flutterwave-v4 safe", () => {
  const first = createProviderIdempotencyKey({
    withdrawalId: "UNIRIDEWDdriver120260815abc123",
    operation: "create",
    attemptIdentity: "1",
  });
  const replay = createProviderIdempotencyKey({
    withdrawalId: "UNIRIDEWDdriver120260815abc123",
    operation: "create",
    attemptIdentity: "1",
  });
  const retry = createProviderIdempotencyKey({
    withdrawalId: "UNIRIDEWDdriver120260815abc123",
    operation: "retry",
    attemptIdentity: "2",
  });

  assert.equal(first, replay);
  assert.notEqual(first, retry);
  assert.match(first, /^[A-Za-z0-9]{12,255}$/);
});

test("payout gateway client preserves missing provider amounts as incomplete", () => {
  const transfer = transferToProviderShape(
    {
      id: "trf_123",
      reference: "UNIRIDEWDdriver120260815abc123",
      status: "PENDING",
      amount: null,
      currency: null,
    },
    "GWrequest123"
  );

  assert.equal(transfer.amount, null);
  assert.equal(transfer.destination_currency, null);
});

test("payout gateway client signs create commands and returns provider-compatible data", async () => {
  const requests = [];
  const client = createPayoutGatewayClient({
    baseUrl: "https://digicamp-payout-service.fly.dev",
    keyId: "v1",
    hmacSecret: HMAC_SECRET,
    now: () => 1786800000000,
    randomNonce: () => "0123456789abcdef0123456789abcdef",
    request: async (request) => {
      requests.push(request);
      const parsed = JSON.parse(request.rawBody);
      const verification = verifyGatewayRequest({
        headers: request.headers,
        method: request.method,
        path: new URL(request.url).pathname,
        rawBody: request.rawBody,
        keys: new Map([["v1", decodeHmacSecret(HMAC_SECRET)]]),
        nowMs: 1786800000000,
      });
      assert.equal(verification.ok, true);
      assert.equal(parsed.amountNaira, 990);
      assert.equal(parsed.accountNumber, "0123456789");
      return {
        statusCode: 201,
        body: {
          gatewayRequestId: "GW0123456789abcdef0123456789abcdef",
          transfer: {
            id: "trf_123",
            reference: parsed.reference,
            status: "NEW",
            amount: 990,
            currency: "NGN",
          },
        },
      };
    },
  });

  const transfer = await client.createDirectBankTransfer({
    accountBank: "058",
    accountNumber: "0123456789",
    amountNaira: 990,
    currency: "NGN",
    callbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    narration: "UniRide Driver Withdrawal",
    reference: "UNIRIDEWDdriver120260815abc123",
    idempotencyKey: "UNIRIDEWD1234567890abcdef",
    traceId: "UNIRIDEWDdriver120260815abc123",
    meta: {
      withdrawalId: "withdrawal_123456",
      attemptId: "withdrawal_123456_attempt_1",
    },
  });

  assert.equal(requests.length, 1);
  assert.equal(transfer.id, "trf_123");
  assert.equal(transfer.amount.value, 990);
  assert.equal(client.providerTransport, GATEWAY_TRANSPORT);
});

test("payout gateway client classifies ambiguous create network failures and opens its circuit", async () => {
  let nowMs = 1786800000000;
  const client = createPayoutGatewayClient({
    baseUrl: "https://digicamp-payout-service.fly.dev",
    keyId: "v1",
    hmacSecret: HMAC_SECRET,
    now: () => nowMs,
    randomNonce: () => "0123456789abcdef0123456789abcdef",
    request: async () => {
      throw new Error("timeout");
    },
  });
  const input = {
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
  };

  for (let index = 0; index < 3; index += 1) {
    await assert.rejects(
      client.createDirectBankTransfer(input),
      (error) =>
        error instanceof PayoutGatewayError && error.dispatchOutcome === "outcome_unknown"
    );
    nowMs += 1;
  }
  assert.equal(client.canDispatchTransfer(), false);
  await assert.rejects(
    client.createDirectBankTransfer(input),
    (error) => error.code === "GATEWAY_CIRCUIT_OPEN" && error.dispatchOutcome === "not_sent"
  );
});

test("payout gateway client exposes recovery only when enabled and requires gateway capability", async () => {
  const paths = [];
  const input = {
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
  };
  const client = createPayoutGatewayClient({
    baseUrl: "https://digicamp-payout-service.fly.dev",
    keyId: "v1",
    hmacSecret: HMAC_SECRET,
    ambiguousRecoveryEnabled: true,
    now: () => 1786800000000,
    randomNonce: () => "0123456789abcdef0123456789abcdef",
    request: async (request) => {
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path === "/internal/v1/readiness") {
        return { statusCode: 200, body: { status: "ready", capabilities: [] } };
      }
      return {
        statusCode: 201,
        body: {
          gatewayRequestId: "GWrecovery123",
          transfer: {
            id: "trf_recovered_1",
            reference: input.reference,
            status: "NEW",
            amount: 990,
            currency: "NGN",
          },
        },
      };
    },
  });

  assert.equal(typeof client.recoverDirectBankTransfer, "function");
  const transfer = await client.recoverDirectBankTransfer(input);
  assert.equal(transfer.id, "trf_recovered_1");
  assert.equal(paths[0], "/internal/v1/transfers:recover");
  await assert.rejects(
    client.checkReadiness(),
    (error) => error.code === "GATEWAY_CAPABILITY_MISSING"
  );

  const disabled = createPayoutGatewayClient({
    baseUrl: "https://digicamp-payout-service.fly.dev",
    keyId: "v1",
    hmacSecret: HMAC_SECRET,
    request: async () => ({ statusCode: 200, body: {} }),
  });
  assert.equal(disabled.recoverDirectBankTransfer, undefined);
});

test("payout gateway client preserves recovery proof and bounded retry guidance", async () => {
  const client = createPayoutGatewayClient({
    baseUrl: "https://digicamp-payout-service.fly.dev",
    keyId: "v1",
    hmacSecret: HMAC_SECRET,
    ambiguousRecoveryEnabled: true,
    request: async () => ({
      statusCode: 422,
      body: {
        error: {
          code: "PROVIDER_REJECTED",
          message: "Original request was rejected.",
          dispatchOutcome: "provider_rejected",
          retryable: false,
          recoveryProven: true,
          retryAfterMs: 30_000,
        },
      },
    }),
  });
  await assert.rejects(
    client.recoverDirectBankTransfer({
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
    }),
    (error) =>
      error.recoveryProven === true &&
      error.retryAfterMs === 30_000 &&
      error.dispatchOutcome === "provider_rejected"
  );
});

test("withdrawal provider composition keeps payment methods but fails closed for transfers", () => {
  const payment = async () => "payment";
  const loggerEntries = [];
  const configured = configureWithdrawalProvider({
    flutterwave: {
      initializeWalletDepositPayment: payment,
      createDirectBankTransfer: async () => "unsafe direct transfer",
    },
    env: { WITHDRAWAL_PROVIDER_TRANSPORT: "fly_gateway_v1" },
    logger: { error: (entry) => loggerEntries.push(entry) },
  });

  assert.equal(configured.initializeWalletDepositPayment, payment);
  assert.equal(configured.createDirectBankTransfer, undefined);
  assert.equal(loggerEntries[0].event, "payout_gateway_configuration_invalid");
});
