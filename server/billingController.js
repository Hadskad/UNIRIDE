const crypto = require("crypto");

const { asNonEmptyString, asNumber } = require("./flutterwaveClient");

function constantTimeEquals(left, right) {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyWebhookSignature(req) {
  const secretHash = asNonEmptyString(process.env.FLW_SECRET_HASH);
  if (secretHash == null) {
    throw new Error("Missing FLW_SECRET_HASH.");
  }

  const rawBody = typeof req.rawBody === "string" ? req.rawBody : "";
  const signatureHeader = asNonEmptyString(req.headers["flutterwave-signature"]);
  if (signatureHeader != null) {
    const digest = crypto.createHmac("sha256", secretHash).update(rawBody).digest("base64");
    return constantTimeEquals(digest, signatureHeader);
  }

  const legacyHeader = asNonEmptyString(req.headers["verif-hash"]);
  if (legacyHeader != null) {
    return constantTimeEquals(legacyHeader, secretHash);
  }

  return false;
}

function handleFlutterwaveReturn() {
  return async (_req, res) => {
    return res
      .status(200)
      .type("html")
      .send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Uniride Payment</title>
    <style>
      body { margin:0; font-family: Arial, sans-serif; background:#0A3F7D; color:#fff; display:flex; min-height:100vh; align-items:center; justify-content:center; padding:24px; }
      .card { max-width:420px; width:100%; background:#111318; border-radius:24px; padding:24px; box-sizing:border-box; }
      h1 { margin:0 0 12px; font-size:28px; }
      p { margin:0 0 12px; line-height:1.5; font-weight:600; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>Uniride Payment</h1>
      <p>Your payment return was received.</p>
      <p>Return to the Uniride app to continue.</p>
    </div>
  </body>
</html>`);
  };
}

function handleFlutterwaveWebhook({ billingEvents, logger }) {
  return async (req, res) => {
    try {
      if (!verifyWebhookSignature(req)) {
        return res.status(401).json({ error: "Invalid webhook signature." });
      }
    } catch (e) {
      logger?.error?.({ event: "billing_webhook_signature_failed", err: String(e) });
      return res.status(500).json({ error: "Webhook verification failed." });
    }

    const payload = req.body ?? {};
    const eventType = asNonEmptyString(payload.type) ?? asNonEmptyString(payload.event) ?? "unknown";
    const eventData = payload.data ?? {};
    const now = Date.now();

    try {
      await billingEvents?.insertEvent?.({
        id:
          asNonEmptyString(payload.id) ??
          `bill_evt_${now}_${Math.random().toString(36).slice(2, 10)}`,
        userId: asNonEmptyString(eventData?.meta?.userId) ?? null,
        subscriptionUserId: null,
        eventType,
        provider: "flutterwave",
        txRef: asNonEmptyString(eventData.tx_ref) ?? null,
        flutterwaveTransactionId: asNumber(eventData.id),
        payloadJson: JSON.stringify(payload),
        createdAt: now,
      });
    } catch (e) {
      logger?.error?.({ event: "billing_event_store_failed", err: String(e), eventType });
    }

    return res.status(200).json({ ok: true });
  };
}

module.exports = {
  handleFlutterwaveReturn,
  handleFlutterwaveWebhook,
};
