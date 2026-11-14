const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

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

function identityClaims(claimId = "a".repeat(64), identityType = "nin") {
  return [{
    claimId,
    keyVersion: "v1",
    namespace: "test",
    identityType,
    current: true,
  }];
}

function reservationInput({ uid, claimId, reference }) {
  return {
    uid,
    clientRequestId: `request_${uid}`,
    fullName: "Ada Test Student",
    email: `${uid}@example.com`,
    identityType: "nin",
    identityClaims: identityClaims(claimId),
    consentVersion: "pfa-privacy-v2",
    reference,
    customerIdempotencyKey: `customer_${uid}`,
    accountIdempotencyKey: `account_${uid}`,
    traceId: `trace_${uid}`,
  };
}

async function createTestWallet(firestore, uid) {
  await firestore.collection("wallets").doc(uid).set({
    userId: uid,
    availableBalance: 0,
    pendingBalance: 0,
    pendingWithdrawalBalance: 0,
    totalDeposited: 0,
    totalSpent: 0,
    currency: "NGN",
  });
}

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
  "identity claims are exclusive across concurrent users and follow the safe lifecycle",
  { skip: !emulatorAvailable, timeout: 30_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `pfa-identity-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const wallets = createWalletStore({ firestore });
    const store = createPermanentFundingAccountStore({ firestore, wallets });
    const suffix = `${process.pid}_${Date.now()}`;
    const firstUid = `identity_first_${suffix}`;
    const secondUid = `identity_second_${suffix}`;
    const thirdUid = `identity_third_${suffix}`;
    const claimId = crypto.createHash("sha256").update(suffix).digest("hex");
    await Promise.all([
      createTestWallet(firestore, firstUid),
      createTestWallet(firestore, secondUid),
      createTestWallet(firestore, thirdUid),
    ]);

    const raced = await Promise.allSettled([
      store.reserveActivation(
        reservationInput({ uid: firstUid, claimId, reference: `PFA-first-${suffix}` })
      ),
      store.reserveActivation(
        reservationInput({ secondUid, uid: secondUid, claimId, reference: `PFA-second-${suffix}` })
      ),
    ]);
    const successes = raced.filter((result) => result.status === "fulfilled");
    const failures = raced.filter((result) => result.status === "rejected");
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].reason.code, "PFA_IDENTITY_UNAVAILABLE");
    assert.equal(failures[0].reason.statusCode, 409);

    const winner = successes[0].value.account.uid;
    const loser = winner === firstUid ? secondUid : firstUid;
    const claimAfterRace = await firestore
      .collection("permanent_funding_identity_claims")
      .doc(claimId)
      .get();
    assert.deepEqual(Object.keys(claimAfterRace.data()).sort(), [
      "accountReference",
      "accountVersion",
      "activatedAt",
      "clientRequestId",
      "createdAt",
      "identityType",
      "keyVersion",
      "namespace",
      "schemaVersion",
      "state",
      "uid",
      "updatedAt",
    ]);
    assert.equal(claimAfterRace.data().uid, winner);
    assert.equal(claimAfterRace.data().state, "reserved");

    await store.markReconciliationPending({
      uid: winner,
      code: "PROVIDER_TIMEOUT",
      message: "Provider outcome is unknown.",
    });
    assert.equal(
      (await firestore.collection("permanent_funding_identity_claims").doc(claimId).get())
        .data().state,
      "reserved"
    );

    await store.markActionRequired({
      uid: winner,
      code: "TERMINAL_REJECTION",
      message: "Provider rejected the request.",
    });
    assert.equal(
      (await firestore.collection("permanent_funding_identity_claims").doc(claimId).get())
        .exists,
      false
    );

    const secondReservation = await store.reserveActivation(
      reservationInput({ uid: loser, claimId, reference: `PFA-retry-${suffix}` })
    );
    assert.equal(secondReservation.account.uid, loser);
    await store.markCustomerCreated({ uid: loser, customerId: `cus_${suffix}` });
    await store.markActive({
      uid: loser,
      providerAccount: {
        id: `va_${suffix}`,
        account_number: "1234567890",
        account_bank_name: "Flutterwave MFB",
        account_name: "DigiCamp - Ada Test Student",
        currency: "NGN",
        account_type: "static",
        reference: `PFA-retry-${suffix}`,
        customer_id: `cus_${suffix}`,
      },
    });
    const activeClaim = await firestore
      .collection("permanent_funding_identity_claims")
      .doc(claimId)
      .get();
    assert.equal(activeClaim.data().state, "active");

    const rotatedClaimId = crypto
      .createHash("sha256")
      .update(`${suffix}_v2`)
      .digest("hex");
    await store.reserveActivation({
      ...reservationInput({
        uid: loser,
        claimId: rotatedClaimId,
        reference: `PFA-ignored-${suffix}`,
      }),
      identityClaims: [
        ...identityClaims(rotatedClaimId).map((claim) => ({
          ...claim,
          keyVersion: "v2",
        })),
        ...identityClaims(claimId).map((claim) => ({
          ...claim,
          current: false,
        })),
      ],
    });
    assert.equal(
      (await firestore.collection("permanent_funding_identity_claims").doc(claimId).get())
        .exists,
      false
    );
    assert.equal(
      (await firestore
        .collection("permanent_funding_identity_claims")
        .doc(rotatedClaimId)
        .get()).data().state,
      "active"
    );

    const wrongReplacementClaimId = crypto
      .createHash("sha256")
      .update(`${suffix}_wrong_replacement`)
      .digest("hex");
    await assert.rejects(
      store.reserveActivation(
        reservationInput({
          uid: loser,
          claimId: wrongReplacementClaimId,
          reference: `PFA-wrong-active-${suffix}`,
        })
      ),
      (error) => error.code === "PFA_IDENTITY_UNAVAILABLE"
    );

    await firestore.collection("wallets").doc(loser).update({
      accountDeletionPending: true,
    });
    await assert.rejects(
      store.reserveActivation({
        ...reservationInput({
          uid: loser,
          claimId: rotatedClaimId,
          reference: `PFA-deletion-fenced-${suffix}`,
        }),
        identityClaims: [
          ...identityClaims(rotatedClaimId).map((claim) => ({
            ...claim,
            keyVersion: "v2",
          })),
        ],
      }),
      (error) =>
        error.code === "wallet/account-deletion-pending" &&
        error.statusCode === 409
    );
    await firestore.collection("wallets").doc(loser).update({
      accountDeletionPending: false,
    });

    await store.markDeactivated(loser, { reason: "account_replacement" });
    await assert.rejects(
      store.reserveActivation(
        reservationInput({
          uid: loser,
          claimId: wrongReplacementClaimId,
          reference: `PFA-wrong-replacement-${suffix}`,
        })
      ),
      (error) => error.code === "PFA_IDENTITY_UNAVAILABLE"
    );

    const replacementReference = `PFA-replacement-${suffix}`;
    await store.reserveActivation(
      reservationInput({
        uid: loser,
        claimId: rotatedClaimId,
        reference: replacementReference,
      })
    );
    let replacementClaim = await firestore
      .collection("permanent_funding_identity_claims")
      .doc(rotatedClaimId)
      .get();
    assert.equal(replacementClaim.data().state, "reserved");
    assert.equal(
      Object.hasOwn(replacementClaim.data(), "releaseOnTerminalFailure"),
      false
    );

    await store.markActionRequired({
      uid: loser,
      code: "TERMINAL_REPLACEMENT_REJECTION",
      message: "Provider rejected the replacement request.",
    });
    replacementClaim = await firestore
      .collection("permanent_funding_identity_claims")
      .doc(rotatedClaimId)
      .get();
    assert.equal(replacementClaim.exists, true);
    assert.equal(replacementClaim.data().state, "active");
    const replacementFailure = await store.getAccount(loser);
    assert.equal(replacementFailure.state, "ACTION_REQUIRED");
    assert.equal(replacementFailure.identityClaimId, rotatedClaimId);
    assert.equal(
      replacementFailure.deactivationReason,
      "account_replacement"
    );

    await assert.rejects(
      store.reserveActivation(
        reservationInput({
          uid: thirdUid,
          claimId: rotatedClaimId,
          reference: `PFA-third-${suffix}`,
        })
      ),
      (error) => error.code === "PFA_IDENTITY_UNAVAILABLE"
    );

    const replacementRetry = await store.reserveActivation(
      reservationInput({
        uid: loser,
        claimId: rotatedClaimId,
        reference: `PFA-replacement-retry-${suffix}`,
      })
    );
    assert.equal(replacementRetry.account.state, "PROVISIONING_CUSTOMER");
    await store.markActionRequired({
      uid: loser,
      code: "TERMINAL_REPLACEMENT_RETRY_REJECTION",
      message: "Provider rejected the replacement retry.",
    });

    await store.markDeactivated(loser, { reason: "account_deletion" });
    assert.equal(
      (await firestore.collection("permanent_funding_identity_claims").doc(claimId).get())
        .exists,
      false
    );
    assert.equal(
      (await firestore
        .collection("permanent_funding_identity_claims")
        .doc(rotatedClaimId)
        .get()).exists,
      true
    );
    await store.purgePiiForDeletion(loser);
    assert.equal(
      (await firestore
        .collection("permanent_funding_identity_claims")
        .doc(rotatedClaimId)
        .get()).exists,
      false
    );
    const deletedAccount = await store.getAccount(loser);
    assert.equal(deletedAccount.identityClaimId, null);
    assert.equal(deletedAccount.fullName, null);
  }
);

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
        identityClaims: identityClaims(),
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
