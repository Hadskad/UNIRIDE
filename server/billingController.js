const crypto = require("crypto");

const { asNonEmptyString, asNumber } = require("./flutterwaveClient");

function asPositiveInt(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value === "string" && value.trim().length === 0) return fallback;
  const parsed = asNumber(value);
  if (parsed == null) return fallback;
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.trunc(parsed);
}

function asEpochMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value > 1e12) return Math.trunc(value);
    if (value > 1e9) return Math.trunc(value * 1000);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsedNumber = Number(trimmed);
    if (Number.isFinite(parsedNumber)) {
      return asEpochMs(parsedNumber);
    }
    const parsedDate = Date.parse(trimmed);
    return Number.isFinite(parsedDate) ? parsedDate : null;
  }
  return null;
}

function normalizeEmail(value) {
  const email = asNonEmptyString(value);
  if (email == null) return null;
  const lowered = email.toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lowered) ? lowered : null;
}

async function loadBillingConfig({ entitlements }) {
  const amountConfig = await entitlements?.getConfig?.("billing_monthly_amount_naira");
  const planConfig = await entitlements?.getConfig?.("flutterwave_payment_plan_id");

  return {
    amountNaira: asPositiveInt(amountConfig?.valueInt, 1000) ?? 1000,
    paymentPlanId: asPositiveInt(planConfig?.valueInt),
  };
}

function buildPublicBaseUrl(req) {
  const configured = asNonEmptyString(process.env.UNIRIDE_PUBLIC_API_BASE_URL);
  if (configured != null) return configured.replace(/\/+$/, "");

  const forwardedProto = asNonEmptyString(req.headers["x-forwarded-proto"]);
  const protocol = forwardedProto ?? req.protocol ?? "https";
  const host = asNonEmptyString(req.headers["x-forwarded-host"]) ?? asNonEmptyString(req.get("host"));
  if (host == null) {
    throw new Error("Cannot determine public API host.");
  }
  return `${protocol}://${host}`;
}

function normalizeAbsoluteHttpUrl(value) {
  const raw = asNonEmptyString(value);
  if (raw == null) return null;

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/, "");
  } catch (_) {
    return null;
  }
}

function buildStudentWebBaseUrl(req) {
  const configured = normalizeAbsoluteHttpUrl(process.env.UNIRIDE_STUDENT_WEB_BASE_URL);
  if (configured != null) return configured;

  const originHeader = req.headers["origin"];
  const origin =
    typeof originHeader === "string"
      ? originHeader
      : Array.isArray(originHeader)
        ? originHeader[0]
        : null;
  return normalizeAbsoluteHttpUrl(origin);
}

function buildStudentWebSubscriptionUrl(req) {
  const baseUrl = buildStudentWebBaseUrl(req);
  if (baseUrl == null) return null;

  const url = new URL("/subscription", `${baseUrl}/`);
  return url;
}

function buildRedirectUrl(req) {
  const subscriptionUrl = buildStudentWebSubscriptionUrl(req);
  if (subscriptionUrl != null) {
    subscriptionUrl.searchParams.set("billingReturn", "1");
    return subscriptionUrl.toString();
  }

  return `${buildPublicBaseUrl(req)}/billing/flutterwave-return`;
}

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

function addOneMonth(epochMs) {
  const start = new Date(epochMs);
  if (!Number.isFinite(start.getTime())) return null;
  const next = new Date(start.getTime());
  next.setUTCMonth(next.getUTCMonth() + 1);
  return next.getTime();
}

const INITIAL_PENDING_GRACE_PERIOD_MS = 15 * 60 * 1000;

function isSuccessfulTransactionStatus(status) {
  const normalized = asNonEmptyString(status)?.toLowerCase() ?? "";
  return normalized === "successful" || normalized === "success";
}

function isPendingTransactionStatus(status) {
  const normalized = asNonEmptyString(status)?.toLowerCase() ?? "";
  return normalized === "pending";
}

function isFailedTransactionStatus(status) {
  const normalized = asNonEmptyString(status)?.toLowerCase() ?? "";
  return (
    normalized === "failed" ||
    normalized === "cancelled" ||
    normalized === "canceled" ||
    normalized === "declined" ||
    normalized === "abandoned" ||
    normalized === "expired" ||
    normalized === "error"
  );
}

function subscriptionProvidesAccess(subscription, now = Date.now()) {
  if (!subscription) return false;
  const status = asNonEmptyString(subscription.status)?.toLowerCase() ?? "inactive";
  if (status === "active") return true;
  if (status === "cancelled") {
    const currentPeriodEnd = asPositiveInt(subscription.currentPeriodEnd);
    return currentPeriodEnd != null && currentPeriodEnd > now;
  }
  return false;
}

function normalizeVerifiedTransaction(data) {
  if (data == null || typeof data !== "object") return null;
  const customer = typeof data.customer === "object" && data.customer != null ? data.customer : {};
  const meta = typeof data.meta === "object" && data.meta != null ? data.meta : {};

  return {
    transactionId: asPositiveInt(data.id),
    txRef: asNonEmptyString(data.tx_ref),
    amount: asNumber(data.amount),
    currency: asNonEmptyString(data.currency),
    status: asNonEmptyString(data.status),
    billingEmail: normalizeEmail(customer.email),
    customerId: asPositiveInt(customer.id),
    customerName: asNonEmptyString(customer.name),
    customerPhone: asNonEmptyString(customer.phone_number),
    subscriptionId:
      asPositiveInt(data.subscription_id) ??
      asPositiveInt(data.subscription?.id) ??
      asPositiveInt(data.subscriptions_id),
    paymentPlanId:
      asPositiveInt(data.payment_plan) ??
      asPositiveInt(data.plan) ??
      asPositiveInt(data.plan_id),
    userId: asNonEmptyString(meta.userId) ?? asNonEmptyString(meta.user_id),
    chargedAt:
      asEpochMs(data.created_at) ??
      asEpochMs(data.createdAt) ??
      asEpochMs(data.paid_at),
  };
}

function normalizeProviderSubscription(data) {
  if (data == null || typeof data !== "object") return null;
  const customer = typeof data.customer === "object" && data.customer != null ? data.customer : {};
  return {
    id: asPositiveInt(data.id),
    status: asNonEmptyString(data.status)?.toLowerCase() ?? null,
    customerId: asPositiveInt(data.customer_id) ?? asPositiveInt(customer.id),
    customerEmail: normalizeEmail(data.customer_email ?? customer.email),
    planId: asPositiveInt(data.plan) ?? asPositiveInt(data.payment_plan) ?? asPositiveInt(data.plan_id),
    createdAt: asEpochMs(data.created_at) ?? asEpochMs(data.createdAt),
    cancelledAt:
      asEpochMs(data.cancelled_at) ??
      asEpochMs(data.cancelledAt) ??
      asEpochMs(data.canceled_at),
  };
}

function toBillingStatus(subscription, amountNaira) {
  const status = asNonEmptyString(subscription?.status) ?? "inactive";
  return {
    status,
    billingEmail: subscription?.billingEmail ?? null,
    hasActiveSubscription: status === "active",
    hasSubscriptionAccess: subscriptionProvidesAccess(subscription),
    currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
    startedAt: subscription?.startedAt ?? null,
    cancelledAt: subscription?.cancelledAt ?? null,
    amountNaira,
  };
}

async function resolveSubscriptionMatch({
  subscriptions,
  userId,
  txRef,
  subscriptionId,
  billingEmail,
}) {
  const byUserId = asNonEmptyString(userId);
  if (byUserId != null) {
    const row = await subscriptions.getByUserId(byUserId);
    if (row) return row;
  }

  const bySubscriptionId = asPositiveInt(subscriptionId);
  if (bySubscriptionId != null) {
    const row = await subscriptions.getByFlutterwaveSubscriptionId(bySubscriptionId);
    if (row) return row;
  }

  const byTxRef = asNonEmptyString(txRef);
  if (byTxRef != null) {
    const row = await subscriptions.getByTxRef(byTxRef);
    if (row) return row;
  }

  const byEmail = normalizeEmail(billingEmail);
  if (byEmail != null) {
    const row = await subscriptions.getByBillingEmail(byEmail);
    if (row) return row;
  }

  return null;
}

function getBillingStatus({ subscriptions, entitlements }) {
  return async (req, res) => {
    const userId = req.user?.uid ?? null;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    try {
      const [subscription, config] = await Promise.all([
        subscriptions.getByUserId(userId),
        loadBillingConfig({ entitlements }),
      ]);
      return res.status(200).json(toBillingStatus(subscription, config.amountNaira));
    } catch (_) {
      return res.status(500).json({ error: "Failed to load billing status." });
    }
  };
}

function createSubscribeSession({ subscriptions, entitlements, flutterwave, logger }) {
  return async (req, res) => {
    if (!flutterwave) {
      return res.status(503).json({ error: "Billing is not configured right now. Please try again later." });
    }

    const userId = req.user?.uid ?? null;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    const billingEmail = normalizeEmail(req.body?.billingEmail);
    if (billingEmail == null) {
      return res.status(400).json({ error: "A valid billing email is required." });
    }

    let config;
    try {
      const [existingSubscription, nextConfig] = await Promise.all([
        subscriptions.getByUserId(userId),
        loadBillingConfig({ entitlements }),
      ]);
      if ((existingSubscription?.status ?? "").toString() === "active") {
        return res.status(409).json({ error: "Subscription is already active." });
      }
      config = nextConfig;
    } catch (_) {
      return res.status(500).json({ error: "Failed to load billing configuration." });
    }

    if (config.paymentPlanId == null) {
      return res.status(503).json({ error: "Billing is not configured right now. Please try again later." });
    }

    const txRef = `uniride_sub_${userId}_${Date.now()}`;
    const now = Date.now();

    try {
      const checkout = await flutterwave.initializeSubscriptionPayment({
        txRef,
        amountNaira: config.amountNaira,
        billingEmail,
        paymentPlanId: config.paymentPlanId,
        redirectUrl: buildRedirectUrl(req),
        customerName: asNonEmptyString(req.user?.name) ?? "Uniride User",
        customerPhone: asNonEmptyString(req.user?.phone_number),
        meta: {
          userId,
          purpose: "uniride_pro_subscription",
        },
      });

      await subscriptions.upsert({
        userId,
        billingEmail,
        status: "pending",
        provider: "flutterwave",
        paymentPlanId: config.paymentPlanId,
        flutterwaveSubscriptionId: null,
        flutterwaveCustomerId: null,
        lastTxRef: txRef,
        startedAt: null,
        currentPeriodEnd: null,
        cancelledAt: null,
        createdAt: now,
        updatedAt: now,
      });

      logger?.info?.({ event: "billing_checkout_created", userId, txRef });

      return res.status(200).json({
        checkoutUrl: checkout.checkoutUrl,
        txRef,
        amountNaira: config.amountNaira,
      });
    } catch (e) {
      logger?.error?.({ event: "billing_checkout_failed", userId, err: String(e) });
      return res.status(502).json({ error: "Could not start Flutterwave checkout." });
    }
  };
}

async function syncSubscriptionState({ subscriptions, entitlements, flutterwave, userId }) {
  const config = await loadBillingConfig({ entitlements });
  const existing = await subscriptions.getByUserId(userId);
  if (!existing) {
    return toBillingStatus(null, config.amountNaira);
  }

  let providerSubscription = null;
  if (flutterwave && existing.flutterwaveSubscriptionId != null) {
    try {
      const all = await flutterwave.listSubscriptions();
      providerSubscription = all
        .map(normalizeProviderSubscription)
        .filter(Boolean)
        .find((item) => item.id === existing.flutterwaveSubscriptionId) ?? null;
    } catch (_) {}
  }

  let verifiedTransaction = null;
  if (flutterwave && existing.lastTxRef) {
    try {
      verifiedTransaction = normalizeVerifiedTransaction(
        await flutterwave.verifyTransactionByReference(existing.lastTxRef)
      );
    } catch (_) {}
  }

  const chargedAt = verifiedTransaction?.chargedAt ?? existing.startedAt ?? Date.now();
  const computedPeriodEnd = addOneMonth(chargedAt);
  const currentPeriodEnd =
    asPositiveInt(existing.currentPeriodEnd) ??
    providerSubscription?.currentPeriodEnd ??
    computedPeriodEnd;
  const providerStatus = providerSubscription?.status;
  const localStatus = asNonEmptyString(existing.status)?.toLowerCase() ?? "inactive";
  const verifiedStatus = asNonEmptyString(verifiedTransaction?.status)?.toLowerCase() ?? null;
  const isRetryablePendingCheckout =
    localStatus === "pending" &&
    providerSubscription == null &&
    !subscriptionProvidesAccess(existing) &&
    asPositiveInt(existing.flutterwaveSubscriptionId) == null;
  const pendingUpdatedAt = asPositiveInt(existing.updatedAt) ?? asPositiveInt(existing.createdAt) ?? Date.now();
  const isInitialPendingStale =
    isRetryablePendingCheckout &&
    Date.now() - pendingUpdatedAt >= INITIAL_PENDING_GRACE_PERIOD_MS;
  const nextStatus =
    providerStatus === "cancelled" || providerStatus === "deactivated"
      ? "cancelled"
      : providerStatus === "active" || isSuccessfulTransactionStatus(verifiedStatus)
        ? "active"
        : isFailedTransactionStatus(verifiedStatus) && isRetryablePendingCheckout
          ? "inactive"
          : isFailedTransactionStatus(verifiedStatus)
          ? "past_due"
          : localStatus;

  if (nextStatus === "active") {
    const updated = await subscriptions.markActive({
      userId: existing.userId,
      billingEmail:
        verifiedTransaction?.billingEmail ??
        providerSubscription?.customerEmail ??
        existing.billingEmail,
      paymentPlanId:
        verifiedTransaction?.paymentPlanId ??
        providerSubscription?.planId ??
        existing.paymentPlanId,
      flutterwaveSubscriptionId:
        verifiedTransaction?.subscriptionId ??
        providerSubscription?.id ??
        existing.flutterwaveSubscriptionId,
      flutterwaveCustomerId:
        verifiedTransaction?.customerId ??
        providerSubscription?.customerId ??
        existing.flutterwaveCustomerId,
      lastTxRef: verifiedTransaction?.txRef ?? existing.lastTxRef,
      startedAt: existing.startedAt ?? chargedAt,
      currentPeriodEnd,
      updatedAt: Date.now(),
    });
    return toBillingStatus(updated, config.amountNaira);
  }

  if (nextStatus === "cancelled") {
    const updated = await subscriptions.markCancelled({
      userId: existing.userId,
      updatedAt: Date.now(),
      cancelledAt: providerSubscription?.cancelledAt ?? Date.now(),
    });
    return toBillingStatus(
      {
        ...updated,
        currentPeriodEnd: updated?.currentPeriodEnd ?? currentPeriodEnd,
      },
      config.amountNaira
    );
  }

  if (nextStatus === "inactive") {
    const updated = await subscriptions.markInactive({
      userId: existing.userId,
      updatedAt: Date.now(),
    });
    return toBillingStatus(updated, config.amountNaira);
  }

  if (nextStatus === "past_due") {
    const updated = await subscriptions.markPastDue({
      userId: existing.userId,
      updatedAt: Date.now(),
    });
    return toBillingStatus(updated, config.amountNaira);
  }

  if (
    localStatus === "pending" &&
    providerSubscription == null &&
    verifiedTransaction == null
  ) {
    const updated = await subscriptions.markInactive({
      userId: existing.userId,
      updatedAt: Date.now(),
    });
    return toBillingStatus(updated, config.amountNaira);
  }

  if (
    localStatus === "pending" &&
    providerSubscription == null &&
    isPendingTransactionStatus(verifiedStatus)
  ) {
    if (isInitialPendingStale) {
      const updated = await subscriptions.markInactive({
        userId: existing.userId,
        updatedAt: Date.now(),
      });
      return toBillingStatus(updated, config.amountNaira);
    }
    return toBillingStatus(existing, config.amountNaira);
  }

  return toBillingStatus(existing, config.amountNaira);
}

function handleFlutterwaveReturn({ entitlements }) {
  return async (req, res) => {
    const studentWebUrl = buildStudentWebSubscriptionUrl(req);
    if (studentWebUrl != null) {
      studentWebUrl.searchParams.set("billingReturn", "1");

      const allowedQueryParams = ["status", "tx_ref", "transaction_id"];
      for (const key of allowedQueryParams) {
        const value = asNonEmptyString(req.query?.[key]);
        if (value != null) {
          studentWebUrl.searchParams.set(key, value);
        }
      }

      return res.redirect(302, studentWebUrl.toString());
    }

    let amountNaira = 1000;
    try {
      const config = await loadBillingConfig({ entitlements });
      amountNaira = config.amountNaira;
    } catch (_) {}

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
      .price { color:#F2C14E; font-weight:800; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>Uniride Pro</h1>
      <p class="price">NGN ${amountNaira.toLocaleString("en-NG")} / month</p>
      <p>Your payment is being verified.</p>
      <p>Return to the Uniride app. Access will update automatically once verification completes.</p>
    </div>
  </body>
</html>`);
  };
}

function cancelSubscription({ subscriptions, entitlements, flutterwave, logger }) {
  return async (req, res) => {
    if (!flutterwave) {
      return res.status(503).json({ error: "Billing is not configured right now." });
    }

    const userId = req.user?.uid ?? null;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    let subscription = null;
    try {
      subscription = await subscriptions.getByUserId(userId);
    } catch (_) {
      return res.status(500).json({ error: "Failed to load subscription." });
    }

    if (!subscription || subscription.flutterwaveSubscriptionId == null) {
      return res.status(404).json({ error: "No cancellable subscription found." });
    }

    try {
      await flutterwave.cancelSubscription(subscription.flutterwaveSubscriptionId);
      await subscriptions.markCancelled({
        userId,
        updatedAt: Date.now(),
        cancelledAt: Date.now(),
      });
      const status = await syncSubscriptionState({
        subscriptions,
        entitlements,
        flutterwave,
        userId,
      });
      logger?.info?.({ event: "billing_subscription_cancel_requested", userId });
      return res.status(200).json(status);
    } catch (e) {
      logger?.error?.({ event: "billing_subscription_cancel_failed", userId, err: String(e) });
      return res.status(502).json({ error: "Could not cancel subscription right now." });
    }
  };
}

function refreshSubscription({ subscriptions, entitlements, flutterwave, logger }) {
  return async (req, res) => {
    if (!flutterwave) {
      return res.status(503).json({ error: "Billing is not configured right now." });
    }

    const userId = req.user?.uid ?? null;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    try {
      const status = await syncSubscriptionState({
        subscriptions,
        entitlements,
        flutterwave,
        userId,
      });
      logger?.info?.({ event: "billing_subscription_refreshed", userId, status: status.status });
      return res.status(200).json(status);
    } catch (e) {
      logger?.error?.({ event: "billing_subscription_refresh_failed", userId, err: String(e) });
      return res.status(500).json({ error: "Could not refresh subscription status." });
    }
  };
}

function handleFlutterwaveWebhook({ subscriptions, billingEvents, entitlements, flutterwave, logger }) {
  return async (req, res) => {
    if (!flutterwave) {
      return res.status(503).json({ error: "Billing is not configured right now." });
    }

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
      await billingEvents.insertEvent({
        id:
          asNonEmptyString(payload.id) ??
          `bill_evt_${now}_${Math.random().toString(36).slice(2, 10)}`,
        userId: asNonEmptyString(eventData?.meta?.userId) ?? null,
        subscriptionUserId: null,
        eventType,
        provider: "flutterwave",
        txRef: asNonEmptyString(eventData.tx_ref) ?? null,
        flutterwaveTransactionId: asPositiveInt(eventData.id),
        payloadJson: JSON.stringify(payload),
        createdAt: now,
      });
    } catch (e) {
      logger?.error?.({ event: "billing_event_store_failed", err: String(e), eventType });
    }

    try {
      if (eventType === "charge.completed") {
        const config = await loadBillingConfig({ entitlements });
        const verifiedRaw =
          asPositiveInt(eventData.id) != null
            ? await flutterwave.verifyTransactionById(eventData.id)
            : await flutterwave.verifyTransactionByReference(eventData.tx_ref);
        const verified = normalizeVerifiedTransaction(verifiedRaw);

        if (
          verified == null ||
          verified.status?.toLowerCase() !== "successful" ||
          verified.amount !== config.amountNaira ||
          verified.currency?.toUpperCase() !== "NGN"
        ) {
          logger?.warn?.({ event: "billing_charge_ignored", reason: "verification_mismatch" });
          return res.status(200).json({ ok: true });
        }

        const subscription = await resolveSubscriptionMatch({
          subscriptions,
          userId: verified.userId,
          txRef: verified.txRef,
          subscriptionId: verified.subscriptionId,
          billingEmail: verified.billingEmail,
        });
        const matchedSubscription =
          subscription ??
          (verified.userId && verified.billingEmail
            ? await subscriptions.upsert({
                userId: verified.userId,
                billingEmail: verified.billingEmail,
                status: "pending",
                provider: "flutterwave",
                paymentPlanId: verified.paymentPlanId ?? config.paymentPlanId,
                flutterwaveSubscriptionId: verified.subscriptionId ?? null,
                flutterwaveCustomerId: verified.customerId ?? null,
                lastTxRef: verified.txRef ?? null,
                startedAt: null,
                currentPeriodEnd: null,
                cancelledAt: null,
                createdAt: now,
                updatedAt: now,
              })
            : null);
        if (!matchedSubscription) {
          logger?.warn?.({
            event: "billing_charge_unmatched",
            txRef: verified.txRef,
            billingEmail: verified.billingEmail,
          });
          return res.status(200).json({ ok: true });
        }

        await subscriptions.markActive({
          userId: matchedSubscription.userId,
          billingEmail: verified.billingEmail ?? matchedSubscription.billingEmail,
          paymentPlanId: verified.paymentPlanId ?? matchedSubscription.paymentPlanId,
          flutterwaveSubscriptionId:
            verified.subscriptionId ?? matchedSubscription.flutterwaveSubscriptionId ?? null,
          flutterwaveCustomerId: verified.customerId ?? matchedSubscription.flutterwaveCustomerId ?? null,
          lastTxRef: verified.txRef ?? matchedSubscription.lastTxRef,
          startedAt: matchedSubscription.startedAt ?? verified.chargedAt ?? now,
          currentPeriodEnd:
            addOneMonth(verified.chargedAt ?? now) ??
            matchedSubscription.currentPeriodEnd ??
            null,
          updatedAt: now,
        });

        logger?.info?.({
          event: "billing_subscription_activated",
          userId: matchedSubscription.userId,
          txRef: verified.txRef,
        });
      } else if (
        eventType === "subscription.cancelled" ||
        eventType === "subscription.disabled" ||
        eventType === "subscription.expired"
      ) {
        const subscription = await resolveSubscriptionMatch({
          subscriptions,
          userId: asNonEmptyString(eventData?.meta?.userId),
          txRef: asNonEmptyString(eventData.tx_ref),
          subscriptionId: asPositiveInt(eventData.id) ?? asPositiveInt(eventData.subscription_id),
          billingEmail: normalizeEmail(eventData?.customer?.email ?? eventData?.email),
        });

        if (subscription) {
          await subscriptions.markCancelled({
            userId: subscription.userId,
            updatedAt: now,
            cancelledAt: now,
          });
          logger?.info?.({ event: "billing_subscription_cancelled", userId: subscription.userId });
        }
      } else if (eventType === "charge.failed") {
        const subscription = await resolveSubscriptionMatch({
          subscriptions,
          userId: asNonEmptyString(eventData?.meta?.userId),
          txRef: asNonEmptyString(eventData.tx_ref),
          subscriptionId: asPositiveInt(eventData.subscription_id),
          billingEmail: normalizeEmail(eventData?.customer?.email),
        });

        if (subscription) {
          const localStatus = asNonEmptyString(subscription.status)?.toLowerCase() ?? "inactive";
          if (localStatus === "pending" && !subscriptionProvidesAccess(subscription, now)) {
            await subscriptions.markInactive({
              userId: subscription.userId,
              updatedAt: now,
            });
            logger?.info?.({ event: "billing_subscription_reset_after_failed_checkout", userId: subscription.userId });
          } else {
            await subscriptions.markPastDue({
              userId: subscription.userId,
              updatedAt: now,
            });
            logger?.info?.({ event: "billing_subscription_past_due", userId: subscription.userId });
          }
        }
      }
    } catch (e) {
      logger?.error?.({ event: "billing_webhook_processing_failed", err: String(e), eventType });
      return res.status(500).json({ error: "Failed to process billing webhook." });
    }

    return res.status(200).json({ ok: true });
  };
}

module.exports = {
  loadBillingConfig,
  getBillingStatus,
  createSubscribeSession,
  cancelSubscription,
  refreshSubscription,
  handleFlutterwaveReturn,
  handleFlutterwaveWebhook,
};
