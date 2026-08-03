const test = require("node:test");
const assert = require("node:assert/strict");

const { createFlutterwaveClient } = require("../flutterwaveClient");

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
        payment_options: " banktransfer, card, ussd",
        customer: {
          email: "student@example.com",
          name: "Student One",
          phonenumber: "+2348012345678",
        },
        customizations: {
          title: "UniRide Wallet Deposit",
          description: "Fund your UniRide wallet",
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

test("retryTransfer sends Flutterwave retry action with idempotency headers", async () => {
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
        statusCode: 201,
        body: {
          data: {
            id: "trf_retry_123",
            reference: "UNIRIDE_WD_drv_20260531_ab",
            status: "NEW",
          },
        },
      };
    },
  });

  const result = await flutterwave.retryTransfer({
    transferId: "trf_original",
    reference: "UNIRIDE_WD_drv_20260531_ab",
    callbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    idempotencyKey: "retry_idempotency_123",
    traceId: "retry_trace_123",
    meta: {
      withdrawalId: "wd_1",
      attemptId: "wd_1_attempt_2",
    },
  });

  assert.equal(result.id, "trf_retry_123");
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
      url: "https://transfers.example.test/transfers/trf_original/retries",
      headers: {
        Authorization: "Bearer transfer_token",
        "X-Trace-Id": "retry_trace_123",
        "X-Idempotency-Key": "retry_idempotency_123",
      },
      body: {
        action: "retry",
        reference: "UNIRIDE_WD_drv_20260531_ab",
        callback_url: "https://api.uniride.app/webhooks/flutterwave",
        meta: {
          withdrawalId: "wd_1",
          attemptId: "wd_1_attempt_2",
        },
      },
    },
  ]);
});
