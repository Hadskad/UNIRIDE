const test = require("node:test");
const assert = require("node:assert/strict");

const { handleFlutterwaveDepositWebhook } = require("../walletController");
const { invokeHandler, createTestLogger } = require("../test-support/helpers");

test("V4 charge.completed webhooks are durably queued before acknowledgment", async () => {
  let received;
  const handler = handleFlutterwaveDepositWebhook({
    wallets: {},
    permanentFunding: {
      async recordWebhookEvent(input) {
        received = input;
        return {
          eventId: "flw_v4_event_123",
          chargeId: "chg_123456",
          duplicate: false,
        };
      },
    },
    verifyWebhookSignature: () => true,
    logger: createTestLogger(),
  });
  const body = {
    id: "evt_123",
    type: "charge.completed",
    data: { id: "chg_123456" },
  };
  const response = await invokeHandler(handler, { body });

  assert.deepEqual(received, { body });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, {
    success: true,
    queued: true,
    eventId: "flw_v4_event_123",
    status: "verification_queued",
  });
});

test("V4 webhook returns 503 when durable inbox persistence fails", async () => {
  const handler = handleFlutterwaveDepositWebhook({
    wallets: {},
    permanentFunding: {
      async recordWebhookEvent() {
        throw new Error("Firestore unavailable");
      },
    },
    verifyWebhookSignature: () => true,
    logger: createTestLogger(),
  });
  const response = await invokeHandler(handler, {
    body: {
      type: "charge.completed",
      data: { id: "chg_123456" },
    },
  });

  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.body, {
    error: "Unable to persist payment webhook.",
  });
});
