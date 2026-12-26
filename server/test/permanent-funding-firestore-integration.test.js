const { signedWallet } = require("../test-support/wallet-fixtures.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

const { createWalletStore } = require("../walletStore");
const { createAccountDeletionStore } = require("../accountDeletionStore");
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

function reservationInput({ uid, claimId, reference, identityType = "nin" }) {
  return {
    uid,
    clientRequestId: `request_${uid}`,
    fullName: "Ada Test Student",
    email: `${uid}@example.com`,
    identityType,
    identityClaims: identityClaims(claimId, identityType),
    consentVersion: "pfa-privacy-v2",
    reference,
    customerIdempotencyKey: `customer_${uid}`,
    accountIdempotencyKey: `account_${uid}`,
    traceId: `trace_${uid}`,
  };
}

async function createTestWallet(firestore, uid) {
  await firestore.collection("wallets").doc(uid).set(signedWallet(uid, {
    userId: uid,
    availableBalance: 0,
    pendingBalance: 0,
    pendingWithdrawalBalance: 0,
    totalDeposited: 0,
    totalSpent: 0,
    currency: "NGN",
  }, firestore));
}

async function seedFundingBinding(firestore, account, accountVersion = 1) {
  const { uid, providerCustomerId, providerVirtualAccountId } = account;
  const binding = { uid, providerCustomerId, providerVirtualAccountId, accountVersion };
  await Promise.all([
    firestore.collection("permanent_funding_customer_index").doc(providerCustomerId).set(binding),
    firestore.collection("permanent_funding_virtual_account_index").doc(providerVirtualAccountId).set(binding),
  ]);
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

test("a charge verified after funding data purge stays in review without cancelling deletion",
  { skip: !emulatorAvailable, timeout: 30_000 }, async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp({ projectId }, "pfa-finalizing-" + Date.now());
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const wallets = createWalletStore({ firestore });
    const store = createPermanentFundingAccountStore({ firestore, wallets });
    const uid = "pfa_finalizing_student";
    const account = { uid, providerCustomerId: "cus_finalizing", providerVirtualAccountId: "van_finalizing" };
    const request = firestore.collection("account_deletion_requests").doc(uid);
    await Promise.all([
      seedFundingBinding(firestore, account),
      wallets.walletRef(uid).set(signedWallet(uid, { accountDeletionPending: true }, firestore)),
      request.set({ uid, status: "processing" }),
      store.accountRef(uid).set({ ...account, accountVersion: 1, state: "DEACTIVATED",
        providerStatus: "inactive", deactivationReason: "account_deletion", fullName: "Test Student" }),
    ]);
    const deferred = firestore.collection("wallet_integrity_provider_evidence").doc("deletion_evidence");
    await deferred.set({ uid, dueAt: new Date() });
    await assert.rejects(store.purgePiiForDeletion(uid), { code: "PFA_DEPOSIT_REVIEW_REQUIRED" });
    assert.equal(await store.hasFinalizedFundingDeletion(uid), false);
    await deferred.update({ dueAt: null });
    await store.purgePiiForDeletion(uid);
    assert.equal(await store.hasFinalizedFundingDeletion(uid), true);
    const receipt = await store.creditVerifiedCharge({ account, config: limits,
      charge: { ...charge("chg_after_purge", "25.00"), customer_id: account.providerCustomerId } });
    assert.equal(receipt.status, "review_required");
    assert.equal(receipt.reviewReason, "account_deletion_finalized");
    assert.equal(receipt.deletionCancelled, false);
    assert.equal((await request.get()).get("status"), "processing");
    assert.equal((await wallets.walletRef(uid).get()).get("availableBalance"), 0);
    assert.equal((await store.accountRef(uid).get()).get("fullName"), undefined);
    assert.ok(await store.hasUnresolvedDeposits(uid));
  }
);

test(
  "activation transaction leaves no reservation when the wallet is missing",
  { skip: !emulatorAvailable, timeout: 30_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `pfa-wallet-gate-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const wallets = createWalletStore({ firestore });
    const store = createPermanentFundingAccountStore({ firestore, wallets });
    const suffix = `${process.pid}_${Date.now()}`;
    const uid = `wallet_less_${suffix}`;
    const claimId = crypto.createHash("sha256").update(uid).digest("hex");

    await assert.rejects(
      store.reserveActivation(
        reservationInput({
          uid,
          claimId,
          reference: `PFA-wallet-less-${suffix}`,
        })
      ),
      (error) =>
        error.code === "PFA_WALLET_NOT_READY" &&
        error.reason === "wallet_missing"
    );

    const [account, claim] = await Promise.all([
      firestore.collection("permanent_funding_accounts").doc(uid).get(),
      firestore
        .collection("permanent_funding_identity_claims")
        .doc(claimId)
        .get(),
    ]);
    assert.equal(account.exists, false);
    assert.equal(claim.exists, false);
  }
);

test(
  "provider activation circuit is shared and opens after repeated configuration failures",
  { skip: !emulatorAvailable, timeout: 30_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `pfa-provider-circuit-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const store = createPermanentFundingAccountStore({
      firestore,
      wallets: createWalletStore({ firestore }),
    });
    await firestore
      .collection("permanent_funding_runtime")
      .doc("provider_activation_circuit")
      .delete();

    assert.equal((await store.recordProviderActivationFailure({ code: "HTTP_403" })).open, false);
    assert.equal((await store.recordProviderActivationFailure({ code: "HTTP_403" })).open, false);
    const opened = await store.recordProviderActivationFailure({ code: "HTTP_403" });
    assert.equal(opened.open, true);
    assert.ok(opened.retryAfterMs > 0);
    assert.equal((await store.getProviderActivationCircuit()).open, true);
  }
);

test(
  "stranded provisioning is worker-recoverable and review retains the identity fence",
  { skip: !emulatorAvailable, timeout: 30_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `pfa-provisioning-recovery-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const wallets = createWalletStore({ firestore });
    const store = createPermanentFundingAccountStore({ firestore, wallets });
    const suffix = `${process.pid}_${Date.now()}`;
    const uid = `provisioning_recovery_${suffix}`;
    const claimId = crypto.createHash("sha256").update(uid).digest("hex");
    const input = {
      ...reservationInput({
        uid,
        claimId,
        reference: `PFA-recovery-${suffix}`,
      }),
      firstRecoveryAt: new Date(Date.now() - 1_000),
    };
    await createTestWallet(firestore, uid);
    await store.reserveActivation(input);

    const claimed = await store.claimDueProvisioning({
      workerId: `worker_${suffix}`,
      limit: 10,
      leaseMs: 60_000,
    });
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].uid, uid);
    assert.equal(claimed[0].state, "PROVISIONING_CUSTOMER");
    assert.equal(
      (await store.claimDueProvisioning({
        workerId: `worker_${suffix}`,
        limit: 10,
        leaseMs: 60_000,
      })).length,
      0,
      "an unexpired lease must prevent even the same worker from hot-looping"
    );

    await store.markProvisioningReview({
      uid,
      code: "PFA_PROVISIONING_REVIEW_REQUIRED",
      message: "Provider confirmation requires review.",
    });
    const [review, retainedClaim] = await Promise.all([
      store.getAccount(uid),
      firestore.collection("permanent_funding_identity_claims").doc(claimId).get(),
    ]);
    assert.equal(review.state, "PROVISIONING_REVIEW");
    assert.equal(review.nextAttemptAt, null);
    assert.equal(retainedClaim.exists, true);
    assert.equal(retainedClaim.get("state"), "reserved");
    const reviewPage = await store.listProvisioningReviews({ limit: 1 });
    assert.equal(reviewPage.accounts.length, 1);
    assert.equal(reviewPage.accounts[0].uid, uid);
    assert.equal(reviewPage.nextPageToken, null);

    const sameIdentityRetry = await store.reserveActivation(input);
    assert.equal(sameIdentityRetry.created, false);
    assert.equal(sameIdentityRetry.account.state, "PROVISIONING_REVIEW");

    await store.markActionRequired({
      uid,
      code: "PFA_PROVISIONING_NOT_CREATED",
      message: "Provider confirmed that no account was created.",
      actorId: "admin_test",
      actorReason: "Provider reference search returned no account.",
    });
    assert.equal(
      (await firestore.collection("permanent_funding_identity_claims").doc(claimId).get())
        .exists,
      false
    );

    const legacyUid = `legacy_provisioning_${suffix}`;
    const legacyClaimId = crypto
      .createHash("sha256")
      .update(legacyUid)
      .digest("hex");
    await createTestWallet(firestore, legacyUid);
    await store.reserveActivation(
      reservationInput({
        uid: legacyUid,
        claimId: legacyClaimId,
        reference: `PFA-legacy-recovery-${suffix}`,
      })
    );
    await store.accountRef(legacyUid).update({
      nextAttemptAt: null,
      updatedAt: new Date(Date.now() - 61_000),
    });
    const legacyClaim = await store.claimDueProvisioning({
      workerId: `legacy_worker_${suffix}`,
      limit: 10,
      leaseMs: 60_000,
    });
    assert.equal(legacyClaim.some((account) => account.uid === legacyUid), true);
  }
);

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
    assert.equal(failures[0].reason.code, "PFA_NIN_ALREADY_LINKED");
    assert.equal(failures[0].reason.statusCode, 409);
    assert.equal(
      failures[0].reason.message,
      "This NIN is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support."
    );
    assert.equal(failures[0].reason.message.includes(firstUid), false);
    assert.equal(failures[0].reason.message.includes(secondUid), false);

    const firstBvnUid = `identity_bvn_first_${suffix}`;
    const secondBvnUid = `identity_bvn_second_${suffix}`;
    const bvnClaimId = crypto
      .createHash("sha256")
      .update(`${suffix}_bvn`)
      .digest("hex");
    await Promise.all([
      createTestWallet(firestore, firstBvnUid),
      createTestWallet(firestore, secondBvnUid),
    ]);
    await store.reserveActivation(
      reservationInput({
        uid: firstBvnUid,
        claimId: bvnClaimId,
        reference: `PFA-bvn-first-${suffix}`,
        identityType: "bvn",
      })
    );
    await assert.rejects(
      store.reserveActivation(
        reservationInput({
          uid: secondBvnUid,
          claimId: bvnClaimId,
          reference: `PFA-bvn-second-${suffix}`,
          identityType: "bvn",
        })
      ),
      (error) =>
        error.code === "PFA_BVN_ALREADY_LINKED" &&
        error.message ===
          "This BVN is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support."
    );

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
        account_type: "STATIC",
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
      (error) => error.code === "PFA_IDENTITY_MISMATCH"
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
      (error) => error.code === "PFA_IDENTITY_MISMATCH"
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
      (error) => error.code === "PFA_NIN_ALREADY_LINKED"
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
    await firestore.collection("account_deletion_requests").doc(loser).set({ status: "processing" });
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
      firestore.collection("wallets").doc(uid).set(signedWallet(uid, {
        userId: uid,
        availableBalance: 0,
        pendingBalance: 0,
        pendingWithdrawalBalance: 0,
        totalDeposited: 0,
        totalSpent: 0,
        currency: "NGN",
      }, firestore)),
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

    await seedFundingBinding(firestore, account);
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

    for (const [chargeId, debit, credit] of [
      ["chg_pfa_e2e_1", 0, 25],
      ["chg_pfa_e2e_2", 25, 0],
    ]) {
      const lines = await firestore.collection("accounting_entries")
        .where("journalId", "==", "pfa_" + chargeId).get();
      const fractionalLine = lines.docs.map((doc) => doc.data())
        .find((line) => line.accountId.endsWith(":fractional:NGN"));
      assert.equal(fractionalLine.debitMinor, debit);
      assert.equal(fractionalLine.creditMinor, credit);
    }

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

    const oldAccountRef = firestore.collection("permanent_funding_accounts").doc(uid);
    await oldAccountRef.update({
      accountVersion: 2, providerCustomerId: "cus_replaced", providerVirtualAccountId: "va_replaced",
    });
    const historical = await store.getAccountByCustomerId(account.providerCustomerId);
    assert.equal(historical.accountVersion, 1);
    let late = charge("chg_historical_after_replacement", "10.00");
    const linked = await store.creditVerifiedCharge({ account: historical, charge: late, config: limits });
    assert.equal(linked.status, "successful");
    const confirmed = await firestore.collection("permanent_funding_deposits").doc(late.id).get();
    assert.equal(confirmed.get("providerVirtualAccountId"), account.providerVirtualAccountId);
    assert.equal((await wallets.walletRef(uid).get()).get("availableBalance"), 111);

    // A contradictory provider mapping must fail before any wallet or ledger write.
    await firestore.collection("permanent_funding_virtual_account_index").doc(account.providerVirtualAccountId)
      .update({ uid: "different_user" });
    late = charge("chg_conflicting_customer_mapping", "20.00");
    await assert.rejects(store.creditVerifiedCharge({ account: historical, charge: late, config: limits }),
      { code: "PFA_CUSTOMER_BINDING_CONFLICT" });
    assert.equal((await wallets.walletRef(uid).get()).get("availableBalance"), 111);
    assert.equal(await store.hasDeposit(late.id), false);
  }
);

test(
  "a verified deposit atomically cancels deletion and remains exactly-once creditable",
  { skip: !emulatorAvailable, timeout: 30_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `pfa-deletion-cancel-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const wallets = createWalletStore({ firestore });
    const store = createPermanentFundingAccountStore({ firestore, wallets });
    const deletionStore = createAccountDeletionStore({ firestore });
    const uid = `student_pfa_deleting_${Date.now()}`;
    const account = {
      uid,
      providerCustomerId: "cus_pfa_deleting",
      providerVirtualAccountId: "van_pfa_deleting",
    };
    await Promise.all([
      firestore.collection("wallets").doc(uid).set(signedWallet(uid, {
        userId: uid,
        availableBalance: 0,
        fractionalRemainderKobo: 42,
        pendingBalance: 0,
        pendingWithdrawalBalance: 0,
        totalDeposited: 0,
        totalSpent: 0,
        currency: "NGN",
      }, firestore)),
      firestore.collection("permanent_funding_remainders").doc(uid).set({
        uid,
        amountKobo: 42,
        forfeitedKobo: 0,
        currency: "NGN",
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      firestore.collection("permanent_funding_accounts").doc(uid).set({
        uid,
        state: "DEACTIVATED",
        deactivationReason: "account_deletion",
        providerStatus: "inactive",
        accountVersion: 1,
        providerCustomerId: account.providerCustomerId,
        providerVirtualAccountId: account.providerVirtualAccountId,
        reference: "PFA-deleting-reference",
        fullName: "Driver Restored",
        accountNumber: "0123456789",
      }),
      firestore.collection("driver_payment_profiles").doc(uid).set({
        driverId: uid,
        isActive: true,
        canReceivePayment: true,
        displayName: "Driver Restored",
        vehicleLabel: "Blue Sedan",
        plateNumberLast4: "1234",
        photoUrl: "https://example.test/driver.png",
      }),
    ]);
    await deletionStore.begin(uid, {
      forfeitFractionalRemainder: true,
      forfeitureConsentVersion: "account-deletion-fraction-v1",
    });

    const disabledProfile = await firestore
      .collection("driver_payment_profiles")
      .doc(uid)
      .get();
    assert.equal(disabledProfile.data().isActive, false);
    assert.equal(disabledProfile.data().canReceivePayment, false);
    assert.equal(disabledProfile.data().disabledReason, "account_deletion");

    await seedFundingBinding(firestore, account);
    const verifiedCharge = {
      ...charge("chg_pfa_deletion_cancel", "125.50"),
      customer_id: account.providerCustomerId,
    };
    const first = await store.creditVerifiedCharge({
      account,
      charge: verifiedCharge,
      config: limits,
    });
    assert.equal(first.status, "successful");
    assert.equal(first.deletionCancelled, true);
    assert.equal(first.creditedAmount, 125);

    const replay = await store.creditVerifiedCharge({
      account,
      charge: verifiedCharge,
      config: limits,
    });
    assert.equal(replay.alreadyProcessed, true);

    const [
      wallet,
      deletion,
      deposit,
      remainder,
      paymentProfile,
      fundingAccount,
      cancellationAudit,
    ] = await Promise.all([
      firestore.collection("wallets").doc(uid).get(),
      firestore.collection("account_deletion_requests").doc(uid).get(),
      firestore
        .collection("permanent_funding_deposits")
        .doc(verifiedCharge.id)
        .get(),
      firestore.collection("permanent_funding_remainders").doc(uid).get(),
      firestore.collection("driver_payment_profiles").doc(uid).get(),
      firestore.collection("permanent_funding_accounts").doc(uid).get(),
      firestore
        .collection("permanent_funding_audit")
        .doc(`deletion_cancelled_${verifiedCharge.id}`)
        .get(),
    ]);
    assert.equal(wallet.data().availableBalance, 125);
    assert.equal(wallet.data().accountDeletionPending, undefined);
    assert.equal(wallet.data().accountDeletionRequestedAt, undefined);
    assert.equal(deletion.data().status, "cancelled");
    assert.equal(deletion.data().step, "cancelled_funds_received");
    assert.equal(
      deletion.data().cancellationCode,
      "ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED"
    );
    assert.equal(deletion.data().cancellationChargeId, verifiedCharge.id);
    assert.equal(deletion.data().fractionalRemainderForfeitedKobo, 0);
    assert.equal(deletion.data().paymentProfileBeforeDeletion, undefined);
    assert.equal(deposit.data().status, "successful");
    assert.equal(deposit.data().credited, true);
    assert.equal(deposit.data().remainderBeforeKobo, 42);
    assert.equal(deposit.data().remainderAfterKobo, 92);
    assert.equal(remainder.data().amountKobo, 92);
    assert.equal(remainder.data().forfeitedKobo, 0);
    assert.equal(paymentProfile.data().isActive, true);
    assert.equal(paymentProfile.data().canReceivePayment, true);
    assert.equal(paymentProfile.data().displayName, "Driver Restored");
    assert.equal(paymentProfile.data().vehicleLabel, "Blue Sedan");
    assert.equal(paymentProfile.data().plateNumberLast4, "1234");
    assert.equal(paymentProfile.data().disabledReason, undefined);
    assert.equal(fundingAccount.data().state, "DEACTIVATED");
    assert.equal(
      fundingAccount.data().deactivationReason,
      "account_replacement"
    );
    assert.equal(cancellationAudit.data().uid, uid);
    assert.equal(cancellationAudit.data().replacementAuthorized, true);

    await assert.rejects(
      deletionStore.markStep(uid, "payment_profile_disabled"),
      (error) =>
        error.code === "ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED"
    );
    await assert.rejects(
      deletionStore.markCompleted(uid),
      (error) =>
        error.code === "ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED"
    );
    await assert.rejects(
      store.purgePiiForDeletion(uid),
      (error) =>
        error.code === "ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED"
    );
    assert.equal(
      (
        await firestore
          .collection("permanent_funding_accounts")
          .doc(uid)
          .get()
      ).data().fullName,
      "Driver Restored"
    );
    const retry = await deletionStore.scheduleRetry(uid, {
      attemptCount: 2,
      nextAttemptAt: Date.now() + 5_000,
      error: new Error("must not overwrite cancellation"),
    });
    assert.deepEqual(retry, { scheduled: false, status: "cancelled" });
    assert.equal(
      (await firestore.collection("account_deletion_requests").doc(uid).get())
        .data().status,
      "cancelled"
    );
  }
);

test(
  "an over-limit deposit cancels deletion and can then be approved normally",
  { skip: !emulatorAvailable, timeout: 30_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `pfa-deletion-review-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const wallets = createWalletStore({ firestore });
    const store = createPermanentFundingAccountStore({ firestore, wallets });
    const uid = `student_pfa_deletion_review_${Date.now()}`;
    const account = {
      uid,
      providerCustomerId: "cus_pfa_deletion_review",
      providerVirtualAccountId: "van_pfa_deletion_review",
    };
    await Promise.all([
      firestore.collection("wallets").doc(uid).set(signedWallet(uid, {
        userId: uid,
        availableBalance: 0,
        pendingBalance: 0,
        pendingWithdrawalBalance: 0,
        totalDeposited: 0,
        totalSpent: 0,
        currency: "NGN",
        accountDeletionPending: true,
      }, firestore)),
      firestore.collection("account_deletion_requests").doc(uid).set({
        uid,
        status: "retry_scheduled",
        step: "permanent_funding_deactivation",
        attemptCount: 1,
        requestedAt: new Date(),
        updatedAt: new Date(),
      }),
      firestore.collection("permanent_funding_accounts").doc(uid).set({
        uid,
        state: "DEACTIVATED",
        deactivationReason: "account_deletion",
        providerStatus: "inactive",
        accountVersion: 1,
        providerCustomerId: account.providerCustomerId,
        providerVirtualAccountId: account.providerVirtualAccountId,
        reference: "PFA-deletion-review-reference",
      }),
    ]);

    const verifiedCharge = {
      ...charge("chg_pfa_deletion_review", "20000.01"),
      customer_id: account.providerCustomerId,
    };
    await seedFundingBinding(firestore, account);
    const held = await store.creditVerifiedCharge({
      account,
      charge: verifiedCharge,
      config: limits,
    });
    assert.equal(held.status, "review_required");
    assert.equal(held.reviewReason, "per_transaction_limit");
    assert.equal(held.deletionCancelled, true);

    const beforeApproval = await firestore.collection("wallets").doc(uid).get();
    assert.equal(beforeApproval.data().accountDeletionPending, undefined);
    assert.equal(beforeApproval.data().availableBalance, 0);

    const approved = await store.approveReviewDeposit({
      chargeId: verifiedCharge.id,
      adminId: "admin_pfa_deletion_review",
      reason: "Verified late deposit after deletion cancellation.",
    });
    assert.equal(approved.status, "successful");
    const [wallet, deletion, deposit] = await Promise.all([
      firestore.collection("wallets").doc(uid).get(),
      firestore.collection("account_deletion_requests").doc(uid).get(),
      firestore
        .collection("permanent_funding_deposits")
        .doc(verifiedCharge.id)
        .get(),
    ]);
    assert.equal(wallet.data().availableBalance, 20000);
    assert.equal(deletion.data().status, "cancelled");
    assert.equal(deposit.data().status, "successful");
    assert.equal(deposit.data().credited, true);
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
      firestore.collection("wallets").doc(uid).set(signedWallet(uid, {
        userId: uid,
        availableBalance: 0,
        pendingBalance: 0,
        pendingWithdrawalBalance: 0,
        totalDeposited: 0,
        totalSpent: 0,
        currency: "NGN",
      }, firestore)),
      firestore.collection("permanent_funding_accounts").doc(uid).set({
        uid,
        state: "ACTIVE",
        accountVersion: 1,
        providerCustomerId: "cus_pfa_review",
        providerVirtualAccountId: "van_pfa_review",
        reference: "PFA-review-reference",
      }),
    ]);
    await seedFundingBinding(firestore, account);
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
      firestore.collection("wallets").doc(uid).set(signedWallet(uid, {
        userId: uid,
        availableBalance: 0,
        pendingBalance: 0,
        pendingWithdrawalBalance: 0,
        totalDeposited: 0,
        totalSpent: 0,
        currency: "NGN",
      }, firestore)),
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
