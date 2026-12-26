const assert = require("node:assert/strict");
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { deleteApp, initializeApp } = require("firebase-admin/app");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const { createWalletStore } = require("../walletStore");
const { createWalletSeal, loadWalletSeal } = require("../walletSeal");
const { createWalletVerifier } = require("../walletIntegrityVerifier");
const { QUEUE, enqueueWalletObservation } = require("../walletIntegrityQueue");
const { createWalletIntegrityWorker } = require("../walletIntegrityWorker");
const { createDeferredProviderEvidenceWorker } = require("../walletDeferredEvidence");
const { createPermanentFundingAccountStore } = require("../permanentFundingAccountStore");
const { normalizeFunding, normalizeTransferMoney } = require("../money");
const { createFundingStore } = require("../fundingStore");
const { confirmDeposit } = require("../walletDepositConfirmation");
const { applyFundingVerificationResult } = require("../services/fundingReconciler");

function integration(name, run) {
  test(name, { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 60_000 }, async (context) => {
    const id = "demo-wallet-integrity-" + randomUUID().slice(0, 8);
    const app = initializeApp({ projectId: id }, id);
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const seal = loadWalletSeal(firestore.projectId);
    const wallets = createWalletStore({ firestore, seal });
    const verifier = createWalletVerifier({ firestore, seal });
    await Promise.all([
      wallets.ensureWallet({ userId: "student", role: "student" }),
      wallets.ensureWallet({ userId: "driver", role: "rider" }),
      firestore.doc("driver_payment_profiles/driver").set({
        driverId: "driver", isActive: true, canReceivePayment: true,
      }),
    ]);
    const student = firestore.doc("wallets/student");
    const driver = firestore.doc("wallets/driver");
    const createDeposit = (suffix, amount = 1500) => wallets.createPendingDeposit({
      txId: "dep_" + suffix, txRef: "DGF-" + suffix, userId: "student", role: "student", amount,
    });
    const credit = (suffix) => wallets.creditVerifiedDeposit({
      txId: "dep_" + suffix, flutterwaveTransactionId: "verified_" + suffix,
    });
    const pay = (suffix, amount = 300) => wallets.payDriverWithWallet({
      txId: "qr_" + suffix, studentId: "student", driverId: "driver", amount, clientRequestId: "qrpay_" + suffix,
    });
    await createDeposit("opening");
    await credit("opening");
    await run({ firestore, verifier, seal, wallets, student, driver, createDeposit, credit, pay, context });
  });
}

integration("sealed QR rejects altered, unsigned and copied balances, yet returns existing receipts", async (h) => {
  const old = (await h.student.get()).data();
  const receipt = await h.pay("first");
  const fresh = (await h.student.get()).data();
  assert.equal(fresh.availableBalance, 1190);
  assert.equal(fresh.walletVersion, 2);
  assert.equal((await h.driver.get()).get("walletVersion"), 1);
  await h.student.update({ availableBalance: 11900 });
  assert.equal((await h.pay("first")).txId, receipt.txId);
  await assert.rejects(h.pay("inflated"), { code: "WALLET_INTEGRITY_HOLD" });
  assert.equal((await h.driver.get()).get("availableBalance"), 300);
  assert.equal((await h.firestore.doc("wallet_transactions/qr_inflated").get()).exists, false);
  assert.equal(await h.verifier.verify("student"), "repaired");
  assert.equal((await h.student.get()).get("availableBalance"), 1190);
  assert.equal((await h.student.get()).get("walletVersion"), 2);
  const { walletSeal, ...unsigned } = fresh;
  await h.student.set(unsigned);
  await assert.rejects(h.pay("unsigned"), { code: "WALLET_INTEGRITY_HOLD" });
  await h.student.set({ ...fresh, walletSeal: (await h.driver.get()).get("walletSeal") });
  await assert.rejects(h.pay("copied_seal"), { code: "WALLET_INTEGRITY_HOLD" });
  await h.student.set(old);
  assert.equal(h.seal.readWallet("student", (await h.student.get()).data()).walletVersion, 1);
  const inspected = await h.verifier.inspect("student");
  assert.equal(inspected.reason, "balance_or_version_mismatch");
  await h.student.set(fresh);
  await h.pay("newer");
  assert.equal(await h.verifier.commitInspection("student", inspected), "retry");
  assert.equal((await h.student.get()).get("availableBalance"), 880);
  assert.equal(await h.verifier.verify("student"), "verified");
});

integration("one-time and permanent funding carry fractional kobo through concurrent exact postings", async (h) => {
  const account = { uid: "student", providerCustomerId: "cus_money", providerVirtualAccountId: "va_money", accountVersion: 1 };
  const permanent = createPermanentFundingAccountStore({ firestore: h.firestore, wallets: h.wallets });
  await Promise.all([
    permanent.accountRef(account.uid).set({ ...account, state: "ACTIVE", currency: "NGN" }),
    h.firestore.doc("permanent_funding_customer_index/cus_money").set(account),
    h.firestore.doc("permanent_funding_virtual_account_index/va_money").set(account),
    h.createDeposit("precision", 100),
  ]);
  const normalization = normalizeFunding("100.255", [{ amount: "0.005" }]);
  const oneTime = () => h.wallets.creditVerifiedDeposit({
    txId: "dep_precision", flutterwaveTransactionId: "precise_v3", normalization,
  });
  const charge = { id: "chg_precision", customer_id: "cus_money", reference: "pfa_precision",
    amount: "0.745", fees: [], created_datetime: "2026-11-09T12:00:00Z" };
  const config = { perTransactionLimitNaira: 20000, dailyLimitNaira: 100000,
    monthlyLimitNaira: 1000000, processingMode: "auto" };
  await Promise.all([oneTime(), permanent.creditVerifiedCharge({ account, charge, config })]);
  const wallet = await h.student.get();
  assert.equal(wallet.get("availableBalance"), 1601);
  assert.equal(wallet.get("fractionalRemainderKobo"), 1);
  assert.equal(wallet.get("walletVersion"), 3);
  assert.equal((await oneTime()).alreadyCredited, true);
  assert.equal((await permanent.creditVerifiedCharge({ account, charge, config })).alreadyProcessed, true);
  assert.equal((await h.student.get()).get("walletVersion"), 3);
  assert.equal(await h.verifier.verify("student"), "verified");
  await assert.rejects(h.wallets.creditVerifiedDeposit({
    txId: "dep_precision", flutterwaveTransactionId: "precise_v3", normalization: normalizeFunding("101.00"),
  }), { code: "wallet/provider-transaction-conflict" });

  const bad = { ...charge, id: "chg_bad_precision", reference: "bad_precision", amount: "10.00", fees: [{}] };
  const review = await permanent.creditVerifiedCharge({ account, charge: bad, config });
  assert.equal(review.reviewReason, "provider_money_invalid");
  await assert.rejects(permanent.approveReviewDeposit({ chargeId: bad.id, adminId: "finance",
    reason: "Review original evidence" }), { code: "PFA_MONEY_REVERIFICATION_REQUIRED" });
  assert.equal((await h.student.get()).get("walletVersion"), 3);
  const corrected = { ...bad, amount: "10.005", fees: [], status: "succeeded", currency: "NGN",
    payment_method_details: { type: "bank_transfer" } };
  await assert.rejects(permanent.approveReviewDeposit({ chargeId: bad.id, adminId: "finance",
    reason: "Verified corrected provider response", reverifiedCharge: { ...corrected, customer_id: "different" } }),
    { code: "PFA_CUSTOMER_BINDING_CONFLICT" });
  const approved = await permanent.approveReviewDeposit({ chargeId: bad.id, adminId: "finance",
    reason: "Verified corrected provider response", reverifiedCharge: corrected });
  assert.equal(approved.creditedAmount, 10);
  assert.equal((await h.student.get()).get("fractionalRemainderKobo"), 2);
  assert.equal((await permanent.approveReviewDeposit({ chargeId: bad.id, adminId: "finance",
    reason: "Retry corrected approval", reverifiedCharge: corrected })).alreadyProcessed, true);
  assert.equal((await h.student.get()).get("walletVersion"), 4);
  assert.equal(await h.verifier.verify("student"), "verified");
});

integration("a deferred deposit retains the original half-up evidence through recovery", async (h) => {
  await h.createDeposit("held_precision", 100);
  await h.student.update({ availableBalance: 9999 });
  await h.firestore.doc("permanent_funding_remainders/student").set({ amountKobo: -1 });
  const normalization = normalizeFunding("100.005", [{ amount: "0.005" }]);
  const input = { txId: "dep_held_precision", flutterwaveTransactionId: "held_precision", normalization };
  await assert.rejects(h.wallets.creditVerifiedDeposit(input), { code: "WALLET_INTEGRITY_HOLD" });
  assert.equal(await h.verifier.verify("student"), "repaired");
  const worker = createDeferredProviderEvidenceWorker({ firestore: h.firestore, wallets: h.wallets });
  assert.equal((await worker()).applied, 1);
  const receipt = await h.firestore.doc("wallet_transactions/dep_held_precision").get();
  assert.equal(receipt.get("grossAmountKobo"), 10001);
  assert.equal(receipt.get("normalization").principal.reportedNgn, "100.005");
  assert.equal((await h.student.get()).get("fractionalRemainderKobo"), 1);
  assert.equal(await h.verifier.verify("student"), "verified");
});

integration("concurrent native confirmations and status repair preserve the committed carried credit", async (h) => {
  await h.createDeposit("carry_seed", 100);
  await h.wallets.creditVerifiedDeposit({ txId: "dep_carry_seed", flutterwaveTransactionId: "carry_seed",
    normalization: normalizeFunding("0.75") });
  const funding = createFundingStore({ firestore: h.firestore });
  const create = async (suffix) => (await funding.createOrLoadIntent({
    userId: "student", role: "student", clientRequestId: "request_" + suffix,
    amount: 1500, txRef: "DGF-" + suffix, depositId: "dep_" + suffix, leaseOwner: "test_api",
  })).intent;
  const intent = await create("concurrent_carry");
  let arrivals = 0;
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  const flutterwave = { verifyTransactionById: async () => assert.fail("Unexpected ID verification"),
    verifyTransactionByReference: async () => {
    if (++arrivals === 2) release();
    await ready;
    return { id: 123401, status: "successful", tx_ref: intent.txRef, amount: "0.50", currency: "NGN" };
  } };
  const results = await Promise.all([1, 2].map(() => confirmDeposit({ wallets: h.wallets, flutterwave, txRef: intent.txRef })));
  assert.deepEqual(results.map((row) => row.alreadyCredited).sort(), [false, true]);
  for (const result of results) {
    assert.equal(result.creditedAmount, 1);
    assert.equal(result.grossAmountKobo, 50);
    assert.equal(result.netDepositKobo, 50);
    assert.equal(result.remainderBeforeKobo, 75);
    assert.equal(result.remainderAfterKobo, 25);
    await applyFundingVerificationResult({ funding, intent, result });
  }
  await funding.updateIntentState({ intentId: intent.intentId, status: "CREDITED",
    creditedAmount: 1500, providerTransactionId: 999999 });
  assert.equal((await h.firestore.doc("funding_intents/" + intent.intentId).get()).get("creditedAmount"), 1);
  assert.equal((await h.firestore.doc("funding_intents/" + intent.intentId).get()).get("providerTransactionId"), 123401);
  const receipt = await h.firestore.doc("wallet_transactions/" + intent.depositId).get();
  assert.equal(receipt.get("creditedAmount"), 1);
  assert.equal(receipt.get("settledAmount"), 0);
  await assert.rejects(h.wallets.creditVerifiedDeposit({ txId: intent.depositId, fundingIntentId: intent.intentId,
    creditedPrincipalAmount: 0, flutterwaveTransactionId: 123402, normalization: normalizeFunding("0.50") }),
    { code: "wallet/provider-transaction-conflict" });
  assert.equal((await h.wallets.depositProviderTransactionClaimRef(123402).get()).exists, false);

  const zero = await create("zero_credit");
  await assert.rejects(funding.updateIntentState({ intentId: zero.intentId, status: "CREDITED", creditedAmount: 1500 }),
    /committed, bound deposit/);
  const credited = await confirmDeposit({ wallets: h.wallets, txRef: zero.txRef, flutterwave: {
    verifyTransactionById: async () => assert.fail("Unexpected ID verification"),
    verifyTransactionByReference: async () => ({ id: 123403, status: "successful", tx_ref: zero.txRef,
      amount: "0.01", currency: "NGN" }),
  } });
  assert.equal(credited.creditedAmount, 0);
  await h.firestore.doc("funding_intents/" + zero.intentId).update({ status: "AWAITING_PAYMENT", creditedAmount: null });
  await funding.updateIntentState({ intentId: zero.intentId, status: "FAILED" });
  assert.equal((await h.firestore.doc("wallet_transactions/" + zero.depositId).get()).get("status"), "successful");
  assert.equal((await funding.repairCreditedIntent({ intentId: zero.intentId, userId: "student" })).creditedAmount, 0);
  assert.equal((await h.student.get()).get("availableBalance"), 1501);
  assert.equal((await h.student.get()).get("fractionalRemainderKobo"), 26);
  assert.equal(await h.verifier.verify("student"), "verified");
});

integration("success and reversal retained in one hold keep separate payout decimal evidence", async (h) => {
  await h.pay("payout_precision");
  await h.firestore.doc("driver_bank_accounts/bank").set({
    bankAccountId: "bank", userId: "driver", bankCode: "058", accountNumberLast4: "6789",
    bankName: "Test Bank", accountName: "Test Driver", encryptedAccountNumber: "encrypted-test-value",
    isVerified: true, isDeleted: false,
  });
  const locked = await h.wallets.lockWithdrawalRequest({ withdrawalId: "payout_precision", driverId: "driver",
    bankAccountId: "bank", amount: 200, clientRequestId: "request_precision", flutterwaveReference: "precision_ref",
    idempotencyKey: "idempotency_precision", dayKey: "2026-11-18", dailyLimitAmount: 50000, feeAmount: 10,
    feePolicyVersion: "test_fee_v1", providerTransport: "fly_gateway_v1", providerKeyVersion: "test_v1",
    providerCallbackUrl: "https://example.com/withdrawals", providerNarration: "Test withdrawal" });
  await h.driver.update({ availableBalance: 9999 });
  const retain = async (providerStatus, reported) => {
    const fields = { attemptId: locked.attempt.attemptId, providerStatus, providerTransferId: "precision_transfer",
      amount: 190, amountNormalization: normalizeTransferMoney(reported).normalization, currency: "NGN" };
    await h.wallets.recordWithdrawalAttemptProviderStatus({ ...fields, providerReference: "precision_ref" });
    await assert.rejects(h.wallets.finalizeWithdrawal({ ...fields, withdrawalId: "payout_precision",
      flutterwaveReference: "precision_ref" }), { code: "WALLET_INTEGRITY_HOLD" });
  };
  await retain("successful", "190.004");
  await retain("reversed", "190.000");
  assert.equal((await h.firestore.collection("wallet_integrity_provider_evidence").get()).size, 2);
  assert.equal(await h.verifier.verify("driver"), "repaired");
  let current = Date.now();
  const recover = createDeferredProviderEvidenceWorker({ firestore: h.firestore, wallets: h.wallets, now: () => current });
  await recover();
  current += 300_000;
  await recover();
  const success = await h.firestore.doc("accounting_journals/payout_precision_success").get();
  const reversal = await h.firestore.doc("accounting_journals/payout_precision_provider_reversal").get();
  assert.equal(success.get("metadata.providerAmountNormalization.reportedNgn"), "190.004");
  assert.equal(reversal.get("metadata.providerAmountNormalization.reportedNgn"), "190.000");
  assert.equal((await h.driver.get()).get("availableBalance"), 300);
  assert.equal((await h.driver.get()).get("pendingWithdrawalBalance"), 0);
  assert.equal(await h.verifier.verify("driver"), "verified");
});

integration("missing wallet history cannot be repaired or reprovisioned as a fresh balance", async (h) => {
  await h.pay("first");
  await h.firestore.doc("wallet_ledger/ledger_dep_opening").delete();
  assert.equal(await h.verifier.verify("student"), "held");
  assert.equal((await h.student.get()).get("integrityHold"), true);
  await assert.rejects(h.pay("after_gap"), { code: "WALLET_INTEGRITY_HOLD" });
  await h.student.delete();
  await assert.rejects(h.wallets.ensureWallet({ userId: "student", role: "student" }), { code: "WALLET_INTEGRITY_HOLD" });
});

integration("distinct concurrent QR payments cannot both spend the same funds", async (h) => {
  const results = await Promise.allSettled([h.pay("competing_one", 1000), h.pay("competing_two", 1000)]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.find((result) => result.status === "rejected").reason.code, "wallet/insufficient-balance");
  assert.equal((await h.student.get()).get("availableBalance"), 490);
  assert.equal((await h.driver.get()).get("availableBalance"), 1000);
  assert.equal(await h.verifier.verify("student"), "verified");
});

integration("verified funding survives a hold and is applied exactly once after repair", async (h) => {
  await h.createDeposit("deferred", 700);
  await h.student.update({ availableBalance: 9999 });
  await assert.rejects(h.credit("deferred"), { code: "WALLET_INTEGRITY_HOLD" });
  await assert.rejects(h.credit("deferred"), { code: "WALLET_INTEGRITY_HOLD" });
  assert.equal((await h.firestore.collection("wallet_integrity_provider_evidence").get()).size, 1);
  assert.equal((await h.student.get()).get("walletVersion"), 1);
  assert.equal(await h.verifier.verify("student"), "repaired");
  const recover = createDeferredProviderEvidenceWorker({ firestore: h.firestore, wallets: h.wallets });
  const concurrent = await Promise.all([recover(), recover()]);
  assert.equal(concurrent.reduce((n, run) => n + run.applied, 0), 1);
  assert.equal((await h.student.get()).get("availableBalance"), 2200);
  assert.equal((await h.student.get()).get("walletVersion"), 2);
  assert.equal((await h.credit("deferred")).alreadyCredited, true);
  assert.equal(await h.verifier.verify("student"), "verified");
});

integration("verified payout settlement and reversal survive separate wallet holds", async (h) => {
  await h.pay("payout_funding");
  await h.firestore.doc("driver_bank_accounts/bank").set({
    bankAccountId: "bank", userId: "driver", bankCode: "058", accountNumberLast4: "6789",
    bankName: "Test Bank", accountName: "Test Driver", encryptedAccountNumber: "encrypted-test-value",
    isVerified: true, isDeleted: false,
  });
  const lock = (withdrawalId, reference) => h.wallets.lockWithdrawalRequest({
    withdrawalId, driverId: "driver", bankAccountId: "bank", amount: 200,
    clientRequestId: "withdrawal_" + withdrawalId, flutterwaveReference: reference, idempotencyKey: "provider_" + withdrawalId,
    dayKey: "2026-11-18", dailyLimitAmount: 50000, feeAmount: 10, feePolicyVersion: "test_fee_v1",
    providerTransport: "fly_gateway_v1", providerKeyVersion: "test_v1",
    providerCallbackUrl: "https://example.com/withdrawals", providerNarration: "Test withdrawal",
  });
  const locked = await lock("withdrawal", "provider_ref");
  assert.equal((await h.driver.get()).get("pendingWithdrawalBalance"), 200);
  const identity = {
    attemptId: locked.attempt.attemptId, providerTransferId: "provider_transfer", amount: 190, currency: "NGN",
  };
  const settle = async (providerStatus) => {
    await h.wallets.recordWithdrawalAttemptProviderStatus({
      ...identity, providerStatus, providerReference: "provider_ref",
    });
    return h.wallets.finalizeWithdrawal({
      ...identity, providerStatus, withdrawalId: "withdrawal", flutterwaveReference: "provider_ref",
    });
  };
  const work = createDeferredProviderEvidenceWorker({ firestore: h.firestore, wallets: h.wallets });
  await h.driver.update({ pendingWithdrawalBalance: 0 });
  await assert.rejects(settle("successful"), { code: "WALLET_INTEGRITY_HOLD" });
  assert.equal((await h.firestore.doc("withdrawals/withdrawal").get()).get("status"), "processing");
  assert.equal(await h.verifier.verify("driver"), "repaired");
  assert.equal((await h.driver.get()).get("pendingWithdrawalBalance"), 200);
  assert.equal((await work()).applied, 1);
  assert.equal((await h.driver.get()).get("pendingWithdrawalBalance"), 0);
  assert.equal((await h.driver.get()).get("walletVersion"), 3);
  await h.driver.update({ availableBalance: 9000 });
  await assert.rejects(settle("reversed"), { code: "WALLET_INTEGRITY_HOLD" });
  assert.equal(await h.verifier.verify("driver"), "repaired");
  assert.equal((await work()).applied, 1);
  assert.equal((await work()).applied, 0);
  assert.equal((await h.driver.get()).get("availableBalance"), 300);
  assert.equal((await h.driver.get()).get("walletVersion"), 4);
  assert.equal(await h.verifier.verify("driver"), "verified");

  const second = await lock("second_withdrawal", "second_ref");
  const failed = {
    attemptId: second.attempt.attemptId, providerTransferId: "failed_transfer",
    providerReference: "second_ref", amount: 190, currency: "NGN", providerStatus: "failed",
  };
  await h.wallets.recordWithdrawalAttemptProviderStatus(failed);
  await h.driver.update({ availableBalance: 5000 });
  await assert.rejects(h.wallets.reverseWithdrawalPending({
    withdrawalId: "second_withdrawal", attemptId: failed.attemptId, adminId: "finance",
    providerStatus: failed.providerStatus, providerTransferId: failed.providerTransferId,
  }), { code: "WALLET_INTEGRITY_HOLD" });
  assert.equal(await h.verifier.verify("driver"), "repaired");
  assert.equal((await work()).applied, 1);
  assert.equal((await h.driver.get()).get("availableBalance"), 300);
  assert.equal((await h.driver.get()).get("walletVersion"), 6);
  assert.equal(await h.verifier.verify("driver"), "verified");
});

integration("sweep recovers a dropped wallet event and an expired lease", async (h) => {
  const oldest = (await h.student.get()).updateTime;
  await h.pay("first");
  const current = await h.student.get();
  const observe = (stamp) => enqueueWalletObservation(h.firestore, "student", { observedAt: stamp, deleted: false });
  assert.equal(await observe(current.updateTime), true);
  assert.equal(await observe(oldest), false);
  const entry = h.firestore.collection(QUEUE).doc("student");
  const expired = Timestamp.fromMillis(Date.now() - 1_000);
  await entry.update({ lease: "crashed", leaseUntil: expired, dueAt: expired });

  await h.student.update({ availableBalance: 9900 });
  const logger = { error: () => assert.fail("verifier reported an error") };
  const worker = createWalletIntegrityWorker({
    firestore: h.firestore, verifier: h.verifier, seal: h.seal, logger, sweepIntervalMs: 0,
  });
  await worker();
  assert.equal((await h.student.get()).get("availableBalance"), 1190);
  await h.driver.update({ availableBalance: 9999 });
  for (let i = 0; i < 5 && (await h.driver.get()).get("availableBalance") !== 300; i++) await worker();
  assert.equal((await h.driver.get()).get("availableBalance"), 300);
  assert.equal((await entry.get()).get("lease"), null);
});

integration("lag warns at 60 seconds and pages at five minutes while payments continue", async (h) => {
  let time = Date.now();
  const alerts = [];
  await enqueueWalletObservation(h.firestore, "student", {
    observedAt: (await h.student.get()).updateTime, eventAt: Timestamp.fromMillis(time - 61_000), deleted: false,
  });
  await h.firestore.collection(QUEUE).doc("student").update({ dueAt: Timestamp.fromMillis(time + 900_000) });
  const worker = createWalletIntegrityWorker({
    firestore: h.firestore, verifier: h.verifier, seal: h.seal, now: () => time,
    logger: { warn: ({ event }) => alerts.push(event), error: ({ event }) => alerts.push(event) },
  });
  await worker();
  time += 240_000;
  await worker();
  assert.deepEqual(alerts, ["wallet_integrity_verifier_lag", "wallet_integrity_verifier_page"]);
  assert.equal((await h.pay("lag_does_not_block")).walletBalance, 1190);
});

integration("key rotation preserves the financial version and spending pause preserves QR recovery", async (h) => {
  const receipt = await h.pay("first");
  const { keys } = JSON.parse(process.env.WALLET_INTEGRITY_KEYRING);
  const newSeal = createWalletSeal({ projectId: h.firestore.projectId, keyring: JSON.stringify({
    activeKeyId: "rotated", keys: { ...keys, rotated: Buffer.alloc(32, 42).toString("base64url") },
  }) });
  const rotated = createWalletVerifier({ firestore: h.firestore, seal: newSeal });
  process.env.WALLET_SPENDING_PAUSED = "true";
  h.context.after(() => { process.env.WALLET_SPENDING_PAUSED = "false"; });
  assert.equal((await h.pay("first")).txId, receipt.txId);
  await assert.rejects(h.pay("paused"), { code: "WALLET_SPENDING_PAUSED" });
  assert.equal(await rotated.verify("student"), "resealed");
  const verified = await h.student.get();
  assert.equal(verified.get("walletSealKeyId"), "rotated");
  assert.equal(verified.get("walletVersion"), 2);
  assert.equal(newSeal.readWallet("student", verified.data()).availableKobo, 119_000);
});
