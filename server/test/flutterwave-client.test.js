const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createFlutterwaveClient,
  createFlutterwaveHttpError,
  getProviderResponseMetadata,
} = require("../flutterwaveClient");
const { toErrorLogFields } = require("../errorUtils");

test("Flutterwave object errors retain safe provider diagnostics", () => {
  const error = createFlutterwaveHttpError({
    method: "get",
    url: "https://f4bexperience.flutterwave.com/charges?customer_id=sensitive-customer-id&page=1",
    statusCode: 403,
    responseBody: {
      status: "failed",
      error: {
        type: "FORBIDDEN",
        code: "10403",
        message: "The client does not have permission to access this resource.",
        hint: "Confirm that these credentials are enabled for this API version.",
      },
    },
  });

  assert.equal(
    error.message,
    "The client does not have permission to access this resource."
  );
  assert.equal(error.code, "10403");
  assert.equal(error.statusCode, 403);
  assert.equal(error.provider, "flutterwave");
  assert.equal(error.providerErrorType, "FORBIDDEN");
  assert.equal(
    error.providerOperation,
    "GET f4bexperience.flutterwave.com/charges"
  );
  assert.equal(String(error).includes("[object Object]"), false);

  const logFields = toErrorLogFields(error);
  assert.equal(logFields.errorCode, "10403");
  assert.equal(logFields.errorProvider, "flutterwave");
  assert.equal(logFields.errorProviderType, "FORBIDDEN");
  assert.equal(
    logFields.errorOperation,
    "GET f4bexperience.flutterwave.com/charges"
  );
  assert.match(logFields.errorDetails, /providerStatus=failed/);
  assert.equal(logFields.errorHint, error.hint);
  assert.equal(logFields.errorDetails.includes("sensitive-customer-id"), false);
  assert.equal(logFields.formattedError.includes("[object Object]"), false);
});

test("Flutterwave HTTP errors safely summarize validation details", () => {
  const error = createFlutterwaveHttpError({
    method: "POST",
    url: "https://api.flutterwave.com/v3/charges?type=bank_transfer",
    statusCode: 400,
    responseBody: {
      status: "error",
      message: "Validation failed.",
      validation_errors: [
        { field_name: "email", message: "A valid email is required." },
      ],
    },
  });

  assert.equal(error.message, "Validation failed.");
  assert.equal(error.code, "HTTP_400");
  assert.match(error.details, /field_name=email/);
  assert.match(error.details, /message=A valid email is required\./);
  assert.equal(error.details.includes("type=bank_transfer"), false);
});

test("Flutterwave Retry-After is retained for bounded client recovery", () => {
  const error = createFlutterwaveHttpError({
    method: "POST",
    url: "https://f4bexperience.flutterwave.com/virtual-accounts",
    statusCode: 429,
    responseBody: { error: { code: "10429", message: "Too many requests" } },
    responseHeaders: { "retry-after": "12" },
  });
  assert.equal(error.retryAfterMs, 12_000);
});

test("Flutterwave HTTP errors preserve idempotency cache-hit evidence", () => {
  const error = createFlutterwaveHttpError({
    method: "POST",
    url: "https://f4bexperience.flutterwave.com/direct-transfers",
    statusCode: 422,
    responseBody: { error: { message: "Original request was rejected" } },
    responseHeaders: { "x-idempotency-cache-hit": "true" },
  });
  assert.equal(error.idempotencyCacheHit, true);
});

test("initializeWalletDepositPayment sends Flutterwave Standard checkout payload", async () => {
  const requests = [];
  const flutterwave = createFlutterwaveClient({
    secretKey: "FLWSECK_TEST",
    apiBaseUrl: "https://api.flutterwave.com/v3",
    request: async (input) => {
      requests.push(input);
      return {
        statusCode: 200,
        body: {
          status: "success",
          message: "Hosted Link",
          data: {
            link: "https://checkout.flutterwave.com/v3/hosted/pay/test",
          },
        },
      };
    },
  });

  const result = await flutterwave.initializeWalletDepositPayment({
    txRef: "UNIRIDE_DEP_student_1_1770000000000_abc123",
    amountNaira: 1500,
    redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
    customerEmail: "student@example.com",
    customerName: "Student One",
    customerPhone: "+2348012345678",
    meta: {
      userId: "student_1",
      purpose: "wallet_deposit",
      walletTransactionId: "dep_1770000000000_abc123",
    },
    paymentOptions: "banktransfer, card, ussd",
  });

  assert.deepEqual(result, {
    paymentLink: "https://checkout.flutterwave.com/v3/hosted/pay/test",
    raw: {
      status: "success",
      message: "Hosted Link",
      data: {
        link: "https://checkout.flutterwave.com/v3/hosted/pay/test",
      },
    },
  });
  assert.deepEqual(requests, [
    {
      method: "POST",
      url: "https://api.flutterwave.com/v3/payments",
      headers: {
        Authorization: "Bearer FLWSECK_TEST",
      },
      body: {
        tx_ref: "UNIRIDE_DEP_student_1_1770000000000_abc123",
        amount: 1500,
        currency: "NGN",
        redirect_url: "https://api.uniride.app/payments/flutterwave/redirect",
        payment_options: "banktransfer, card, ussd",
        customer: {
          email: "student@example.com",
          name: "Student One",
          phonenumber: "+2348012345678",
        },
        customizations: {
          title: "DigiCamp Wallet Deposit",
          description: "Fund your DigiCamp wallet",
        },
        meta: {
          userId: "student_1",
          purpose: "wallet_deposit",
          walletTransactionId: "dep_1770000000000_abc123",
        },
      },
    },
  ]);
});

test("initializeWalletDepositPayment requires customer email", async () => {
  const flutterwave = createFlutterwaveClient({
    secretKey: "FLWSECK_TEST",
    request: async () => {
      throw new Error("should not be called");
    },
  });

  await assert.rejects(
    () =>
      flutterwave.initializeWalletDepositPayment({
        txRef: "UNIRIDE_DEP_student_1_1770000000000_abc123",
        amountNaira: 1500,
        redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
        customerEmail: "",
      }),
    /Missing Flutterwave customer email/
  );
});

test("createBankTransferCharge sends a non-permanent NGN direct charge", async () => {
  const requests = [];
  const flutterwave = createFlutterwaveClient({
    secretKey: "FLWSECK_TEST",
    apiBaseUrl: "https://api.flutterwave.com/v3",
    request: async (input) => {
      requests.push(input);
      return {
        statusCode: 200,
        body: {
          status: "success",
          meta: {
            authorization: {
              transfer_bank: "Wema Bank",
              transfer_account: "1234567890",
              transfer_amount: 1500,
            },
          },
        },
      };
    },
  });

  const response = await flutterwave.createBankTransferCharge({
    txRef: "DGF-test-123",
    amountNaira: 1500,
    expiresSeconds: 3600,
    customerEmail: "student@example.com",
    customerName: "Student One",
    customerPhone: "+2348012345678",
    meta: { fundingIntentId: "fund_123" },
  });

  assert.equal(response.status, "success");
  assert.deepEqual(requests, [
    {
      method: "POST",
      url: "https://api.flutterwave.com/v3/charges?type=bank_transfer",
      headers: { Authorization: "Bearer FLWSECK_TEST" },
      body: {
        tx_ref: "DGF-test-123",
        amount: 1500,
        currency: "NGN",
        email: "student@example.com",
        is_permanent: false,
        bank_transfer_options: { expires: 3600 },
        meta: { fundingIntentId: "fund_123" },
        fullname: "Student One",
        phone_number: "+2348012345678",
      },
    },
  ]);
});

test("createBankTransferCharge rejects a missing or invalid expiry", async () => {
  const flutterwave = createFlutterwaveClient({
    secretKey: "FLWSECK_TEST",
    request: async () => {
      throw new Error("should not be called");
    },
  });

  for (const expiresSeconds of [undefined, 0, -1, 3600.5]) {
    await assert.rejects(
      () =>
        flutterwave.createBankTransferCharge({
          txRef: "DGF-test-123",
          amountNaira: 1500,
          expiresSeconds,
          customerEmail: "student@example.com",
        }),
      /Invalid Flutterwave bank-transfer expiry/
    );
  }
});

test("V4 customer and static virtual-account requests follow Flutterwave's schema", async () => {
  const requests = [];
  const flutterwave = createFlutterwaveClient({
    clientId: "client_1",
    clientSecret: "secret_1",
    idpBaseUrl: "https://idp.example.test",
    transferApiBaseUrl: "https://api-v4.example.test",
    request: async (input) => {
      requests.push(input);
      if (input.url === "https://idp.example.test/token") {
        return {
          statusCode: 200,
          body: { access_token: "v4_token", expires_in: 600 },
        };
      }
      if (input.url.endsWith("/customers")) {
        return { statusCode: 200, body: { data: { id: "cus_123" } } };
      }
      return {
        statusCode: 200,
        body: {
          data: {
            id: "va_123",
            reference: "PFA-1234567890ab",
            account_number: "1234567890",
          },
        },
      };
    },
  });

  assert.deepEqual(
    await flutterwave.createV4Customer({
      firstName: "Ada",
      lastName: "Student",
      email: "ada@example.com",
      idempotencyKey: "123456789012",
      traceId: "ABCDEFGHIJKL",
    }),
    { id: "cus_123" }
  );
  assert.equal(
    (
      await flutterwave.createStaticVirtualAccount({
        reference: "PFA-1234567890ab",
        customerId: "cus_123",
        narration: "DigiCamp - Ada Student",
        identityType: "nin",
        identityNumber: "01234567890",
        idempotencyKey: "abcdefghijkl",
        traceId: "ZYXWVUTSRQPO",
      })
    ).id,
    "va_123"
  );

  assert.deepEqual(requests, [
    {
      method: "POST",
      url: "https://idp.example.test/token",
      form: {
        client_id: "client_1",
        client_secret: "secret_1",
        grant_type: "client_credentials",
      },
      timeoutMs: 30000,
    },
    {
      method: "POST",
      url: "https://api-v4.example.test/customers",
      headers: {
        Authorization: "Bearer v4_token",
        "X-Idempotency-Key": "123456789012",
        "X-Trace-Id": "ABCDEFGHIJKL",
      },
      body: {
        name: { first: "Ada", last: "Student" },
        email: "ada@example.com",
      },
      timeoutMs: 30000,
    },
    {
      method: "POST",
      url: "https://api-v4.example.test/virtual-accounts",
      headers: {
        Authorization: "Bearer v4_token",
        "X-Idempotency-Key": "abcdefghijkl",
        "X-Trace-Id": "ZYXWVUTSRQPO",
      },
      body: {
        reference: "PFA-1234567890ab",
        customer_id: "cus_123",
        amount: 0,
        currency: "NGN",
        bank_code: "090567",
        account_type: "static",
        narration: "DigiCamp - Ada Student",
        nin: "01234567890",
      },
      timeoutMs: 30000,
    },
  ]);
});

test("an explicit V4 timeout is a total OAuth and provider-call budget", async () => {
  const timeouts = [];
  const flutterwave = createFlutterwaveClient({
    clientId: "client_1",
    clientSecret: "secret_1",
    idpBaseUrl: "https://idp.example.test",
    transferApiBaseUrl: "https://api-v4.example.test",
    request: async (input) => {
      timeouts.push(input.timeoutMs);
      if (input.url === "https://idp.example.test/token") {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return {
          statusCode: 200,
          body: { access_token: "v4_token", expires_in: 600 },
        };
      }
      return { statusCode: 200, body: { data: { id: "cus_123" } } };
    },
  });

  await flutterwave.createV4Customer({
    firstName: "Ada",
    lastName: "Student",
    email: "ada@example.com",
    idempotencyKey: "123456789012",
    traceId: "ABCDEFGHIJKL",
    timeoutMs: 1_000,
  });

  assert.equal(timeouts[0], 1_000);
  assert.ok(timeouts[1] > 0);
  assert.ok(timeouts[1] < timeouts[0]);
});

test("V4 calls reject unsafe idempotency and trace headers before provider I/O", async () => {
  let apiCalls = 0;
  const flutterwave = createFlutterwaveClient({
    clientId: "client_1",
    clientSecret: "secret_1",
    request: async (input) => {
      if (input.form) {
        return {
          statusCode: 200,
          body: { access_token: "v4_token", expires_in: 600 },
        };
      }
      apiCalls += 1;
      throw new Error("provider must not be called");
    },
  });

  await assert.rejects(
    flutterwave.createV4Customer({
      firstName: "Ada",
      lastName: "Student",
      email: "ada@example.com",
      idempotencyKey: "too-short",
      traceId: "also_invalid",
    }),
    /12 to 255 alphanumeric/
  );
  assert.equal(apiCalls, 0);
});

test("concurrent V4 calls share one in-flight OAuth token request", async () => {
  let oauthCalls = 0;
  let releaseToken;
  const tokenGate = new Promise((resolve) => {
    releaseToken = resolve;
  });
  const flutterwave = createFlutterwaveClient({
    clientId: "client_1",
    clientSecret: "secret_1",
    idpBaseUrl: "https://idp.example.test",
    request: async (input) => {
      assert.equal(input.url, "https://idp.example.test/token");
      oauthCalls += 1;
      await tokenGate;
      return {
        statusCode: 200,
        body: { access_token: "shared_token", expires_in: 600 },
      };
    },
  });

  const requests = Promise.all([
    flutterwave.getTransferAccessToken(),
    flutterwave.getTransferAccessToken(),
    flutterwave.getTransferAccessToken(),
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(oauthCalls, 1);
  releaseToken();
  assert.deepEqual(await requests, ["shared_token", "shared_token", "shared_token"]);
});

test("createDirectBankTransfer uses access token and current direct-transfer payload", async () => {
  const requests = [];
  const flutterwave = createFlutterwaveClient({
    clientId: "client_1",
    clientSecret: "secret_1",
    idpBaseUrl: "https://idp.example.test",
    transferApiBaseUrl: "https://transfers.example.test",
    request: async (input) => {
      requests.push(input);
      if (input.url === "https://idp.example.test/token") {
        return {
          statusCode: 200,
          body: {
            access_token: "transfer_token",
            expires_in: 600,
          },
        };
      }
      return {
        statusCode: 200,
        headers: { "x-idempotency-cache-hit": "true" },
        body: {
          data: {
            id: "trf_123",
            status: "NEW",
          },
        },
      };
    },
  });

  const result = await flutterwave.createDirectBankTransfer({
    accountBank: "058",
    accountNumber: "0123456789",
    amountNaira: 2000,
    currency: "NGN",
    callbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    narration: "UniRide Driver Withdrawal",
    reference: "UNIRIDE_WD_driver_20260529_abc",
    idempotencyKey: "driver_request_1",
    traceId: "wd_1",
    meta: {
      withdrawalId: "wd_1",
      driverId: "driver_1",
    },
  });

  assert.deepEqual(result, {
    id: "trf_123",
    status: "NEW",
  });
  assert.deepEqual(getProviderResponseMetadata(result), {
    idempotencyCacheHit: true,
    statusCode: 200,
  });
  assert.deepEqual(requests, [
    {
      method: "POST",
      url: "https://idp.example.test/token",
      form: {
        client_id: "client_1",
        client_secret: "secret_1",
        grant_type: "client_credentials",
      },
    },
    {
      method: "POST",
      url: "https://transfers.example.test/direct-transfers",
      headers: {
        Authorization: "Bearer transfer_token",
        "X-Trace-Id": "wd_1",
        "X-Idempotency-Key": "driver_request_1",
      },
      body: {
        action: "instant",
        type: "bank",
        callback_url: "https://api.uniride.app/webhooks/flutterwave",
        narration: "UniRide Driver Withdrawal",
        reference: "UNIRIDE_WD_driver_20260529_abc",
        payment_instruction: {
          amount: {
            value: 2000,
            applies_to: "destination_currency",
          },
          source_currency: "NGN",
          destination_currency: "NGN",
          recipient: {
            bank: {
              code: "058",
              account_number: "0123456789",
            },
          },
        },
        meta: {
          withdrawalId: "wd_1",
          driverId: "driver_1",
        },
      },
    },
  ]);
});

test("createDirectBankTransfer defaults to Flutterwave live transfer host", async () => {
  const requests = [];
  const flutterwave = createFlutterwaveClient({
    clientId: "client_1",
    clientSecret: "secret_1",
    idpBaseUrl: "https://idp.example.test",
    request: async (input) => {
      requests.push(input);
      if (input.url === "https://idp.example.test/token") {
        return {
          statusCode: 200,
          body: {
            access_token: "transfer_token",
            expires_in: 600,
          },
        };
      }
      return {
        statusCode: 200,
        body: {
          data: {
            id: "trf_123",
            status: "NEW",
          },
        },
      };
    },
  });

  await flutterwave.createDirectBankTransfer({
    accountBank: "058",
    accountNumber: "0123456789",
    amountNaira: 2000,
    currency: "NGN",
    callbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    reference: "UNIRIDE_WD_driver_20260529_abc",
    idempotencyKey: "driver_request_1",
    traceId: "wd_1",
  });

  assert.equal(
    requests[1].url,
    "https://f4bexperience.flutterwave.com/direct-transfers"
  );
});

test("Flutterwave client exposes no payout retry operation", () => {
  const flutterwave = createFlutterwaveClient({
    clientId: "client_1",
    clientSecret: "secret_1",
    idpBaseUrl: "https://idp.example.test",
    transferApiBaseUrl: "https://transfers.example.test",
    request: async () => {
      throw new Error("Provider request must not be called.");
    },
  });

  assert.equal(flutterwave.retryTransfer, undefined);
});
