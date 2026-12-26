const { signedWallet } = require("../test-support/wallet-fixtures.cjs");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { buildWalletDocument, createWalletStore } = require("../walletStore");

test("concurrent submissions of one QR request commit one financial effect", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
  timeout: 60_000,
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
  const clientRequestId = "qrpay_duplicate_123";
  const input = { studentId, driverId, amount: 300, clientRequestId };
  const [studentBefore, driverBefore] = await Promise.all([
    studentWallet.get(),
    driverWallet.get(),
  ]);
  assert.equal(studentBefore.data().availableBalance, 500);
  assert.equal(studentBefore.data().pendingWithdrawalBalance, 0);
  assert.equal(studentBefore.data().fractionalRemainderKobo, 0);
  assert.equal(studentBefore.data().walletVersion, 1);
  assert.equal(driverBefore.data().availableBalance, 0);
  assert.equal(driverBefore.data().pendingWithdrawalBalance, 0);
  assert.equal(driverBefore.data().fractionalRemainderKobo, 0);
  assert.equal(driverBefore.data().walletVersion, 0);

  const submissions = await Promise.all([
    wallets.payDriverWithWallet({ ...input, txId: `${tag}_first` }),
    wallets.payDriverWithWallet({ ...input, txId: `${tag}_retry` }),
  ]);

  assert.equal(submissions[0].txId, submissions[1].txId);
  assert.deepEqual(
    submissions.map((submission) => submission.idempotent).sort(),
    [false, true]
  );
  const transactionId = submissions[0].txId;
  const [student, driver, receipt, studentLedger, driverLedger, operation] =
    await Promise.all([
      studentWallet.get(),
      driverWallet.get(),
      firestore.collection("wallet_transactions").doc(transactionId).get(),
      firestore.collection("wallet_ledger").doc(`ledger_${transactionId}_student`).get(),
      firestore.collection("wallet_ledger").doc(`ledger_${transactionId}_driver`).get(),
      firestore.collection("wallet_payment_attempts")
        .doc(`${studentId}_${clientRequestId}`).get(),
    ]);

  assert.equal(student.data().availableBalance, 190);
  assert.equal(student.data().pendingWithdrawalBalance, 0);
  assert.equal(student.data().fractionalRemainderKobo, 0);
  assert.equal(student.data().walletVersion, 2);
  assert.equal(driver.data().availableBalance, 300);
  assert.equal(driver.data().pendingWithdrawalBalance, 0);
  assert.equal(driver.data().fractionalRemainderKobo, 0);
  assert.equal(driver.data().walletVersion, 1);
  assert.equal(receipt.exists, true);
  assert.equal(studentLedger.exists, true);
  assert.equal(driverLedger.exists, true);
  assert.equal(operation.data().transactionId, transactionId);
  assert.equal(operation.data().journal.balanced, true);
  assert.equal(operation.data().journal.studentDebitAmount, 310);
  assert.equal(operation.data().journal.driverCreditAmount, 300);
  assert.equal(operation.data().journal.platformFeeCreditAmount, 10);

  const receipts = await firestore.collection("wallet_transactions")
    .where("activityOwnerId", "==", driverId).get();
  const ledgerRows = await firestore.collection("wallet_ledger")
    .where("transactionId", "==", transactionId).get();
  assert.equal(receipts.size, 1);
  assert.equal(ledgerRows.size, 2);
});

test("competing QR requests retain one balanced effect without overspending", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
  timeout: 60_000,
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
  const requests = [
    {
      txId: `${tag}_payment_a`,
      studentId,
      driverId,
      amount: 300,
      clientRequestId: "qrpay_distinct_a_123",
    },
    {
      txId: `${tag}_payment_b`,
      studentId,
      driverId,
      amount: 300,
      clientRequestId: "qrpay_distinct_b_123",
    },
  ];
  const [studentBefore, driverBefore] = await Promise.all([
    studentWallet.get(),
    driverWallet.get(),
  ]);
  assert.equal(studentBefore.data().availableBalance, 500);
  assert.equal(studentBefore.data().pendingWithdrawalBalance, 0);
  assert.equal(studentBefore.data().fractionalRemainderKobo, 0);
  assert.equal(studentBefore.data().walletVersion, 1);
  assert.equal(driverBefore.data().availableBalance, 0);
  assert.equal(driverBefore.data().pendingWithdrawalBalance, 0);
  assert.equal(driverBefore.data().fractionalRemainderKobo, 0);
  assert.equal(driverBefore.data().walletVersion, 0);

  const submissions = await Promise.allSettled(
    requests.map((request) => wallets.payDriverWithWallet(request))
  );
  const fulfilled = submissions.filter((submission) => submission.status === "fulfilled");
  const rejected = submissions.filter((submission) => submission.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(fulfilled[0].value.idempotent, false);
  assert.equal(rejected[0].reason.code, "wallet/insufficient-balance");

  const transactionId = fulfilled[0].value.txId;
  const winningRequest = requests.find((request) => request.txId === transactionId);
  const losingRequest = requests.find((request) => request.txId !== transactionId);
  const [student, driver, receipt, studentLedger, driverLedger, winnerOperation,
    loserOperation] = await Promise.all([
    studentWallet.get(),
    driverWallet.get(),
    firestore.collection("wallet_transactions").doc(transactionId).get(),
    firestore.collection("wallet_ledger").doc(`ledger_${transactionId}_student`).get(),
    firestore.collection("wallet_ledger").doc(`ledger_${transactionId}_driver`).get(),
    firestore.collection("wallet_payment_attempts")
      .doc(`${studentId}_${winningRequest.clientRequestId}`).get(),
    firestore.collection("wallet_payment_attempts")
      .doc(`${studentId}_${losingRequest.clientRequestId}`).get(),
  ]);

  assert.equal(student.data().availableBalance, 190);
  assert.equal(student.data().pendingWithdrawalBalance, 0);
  assert.equal(student.data().fractionalRemainderKobo, 0);
  assert.equal(student.data().walletVersion, 2);
  assert.equal(driver.data().availableBalance, 300);
  assert.equal(driver.data().pendingWithdrawalBalance, 0);
  assert.equal(driver.data().fractionalRemainderKobo, 0);
  assert.equal(driver.data().walletVersion, 1);
  assert.equal(receipt.exists, true);
  assert.equal(studentLedger.exists, true);
  assert.equal(driverLedger.exists, true);
  assert.equal(winnerOperation.data().transactionId, transactionId);
  assert.equal(winnerOperation.data().journal.balanced, true);
  assert.equal(winnerOperation.data().journal.studentDebitAmount, 310);
  assert.equal(winnerOperation.data().journal.driverCreditAmount, 300);
  assert.equal(winnerOperation.data().journal.platformFeeCreditAmount, 10);
  assert.equal(loserOperation.exists, false);

  const receipts = await firestore.collection("wallet_transactions")
    .where("activityOwnerId", "==", driverId).get();
  const ledgerRows = await firestore.collection("wallet_ledger")
    .where("transactionId", "==", transactionId).get();
  assert.equal(receipts.size, 1);
  assert.equal(ledgerRows.size, 2);
});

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

test("6, 10, and 15 distinct students can concurrently pay one driver exactly once", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
  timeout: 120_000,
}, async (context) => {
  const tag = randomUUID();
  const app = initializeApp({
    projectId: process.env.GCLOUD_PROJECT ?? "demo-uniride-funding",
  }, tag);
  context.after(() => deleteApp(app));
  const firestore = getFirestore(app);
  const wallets = createWalletStore({ firestore });

  for (const concurrency of [6, 10, 15]) {
    const driverId = `driver_${concurrency}_${tag}`;
    const driverWallet = firestore.collection("wallets").doc(driverId);
    const students = Array.from({ length: concurrency }, (_, index) => ({
      id: `student_${concurrency}_${index}_${tag}`,
      requestId: `qrpay_wave_${concurrency}_${String(index).padStart(2, "0")}`,
    }));
    await Promise.all([
      driverWallet.set(signedWallet(driverId, { role: "rider" }, firestore)),
      firestore.collection("driver_payment_profiles").doc(driverId).set({
        driverId,
        displayName: `Driver ${concurrency}`,
        isActive: true,
        canReceivePayment: true,
      }),
      ...students.map(({ id }) => firestore.collection("wallets").doc(id).set(
        signedWallet(id, {
          ...buildWalletDocument({ userId: id, role: "student" }),
          availableBalance: 500,
        }, firestore)
      )),
    ]);

    const results = await Promise.all(students.map(({ id, requestId }, index) =>
      wallets.payDriverWithWallet({
        txId: `${tag}_${concurrency}_${index}`,
        studentId: id,
        driverId,
        amount: 50,
        clientRequestId: requestId,
      })
    ));
    assert.equal(new Set(results.map((result) => result.txId)).size, concurrency);
    assert.equal(results.every((result) => result.idempotent === false), true);

    const [driverAfter, receipts, studentWallets] = await Promise.all([
      driverWallet.get(),
      firestore.collection("wallet_transactions").where("activityOwnerId", "==", driverId).get(),
      Promise.all(students.map(({ id }) => firestore.collection("wallets").doc(id).get())),
    ]);
    assert.equal(driverAfter.data().availableBalance, concurrency * 50);
    assert.equal(driverAfter.data().walletVersion, concurrency);
    assert.equal(driverAfter.data().totalReceived, concurrency * 50);
    assert.equal(receipts.size, concurrency);
    for (const studentWallet of studentWallets) {
      assert.equal(studentWallet.data().availableBalance, 440);
      assert.equal(studentWallet.data().walletVersion, 2);
      assert.equal(studentWallet.data().totalSpent, 60);
    }
    for (const result of results) {
      const ledgers = await firestore.collection("wallet_ledger")
        .where("transactionId", "==", result.txId).get();
      assert.equal(ledgers.size, 2);
    }
  }
});
