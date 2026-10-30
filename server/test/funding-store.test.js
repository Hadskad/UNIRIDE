const test = require("node:test");
const assert = require("node:assert/strict");

const {
  intentIdFor,
  isStaleCreatingIntent,
  publicIntent,
  webhookEventIdFor,
} = require("../fundingStore");

test("funding intent identifiers are deterministic per user request", () => {
  const first = intentIdFor("student_1", "request_123");
  assert.equal(first, intentIdFor("student_1", "request_123"));
  assert.notEqual(first, intentIdFor("student_2", "request_123"));
  assert.match(first, /^fund_[a-f0-9]{64}$/);
});

test("webhook inbox identifiers deduplicate identical provider events", () => {
  const body = { event_id: "event_123", data: { status: "successful" } };
  assert.equal(
    webhookEventIdFor(JSON.stringify(body), body),
    webhookEventIdFor(JSON.stringify(body), body)
  );

  const pending = {
    event: "charge.completed",
    data: { id: 123456, status: "pending" },
  };
  const successful = {
    event: "charge.completed",
    data: { id: 123456, status: "successful" },
  };
  assert.equal(
    webhookEventIdFor(JSON.stringify(pending), pending),
    webhookEventIdFor(JSON.stringify({ data: pending.data, event: pending.event }), pending)
  );
  assert.notEqual(
    webhookEventIdFor(JSON.stringify(pending), pending),
    webhookEventIdFor(JSON.stringify(successful), successful)
  );
});

test("only expired CREATING leases are escalated from the initiation crash window", () => {
  const now = Date.parse("2026-10-30T00:01:00.000Z");
  assert.equal(
    isStaleCreatingIntent(
      {
        status: "INITIATING",
        initiationState: "CREATING",
        creationLeaseExpiresAt: new Date(now - 1),
      },
      now
    ),
    true
  );
  assert.equal(
    isStaleCreatingIntent(
      {
        status: "INITIATING",
        initiationState: "UNKNOWN",
        creationLeaseExpiresAt: new Date(now - 1),
      },
      now
    ),
    false
  );
  assert.equal(
    isStaleCreatingIntent(
      {
        status: "INITIATING",
        initiationState: "CREATING",
        creationLeaseExpiresAt: new Date(now + 1),
      },
      now
    ),
    false
  );
});

test("public funding intent omits provider references and internal leases", () => {
  const response = publicIntent({
    intentId: "fund_123",
    depositId: "deposit_123",
    clientRequestId: "request_123",
    method: "bank_transfer",
    status: "AWAITING_PAYMENT",
    initiationState: "COMPLETE",
    requestedAmount: 1500,
    payableAmount: 1500,
    creditedAmount: null,
    currency: "NGN",
    paymentInstructions: {
      bankName: "Wema Bank",
      accountNumber: "1234567890",
    },
    txRef: "DGF-secret-internal-reference",
    creationLeaseOwner: "api_instance",
  });

  assert.equal(response.intentId, "fund_123");
  assert.equal(Object.hasOwn(response, "txRef"), false);
  assert.equal(Object.hasOwn(response, "creationLeaseOwner"), false);
});
