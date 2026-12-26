const test = require("node:test");
const assert = require("node:assert/strict");

const {
  intentIdFor,
  isStaleCreatingIntent,
  legacyPreInstructionFailureCode,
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

test("only legacy pre-instruction policy reviews qualify for safe-failure migration", () => {
  assert.equal(
    legacyPreInstructionFailureCode({
      status: "REVIEW_REQUIRED",
      reviewStage: "PRE_INSTRUCTIONS",
      reviewCode: "PROVIDER_INSTRUCTIONS_INVALID",
    }),
    "PROVIDER_INSTRUCTIONS_INVALID"
  );
  assert.equal(
    legacyPreInstructionFailureCode({
      status: "REVIEW_REQUIRED",
      reviewStage: "PRE_INSTRUCTIONS",
      reviewCode: "INITIATION_OUTCOME_UNKNOWN",
    }),
    "INITIATION_RECOVERY_EXHAUSTED"
  );
  assert.equal(
    legacyPreInstructionFailureCode({
      status: "REVIEW_REQUIRED",
      reviewStage: "POST_INSTRUCTIONS",
      reviewCode: "PAYMENT_UNRESOLVED",
    }),
    null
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

test("public reviewed intent exposes only safe support content", () => {
  const response = publicIntent({
    intentId: "fund_review",
    depositId: "deposit_review",
    clientRequestId: "request_review",
    method: "bank_transfer",
    status: "REVIEW_REQUIRED",
    initiationState: "PROVIDER_RESPONSE_INVALID",
    requestedAmount: 1500,
    payableAmount: null,
    creditedAmount: null,
    currency: "NGN",
    txRef: "DGF-support-123",
    reviewReason: "RAW provider payload contained transfer_account=secret",
    reviewCode: "PROVIDER_INSTRUCTIONS_INVALID",
    reviewStage: "PRE_INSTRUCTIONS",
    reviewOpenedAt: new Date("2026-11-03T01:00:00Z"),
    reviewPresentationVersion: 1,
  });

  assert.equal(response.attentionEligible, true);
  assert.equal(response.supportReference, "DGF-support-123");
  assert.equal(response.reviewCode, "PROVIDER_INSTRUCTIONS_INVALID");
  assert.doesNotMatch(response.reviewMessage, /transfer_account|secret|payload/i);
  assert.equal(response.reviewReason, response.reviewMessage);
});

test("public pre-instruction failures expose retry guidance but not diagnostics", () => {
  const invalidInstructions = publicIntent({
    intentId: "fund_invalid",
    depositId: "deposit_invalid",
    clientRequestId: "request_invalid",
    method: "bank_transfer",
    status: "FAILED",
    initiationState: "PROVIDER_RESPONSE_INVALID",
    requestedAmount: 1500,
    currency: "NGN",
    txRef: "DGF-invalid-123",
    failureCode: "PROVIDER_INSTRUCTIONS_INVALID",
    failureReason: "RAW response leaked transfer_account=secret",
  });
  const exhaustedRecovery = publicIntent({
    ...invalidInstructions,
    intentId: "fund_unknown",
    status: "FAILED",
    initiationState: "RECOVERY_EXHAUSTED",
    failureCode: "INITIATION_RECOVERY_EXHAUSTED",
    failureReason: "Internal network diagnostic",
  });

  assert.equal(
    invalidInstructions.failureReason,
    "We couldn't create safe bank details. No account details were shown. Please try again."
  );
  assert.equal(
    exhaustedRecovery.failureReason,
    "We couldn't finish creating bank details. No account details were shown. Please try again."
  );
  assert.equal(Object.hasOwn(invalidInstructions, "failureCode"), false);
  assert.doesNotMatch(invalidInstructions.failureReason, /secret|transfer_account|raw/i);
});

test("public funding receipts retain exact amounts and zero immediate credit", () => {
  const result = publicIntent({ intentId: "fractional", status: "CREDITED", requestedAmount: 1500,
    creditedAmount: 0, grossAmountKobo: 50, digiCampFeeKobo: 0, netDepositKobo: 50,
    remainderBeforeKobo: 25, remainderAfterKobo: 75, currency: "NGN" });
  assert.equal(result.creditedAmount, 0);
  assert.equal(result.grossAmountKobo, 50);
  assert.equal(result.digiCampFeeKobo, 0);
  assert.equal(result.netDepositKobo, 50);
  assert.equal(result.remainderBeforeKobo, 25);
  assert.equal(result.remainderAfterKobo, 75);
});
