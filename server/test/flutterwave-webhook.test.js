const crypto = require("node:crypto");
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  verifyFlutterwaveWebhookSignature,
} = require("../flutterwaveWebhook");

test("verifyFlutterwaveWebhookSignature accepts current HMAC signature header", () => {
  const rawBody = JSON.stringify({
    event: "charge.completed",
    data: {
      id: 123456789,
      tx_ref: "UNIRIDE_DEP_student_1_123",
    },
  });
  const secretHash = "test_webhook_secret";
  const signature = crypto
    .createHmac("sha256", secretHash)
    .update(rawBody)
    .digest("base64");

  const valid = verifyFlutterwaveWebhookSignature(
    {
      rawBody,
      headers: {
        "flutterwave-signature": signature,
      },
    },
    { secretHash }
  );

  assert.equal(valid, true);
});

test("verifyFlutterwaveWebhookSignature rejects mismatched signatures", () => {
  const valid = verifyFlutterwaveWebhookSignature(
    {
      rawBody: "{}",
      headers: {
        "flutterwave-signature": "invalid",
      },
    },
    { secretHash: "test_webhook_secret" }
  );

  assert.equal(valid, false);
});

test("verifyFlutterwaveWebhookSignature accepts legacy verif-hash header", () => {
  const valid = verifyFlutterwaveWebhookSignature(
    {
      rawBody: "{}",
      headers: {
        "verif-hash": "test_webhook_secret",
      },
    },
    { secretHash: "test_webhook_secret" }
  );

  assert.equal(valid, true);
});
