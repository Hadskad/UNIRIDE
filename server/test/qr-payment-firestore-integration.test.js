const { signedWallet } = require("../test-support/wallet-fixtures.cjs");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { buildWalletDocument, createWalletStore } = require("../walletStore");

test("the emulator serializes cancellation and competing submissions of the same payment", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
  timeout: 30_000,
}, async (context) => {
  const tag = randomUUID();
  const app = initializeApp({
    projectId: process.env.GCLOUD_PROJECT ?? "demo-uniride-funding",
  }, tag);
  context.after(() => deleteApp(app));
  const firestore = getFirestore(app);
  const wallets = createWalletStore({ firestore });
  const studentId = `student_${tag}`;
  const driverId = `driver_${tag}`;
  const studentWallet = firestore.collection("wallets").doc(studentId);
  const driverWallet = firestore.collection("wallets").doc(driverId);
  await Promise.all([
    studentWallet.set(signedWallet(studentId, {
      ...buildWalletDocument({ userId: studentId, role: "student" }),
      availableBalance: 500,
    }, firestore)),
    driverWallet.set(signedWallet(driverId, { role: "rider" }, firestore)),
    firestore.collection("driver_payment_profiles").doc(driverId).set({
      driverId,
      displayName: "Driver",
      isActive: true,
      canReceivePayment: true,
    }),
  ]);

  const input = { studentId, driverId, amount: 300, clientRequestId: "qrpay_race_123" };
  const pay = (suffix) => wallets.payDriverWithWallet({ ...input, txId: `${tag}_${suffix}` });
  const [first, close, retry] = await Promise.allSettled([
    pay("first"),
    wallets.closePayDriverPayment(input),
    pay("retry"),
  ]);
  assert.equal(close.status, "fulfilled");
  const final = await wallets.getPayDriverPaymentStatus(input);
  assert.deepEqual(close.value, final);

  const paid = final.status === "successful";
  for (const submission of [first, retry]) {
    if (paid) {
      assert.equal(submission.status, "fulfilled");
      assert.equal(submission.value.txId, final.txId);
    } else {
      assert.equal(final.status, "not_completed");
      assert.equal(submission.status, "rejected");
      assert.equal(submission.reason.code, "wallet/idempotency-conflict");
    }
  }
  assert.equal((await studentWallet.get()).data().availableBalance, paid ? 190 : 500);
  assert.equal((await driverWallet.get()).data().availableBalance, paid ? 300 : 0);
  const receipts = await firestore.collection("wallet_transactions")
    .where("activityOwnerId", "==", driverId).get();
  assert.equal(receipts.size, paid ? 1 : 0);
});
