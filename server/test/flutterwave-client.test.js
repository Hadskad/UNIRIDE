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
    paymentOptions: "card, banktransfer, ussd",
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
        payment_options: "card, banktransfer, ussd",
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
