const test = require("node:test");
const assert = require("node:assert/strict");

const controller = require("../manualPayoutController");
const walletController = require("../walletController");
const { encryptBankAccountNumber } = require("../bankAccountCrypto");

function response() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("manual payout start returns the transfer destination without exposing secrets in intent", async () => {
  const previousKey = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  const key = Buffer.alloc(32, 7);
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = key.toString("base64");
  const encryptedAccountNumber = encryptBankAccountNumber("0123456789", { key });
  const handler = controller.startIntent({
    manualPayouts: {
      async startIntent(input) {
        assert.equal(input.adminId, "admin_1");
        return {
          idempotent: false,
          intent: {
            intentId: "intent_1",
            driverId: input.driverId,
            bankAccountId: input.bankAccountId,
            amount: 3000,
            currency: "NGN",
            status: "pending",
            transferReference: null,
          },
        };
      },
    },
    wallets: {
      async getDriverBankAccount() {
        return {
          bankAccountId: "bank_1",
          bankName: "Example Bank",
          bankCode: "001",
          accountName: "Driver One",
          accountNumberLast4: "6789",
          encryptedAccountNumber,
          isVerified: true,
        };
      },
    },
  });
  const res = response();
  try {
    await handler(
      {
        auth: { uid: "admin_1" },
        body: {
          driverId: "driver_1",
          bankAccountId: "bank_1",
          clientRequestId: "request_12345678",
        },
      },
      res
    );
  } finally {
    if (previousKey == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previousKey;
  }

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.destination.accountNumber, "0123456789");
  assert.equal(res.headers["Cache-Control"], "private, no-store, max-age=0");
  assert.equal(res.body.intent.hasTransferReference, false);
  assert.equal(res.body.intent.transferReference, null);
  assert.equal(Object.hasOwn(res.body.intent, "encryptedAccountNumber"), false);
});

test("manual payout cancellation requires an explicit no-transfer attestation", async () => {
  let called = false;
  const handler = controller.cancelIntent({
    manualPayouts: {
      async cancelIntent() {
        called = true;
      },
    },
  });
  const res = response();
  await handler(
    {
      auth: { uid: "admin_1" },
      params: { id: "intent_1" },
      body: { noTransferMade: false, reason: "Cancelled" },
    },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.equal(called, false);
});

test("manual payout candidates expose only safe bank account fields", async () => {
  const handler = controller.listCandidates({
    driverDirectory: {
      async listRegisteredDriversPage() {
        return {
          drivers: [{ driverId: "driver_1", name: "Driver One" }],
          hasMore: false,
          nextCursor: null,
        };
      },
    },
    wallets: {
      async getWallet() {
        return { currency: "NGN", availableBalance: 2500, pendingWithdrawalBalance: 0 };
      },
      async listDriverBankAccounts() {
        return [
          {
            bankAccountId: "bank_1",
            bankName: "Example Bank",
            encryptedAccountNumber: "must-not-leak",
            accountNumberLast4: "6789",
            accountName: "Driver One",
            isVerified: true,
            isDeleted: false,
          },
        ];
      },
      async getDriverPaymentProfile() {
        return { isActive: true, canReceivePayment: true };
      },
    },
    manualPayouts: { async getLock() { return null; } },
  });
  const res = response();
  await handler({ auth: { uid: "admin_1" }, query: {} }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.drivers[0].eligible, true);
  assert.equal(
    Object.hasOwn(res.body.drivers[0].bankAccounts[0], "encryptedAccountNumber"),
    false
  );
});
test("manual payout start does not create an intent when destination decryption fails", async () => {
  let startCalled = false;
  const handler = controller.startIntent({
    manualPayouts: {
      async startIntent() {
        startCalled = true;
      },
    },
    wallets: {
      async getDriverBankAccount() {
        return {
          bankAccountId: "bank_1",
          encryptedAccountNumber: "invalid-ciphertext",
          isVerified: true,
        };
      },
    },
  });
  const res = response();
  await handler(
    {
      auth: { uid: "admin_1" },
      body: {
        driverId: "driver_1",
        bankAccountId: "bank_1",
        clientRequestId: "request_87654321",
      },
    },
    res
  );

  assert.equal(res.statusCode, 500);
  assert.equal(startCalled, false);
});

test("unexpected candidate storage errors return 500 without escaping the handler", async () => {
  const handler = controller.listCandidates({
    driverDirectory: {
      async listRegisteredDriversPage() {
        return {
          drivers: [{ driverId: "driver_1" }],
          hasMore: false,
          nextCursor: null,
        };
      },
    },
    wallets: {
      async getWallet() {
        throw new Error("firestore unavailable");
      },
      async listDriverBankAccounts() {
        return [];
      },
      async getDriverPaymentProfile() {
        return null;
      },
    },
    manualPayouts: { async getLock() { return null; } },
  });
  const res = response();
  await handler({ auth: { uid: "admin_1" }, query: {} }, res);

  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error, "Unable to load payout candidates.");
});
test("admin can add a verified driver bank account without exposing the ciphertext", async () => {
  const previousKey = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  let savedInput = null;
  const handler = walletController.saveAdminDriverBankAccount({
    randomToken: () => "token",
    wallets: {
      async getUserProfile() { return { role: "rider" }; },
      async listDriverBankAccounts() { return []; },
      async createDriverBankAccount(input) {
        savedInput = input;
        return {
          bankAccountId: input.bankAccountId,
          userId: input.driverId,
          bankName: input.bankName,
          bankCode: input.bankCode,
          accountNumberLast4: input.accountNumberLast4,
          accountName: input.accountName,
          isDefault: true,
          isVerified: true,
        };
      },
      async updateDriverBankAccount() { throw new Error("unexpected update"); },
    },
    flutterwave: {
      async listBanks() { return [{ code: "058", name: "GTBank" }]; },
      async resolveBankAccount() { return { account_name: "ADA DRIVER" }; },
    },
  });
  const res = response();
  try {
    await handler(
      {
        auth: { uid: "admin_1" },
        params: { driverId: "driver_1" },
        body: { bankCode: "058", accountNumber: "0123456789" },
      },
      res
    );
  } finally {
    if (previousKey == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previousKey;
  }

  assert.equal(res.statusCode, 201);
  assert.equal(savedInput.driverId, "driver_1");
  assert.equal(savedInput.accountNumberLast4, "6789");
  assert.equal(savedInput.bankName, "GTBank");
  assert.notEqual(savedInput.encryptedAccountNumber, "0123456789");
  assert.equal(Object.hasOwn(res.body.account, "encryptedAccountNumber"), false);
});

test("admin bank edit passes the existing account id to the transactional store", async () => {
  const previousKey = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = Buffer.alloc(32, 10).toString("base64");
  let updatedInput = null;
  const handler = walletController.saveAdminDriverBankAccount({
    wallets: {
      async getUserProfile() { return { role: "rider" }; },
      async listDriverBankAccounts() { return [{ bankAccountId: "bank_1" }]; },
      async createDriverBankAccount() { throw new Error("unexpected create"); },
      async updateDriverBankAccount(input) {
        updatedInput = input;
        return {
          bankAccountId: input.bankAccountId,
          bankName: input.bankName,
          bankCode: input.bankCode,
          accountNumberLast4: input.accountNumberLast4,
          accountName: input.accountName,
          isDefault: true,
          isVerified: true,
        };
      },
    },
    flutterwave: {
      async listBanks() { return [{ code: "044", name: "Access Bank" }]; },
      async resolveBankAccount() { return { account_name: "DRIVER TWO" }; },
    },
  });
  const res = response();
  try {
    await handler(
      {
        auth: { uid: "admin_1" },
        params: { driverId: "driver_1" },
        body: {
          bankAccountId: "bank_1",
          bankCode: "044",
          accountNumber: "1234567890",
        },
      },
      res
    );
  } finally {
    if (previousKey == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previousKey;
  }

  assert.equal(res.statusCode, 200);
  assert.equal(updatedInput.bankAccountId, "bank_1");
  assert.equal(updatedInput.bankName, "Access Bank");
});

test("admin bank save rejects unregistered drivers before provider verification", async () => {
  let providerCalled = false;
  const handler = walletController.saveAdminDriverBankAccount({
    wallets: {
      async getUserProfile() { return { role: "student" }; },
      async listDriverBankAccounts() { return []; },
      async createDriverBankAccount() {},
      async updateDriverBankAccount() {},
    },
    flutterwave: {
      async listBanks() { providerCalled = true; return []; },
      async resolveBankAccount() { providerCalled = true; return null; },
    },
  });
  const res = response();
  await handler(
    {
      auth: { uid: "admin_1" },
      params: { driverId: "student_1" },
      body: { bankCode: "058", accountNumber: "0123456789" },
    },
    res
  );

  assert.equal(res.statusCode, 404);
  assert.equal(providerCalled, false);
});
