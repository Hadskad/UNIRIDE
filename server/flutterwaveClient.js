const https = require("https");
const { URL } = require("url");

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function requestJson({ method, url, headers, body }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const payload = body == null ? null : JSON.stringify(body);
    const request = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: {
          Accept: "application/json",
          ...(payload == null
            ? {}
            : {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
              }),
          ...(headers ?? {}),
        },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsedBody = null;
          if (text.trim().length > 0) {
            try {
              parsedBody = JSON.parse(text);
            } catch (_) {
              parsedBody = null;
            }
          }

          if ((response.statusCode ?? 500) >= 400) {
            const message =
              parsedBody?.message ||
              parsedBody?.error ||
              `Flutterwave request failed with ${response.statusCode}.`;
            const error = new Error(message);
            error.statusCode = response.statusCode;
            error.responseBody = parsedBody;
            return reject(error);
          }

          return resolve({
            statusCode: response.statusCode ?? 200,
            body: parsedBody,
          });
        });
      }
    );

    request.on("error", reject);
    request.setTimeout(15000, () => request.destroy(new Error("Flutterwave request timed out.")));
    if (payload != null) request.write(payload);
    request.end();
  });
}

function createFlutterwaveClient({
  secretKey,
  logger,
  apiBaseUrl = "https://api.flutterwave.com/v3",
  request = requestJson,
} = {}) {
  const key = asNonEmptyString(secretKey);
  if (key == null) {
    throw new Error("Missing Flutterwave secret key.");
  }

  async function initializeSubscriptionPayment({
    txRef,
    amountNaira,
    billingEmail,
    paymentPlanId,
    redirectUrl,
    customerName,
    customerPhone,
    meta,
  }) {
    const url = `${apiBaseUrl}/payments`;
    const response = await request({
      method: "POST",
      url,
      headers: {
        Authorization: `Bearer ${key}`,
      },
      body: {
        tx_ref: txRef,
        amount: amountNaira,
        currency: "NGN",
        redirect_url: redirectUrl,
        payment_plan: paymentPlanId,
        customer: {
          email: billingEmail,
          name: customerName,
          phone_number: customerPhone ?? undefined,
        },
        customizations: {
          title: "Uniride Pro",
          description: "Monthly Uniride Pro subscription",
        },
        meta: meta ?? undefined,
      },
    });

    const checkoutUrl = asNonEmptyString(response.body?.data?.link);
    if (checkoutUrl == null) {
      throw new Error("Flutterwave did not return a checkout link.");
    }

    return {
      checkoutUrl,
      raw: response.body,
    };
  }

  async function initializeWalletDepositPayment({
    txRef,
    amountNaira,
    redirectUrl,
    customerEmail,
    customerName,
    customerPhone,
    meta,
    paymentOptions = "card, banktransfer, ussd",
  }) {
    const reference = asNonEmptyString(txRef);
    const redirect = asNonEmptyString(redirectUrl);
    const email = asNonEmptyString(customerEmail);
    const amount = asNumber(amountNaira);

    if (reference == null) {
      throw new Error("Invalid Flutterwave tx_ref.");
    }
    if (amount == null || amount <= 0) {
      throw new Error("Invalid Flutterwave payment amount.");
    }
    if (redirect == null) {
      throw new Error("Missing Flutterwave redirect URL.");
    }
    if (email == null) {
      throw new Error("Missing Flutterwave customer email.");
    }

    const customer = {
      email,
    };
    const name = asNonEmptyString(customerName);
    const phone = asNonEmptyString(customerPhone);
    if (name != null) customer.name = name;
    if (phone != null) customer.phonenumber = phone;

    const body = {
      tx_ref: reference,
      amount,
      currency: "NGN",
      redirect_url: redirect,
      payment_options: paymentOptions,
      customer,
      customizations: {
        title: "UniRide Wallet Deposit",
        description: "Fund your UniRide wallet",
      },
      meta: meta ?? undefined,
    };

    const response = await request({
      method: "POST",
      url: `${apiBaseUrl}/payments`,
      headers: {
        Authorization: `Bearer ${key}`,
      },
      body,
    });

    const paymentLink = asNonEmptyString(response.body?.data?.link);
    if (paymentLink == null) {
      throw new Error("Flutterwave did not return a checkout link.");
    }

    return {
      paymentLink,
      raw: response.body,
    };
  }

  async function verifyTransactionById(transactionId) {
    const id = asNumber(transactionId);
    if (id == null || id <= 0) {
      throw new Error("Invalid Flutterwave transaction id.");
    }

    const response = await request({
      method: "GET",
      url: `${apiBaseUrl}/transactions/${id}/verify`,
      headers: {
        Authorization: `Bearer ${key}`,
      },
    });

    return response.body?.data ?? null;
  }

  async function verifyTransactionByReference(txRef) {
    const reference = asNonEmptyString(txRef);
    if (reference == null) {
      throw new Error("Invalid Flutterwave tx_ref.");
    }

    const response = await request({
      method: "GET",
      url: `${apiBaseUrl}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`,
      headers: {
        Authorization: `Bearer ${key}`,
      },
    });

    return response.body?.data ?? null;
  }

  async function listSubscriptions() {
    const response = await request({
      method: "GET",
      url: `${apiBaseUrl}/subscriptions`,
      headers: {
        Authorization: `Bearer ${key}`,
      },
    });

    return Array.isArray(response.body?.data) ? response.body.data : [];
  }

  async function cancelSubscription(subscriptionId) {
    const id = asNumber(subscriptionId);
    if (id == null || id <= 0) {
      throw new Error("Invalid Flutterwave subscription id.");
    }

    const response = await request({
      method: "PUT",
      url: `${apiBaseUrl}/subscriptions/${id}/cancel`,
      headers: {
        Authorization: `Bearer ${key}`,
      },
    });

    return response.body?.data ?? null;
  }

  logger?.info?.({ event: "flutterwave_client_ready" });

  return {
    initializeSubscriptionPayment,
    initializeWalletDepositPayment,
    verifyTransactionById,
    verifyTransactionByReference,
    listSubscriptions,
    cancelSubscription,
  };
}

module.exports = {
  createFlutterwaveClient,
  asNonEmptyString,
  asNumber,
};
