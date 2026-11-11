const test = require("node:test");
const assert = require("node:assert/strict");

const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

const { createWalletStore } = require("../walletStore");
const {
  createPermanentFundingAccountStore,
} = require("../permanentFundingAccountStore");

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

const limits = {
  processingMode: "auto",
  perTransactionLimitNaira: 20_000,
  dailyLimitNaira: 100_000,
  monthlyLimitNaira: 1_000_000,
};

function charge(id, amount) {
  return {
    id,
    reference: `provider-${id}`,
    amount,
    fees: [],
    status: "succeeded",
    currency: "NGN",
    customer_id: "cus_pfa_e2e",
    created_datetime: "2026-11-09T10:00:00.000Z",
    payment_method_details: { type: "bank_transfer" },
  };
}

test(
  "permanent funding credits exactly once and carries fractional kobo transactionally",
  { skip: !emulatorAvailable, timeout: 30_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `pfa-integration-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const wallets = createWalletStore({ firestore });
    const store = createPermanentFundingAccountStore({ firestore, wallets });
    const uid = `student_pfa_e2e_${Date.now()}`;
    const account = {
      uid,
      providerCustomerId: "cus_pfa_e2e",
      providerVirtualAccountId: "van_pfa_e2e",
    };
    await Promise.all([
      firestore.collection("wallets").doc(uid).set({
        userId: uid,
        availableBalance: 0,
        pendingBalance: 0,
        pendingWithdrawalBalance: 0,
        totalDeposited: 0,
        totalSpent: 0,
        currency: "NGN",
      }),
      firestore.collection("permanent_funding_accounts").doc(uid).set({
        uid,
        state: "ACTIVE",
        accountVersion: 1,
        providerCustomerId: "cus_pfa_e2e",
        providerVirtualAccountId: "van_pfa_e2e",
        reference: "PFA-e2e-reference",
        accountNumber: "1234567890",
        bankName: "Flutterwave MFB",
        accountName: "DigiCamp - Test Student",
        currency: "NGN",
      }),
    ]);

    const first = await store.creditVerifiedCharge({
      account,
      charge: charge("chg_pfa_e2e_1", "100.25"),
      config: limits,
    });
    assert.equal(first.status, "successful");
    assert.equal(first.creditedAmount, 100);
    assert.equal(first.remainderAfter, 25);

    const replay = await store.creditVerifiedCharge({
      account,
      charge: charge("chg_pfa_e2e_1", "100.25"),
      config: limits,
    });
    assert.equal(replay.alreadyProcessed, true);

    const second = await store.creditVerifiedCharge({
      account,
      charge: charge("chg_pfa_e2e_2", "0.75"),
      config: limits,
    });
    assert.equal(second.creditedAmount, 1);
    assert.equal(second.remainderAfter, 0);

    const [
      wallet,
      remainder,
      transactionOne,
      transactionTwo,
      claimOne,
      claimTwo,
      depositOne,
      depositTwo,
    ] = await Promise.all([
      firestore.collection("wallets").doc(uid).get(),
      firestore.collection("permanent_funding_remainders").doc(uid).get(),
      firestore
        .collection("wallet_transactions")
        .doc("pfa_dep_chg_pfa_e2e_1")
        .get(),
      firestore
        .collection("wallet_transactions")
        .doc("pfa_dep_chg_pfa_e2e_2")
        .get(),
      firestore
        .collection("deposit_provider_transaction_claims")
        .doc("flutterwave_v4_chg_pfa_e2e_1")
        .get(),
      firestore
        .collection("deposit_provider_transaction_claims")
        .doc("flutterwave_v4_chg_pfa_e2e_2")
        .get(),
      firestore
        .collection("permanent_funding_deposits")
        .doc("chg_pfa_e2e_1")
        .get(),
      firestore
        .collection("permanent_funding_deposits")
        .doc("chg_pfa_e2e_2")
        .get(),
    ]);
    assert.equal(wallet.data().availableBalance, 101);
    assert.equal(wallet.data().totalDeposited, 101);
    assert.equal(remainder.data().amountKobo, 0);
    assert.equal(transactionOne.data().source, "permanent_funding_account");
    assert.equal(transactionTwo.data().source, "permanent_funding_account");
    assert.equal(claimOne.data().userId, uid);
    assert.equal(claimTwo.data().userId, uid);
    assert.equal(depositOne.data().status, "successful");
    assert.equal(depositOne.data().credited, true);
    assert.equal(depositOne.data().creditedAmount, 100);
    assert.equal(depositOne.data().remainderBeforeKobo, 0);
    assert.equal(depositOne.data().remainderAfterKobo, 25);
    assert.equal(depositTwo.data().status, "successful");
    assert.equal(depositTwo.data().credited, true);
    assert.equal(depositTwo.data().creditedAmount, 1);
    assert.equal(depositTwo.data().remainderBeforeKobo, 25);
    assert.equal(depositTwo.data().remainderAfterKobo, 0);
  }
);

test(
  "over-limit permanent funding deposits remain uncredited for admin review",
  { skip: !emulatorAvailable, timeout: 30_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `pfa-review-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const wallets = createWalletStore({ firestore });
    const store = createPermanentFundingAccountStore({ firestore, wallets });
    const uid = `student_pfa_review_${Date.now()}`;
    const account = {
      uid,
      providerCustomerId: "cus_pfa_review",
      providerVirtualAccountId: "van_pfa_review",
    };
    await Promise.all([
      firestore.collection("wallets").doc(uid).set({
        userId: uid,
        availableBalance: 0,
        pendingBalance: 0,
        pendingWithdrawalBalance: 0,
        totalDeposited: 0,
        totalSpent: 0,
        currency: "NGN",
      }),
      firestore.collection("permanent_funding_accounts").doc(uid).set({
        uid,
        state: "ACTIVE",
        accountVersion: 1,
        providerCustomerId: "cus_pfa_review",
        providerVirtualAccountId: "van_pfa_review",
        reference: "PFA-review-reference",
      }),
    ]);
    const result = await store.creditVerifiedCharge({
      account,
      charge: {
        ...charge("chg_pfa_review_1", "20000.01"),
        customer_id: "cus_pfa_review",
      },
      config: limits,
    });
    assert.equal(result.status, "review_required");
    assert.equal(result.reviewReason, "per_transaction_limit");
    const [wallet, deposit] = await Promise.all([
      firestore.collection("wallets").doc(uid).get(),
      firestore
        .collection("permanent_funding_deposits")
        .doc("chg_pfa_review_1")
        .get(),
    ]);
    assert.equal(wallet.data().availableBalance, 0);
    assert.equal(deposit.data().credited, false);
    assert.equal(deposit.data().status, "review_required");
  }
);

test(
  "a suspended permanent account cannot be reactivated through the API store path",
  { skip: !emulatorAvailable, timeout: 30_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `pfa-suspended-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const wallets = createWalletStore({ firestore });
    const store = createPermanentFundingAccountStore({ firestore, wallets });
    const uid = `student_pfa_suspended_${Date.now()}`;
    await Promise.all([
      firestore.collection("wallets").doc(uid).set({
        userId: uid,
        availableBalance: 0,
        pendingBalance: 0,
        pendingWithdrawalBalance: 0,
        totalDeposited: 0,
        totalSpent: 0,
        currency: "NGN",
      }),
      firestore.collection("permanent_funding_accounts").doc(uid).set({
        uid,
        state: "SUSPENDED",
        accountVersion: 1,
        reference: "PFA-suspended-reference",
        providerCustomerId: "cus_pfa_suspended",
      }),
    ]);

    await assert.rejects(
      store.reserveActivation({
        uid,
        clientRequestId: "pfa_request_suspended",
        fullName: "Ada Student",
        email: "ada@example.com",
        identityType: "nin",
        consentVersion: "pfa-privacy-v1",
        reference: "PFA-new-reference",
        customerIdempotencyKey: "customeridempotencykey123",
        accountIdempotencyKey: "accountidempotencykey1234",
        traceId: "traceid1234567890",
      }),
      (error) => error.code === "PFA_ACCOUNT_UNAVAILABLE"
    );
    const account = await store.getAccount(uid);
    assert.equal(account.state, "SUSPENDED");
    assert.equal(account.accountVersion, 1);

    await store.markReconciliationPending({
      uid,
      code: "STALE_WORKER",
      message: "A stale worker must not revive this account.",
    });
    await store.markActionRequired({
      uid,
      code: "STALE_WORKER",
      message: "A stale worker must not replace the suspension.",
    });
    await assert.rejects(
      store.markActive({
        uid,
        providerAccount: {
          id: "van_pfa_suspended",
          account_number: "1234567890",
          account_bank_name: "Flutterwave MFB",
          account_name: "DigiCamp - Suspended Student",
          currency: "NGN",
          account_type: "static",
          reference: "PFA-suspended-reference",
          customer_id: "cus_pfa_suspended",
        },
      }),
      (error) => error.code === "PFA_ACCOUNT_UNAVAILABLE"
    );
    const afterStaleUpdates = await store.getAccount(uid);
    assert.equal(afterStaleUpdates.state, "SUSPENDED");
  }
);
