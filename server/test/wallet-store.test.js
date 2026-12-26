const { seedWallet } = require("../test-support/wallet-fixtures.cjs");
const { loadWalletSeal } = require("../walletSeal");
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeTransferMoney } = require("../money");

const {
  ACCOUNTING_ACCOUNTS_COLLECTION,
  ACCOUNTING_ENTRIES_COLLECTION,
  ACCOUNTING_JOURNALS_COLLECTION,
  DEPOSIT_COMMISSION_RATE_BPS,
  WALLET_CURRENCY,
  WALLET_PROVIDER_FLUTTERWAVE,
  buildFlutterwaveClearingAccountId,
  buildOpeningBalanceOffsetAccountId,
  buildOperatingBankAccountId,
  buildPendingDepositTransaction,
  buildPlatformFeeRevenueAccountId,
  buildUserAvailableLiabilityAccountId,
  buildUserPendingWithdrawalLiabilityAccountId,
  buildWalletDocument,
  calculateDepositCommission,
  createWalletStore,
} = require("../walletStore");

function createFakeFirestore({ enforceReadBeforeWrite = false } = {}) {
  const documents = new Map();
  const operationCounts = { documentReads: 0, documentWrites: 0 };

  function snapshotFor(path) {
    return {
      id: path.split("/").pop(),
      exists: documents.has(path),
      data() {
        return documents.get(path);
      },
    };
  }

  function refFor(path) {
    return {
      path,
      async get() {
        operationCounts.documentReads += 1;
        return snapshotFor(path);
      },
      async update(data) {
        operationCounts.documentWrites += 1;
        if (!documents.has(path)) {
          throw new Error(`Document does not exist: ${path}`);
        }
        documents.set(path, { ...documents.get(path), ...data });
      },
    };
  }

  function comparable(value) {
    if (value instanceof Date) return value.getTime();
    if (typeof value?.toMillis === "function") return value.toMillis();
    return value;
  }

  function fieldValue(doc, field) {
    return String(field) === "__name__"
      ? doc.id
      : comparable(doc.data()?.[field]);
  }

  function queryFor(
    collectionName,
    filters = [],
    orders = [],
    rowLimit = null,
    cursorValues = null
  ) {
    return {
      where(field, op, value) {
        return queryFor(
          collectionName,
          [...filters, { field, op, value }],
          orders,
          rowLimit,
          cursorValues
        );
      },
      orderBy(field, direction = "asc") {
        return queryFor(
          collectionName,
          filters,
          [...orders, { field, direction }],
          rowLimit,
          cursorValues
        );
      },
      limit(limit) {
        return queryFor(collectionName, filters, orders, limit, cursorValues);
      },
      startAfter(...values) {
        return queryFor(collectionName, filters, orders, rowLimit, values);
      },
      count() {
        return {
          async get() {
            const snapshot = await queryFor(
              collectionName,
              filters,
              [],
              null,
              null
            ).get();
            return { data: () => ({ count: snapshot.docs.length }) };
          },
        };
      },
      aggregate(specification) {
        return {
          async get() {
            const snapshot = await queryFor(
              collectionName,
              filters,
              [],
              null,
              null
            ).get();
            const result = {};
            for (const [name, field] of Object.entries(specification)) {
              if (field.aggregateType === "count") {
                result[name] = snapshot.docs.length;
              } else if (field.aggregateType === "sum") {
                result[name] = snapshot.docs.reduce((sum, document) => {
                  const value = document.data()?.[field._field];
                  return typeof value === "number" && Number.isFinite(value)
                    ? sum + value
                    : sum;
                }, 0);
              } else {
                throw new Error(`Unsupported fake aggregate: ${field.aggregateType}`);
              }
            }
            return {
              data: () => result,
              readTime: { toMillis: () => 1785405600000 },
            };
          },
        };
      },
      async get() {
        let docs = Array.from(documents.entries())
          .filter(([path]) => path.startsWith(`${collectionName}/`))
          .map(([path]) => snapshotFor(path));

        for (const filter of filters) {
          docs = docs.filter((doc) => {
            const data = doc.data() ?? {};
            const left = comparable(data[filter.field]);
            const right = comparable(filter.value);
            if (filter.op === "==") return left === right;
            if (filter.op === "in") {
              return Array.isArray(filter.value) && filter.value.includes(left);
            }
            if (filter.op === "<=") {
              return typeof left === typeof right && left <= right;
            }
            if (filter.op === ">=") {
              return typeof left === typeof right && left >= right;
            }
            throw new Error(`Unsupported fake query operator: ${filter.op}`);
          });
        }

        if (orders.length > 0) {
          docs.sort((a, b) => {
            for (const order of orders) {
              const left = fieldValue(a, order.field);
              const right = fieldValue(b, order.field);
              const comparison = left < right ? -1 : left > right ? 1 : 0;
              if (comparison !== 0) {
                return order.direction === "desc" ? -comparison : comparison;
              }
            }
            return 0;
          });
        }

        if (cursorValues != null) {
          docs = docs.filter((doc) => {
            for (let index = 0; index < orders.length; index += 1) {
              const order = orders[index];
              const left = fieldValue(doc, order.field);
              const right = comparable(cursorValues[index]);
              const comparison = left < right ? -1 : left > right ? 1 : 0;
              if (comparison !== 0) {
                return order.direction === "desc"
                  ? comparison < 0
                  : comparison > 0;
              }
            }
            return false;
          });
        }

        if (rowLimit != null) docs = docs.slice(0, rowLimit);

        return {
          empty: docs.length === 0,
          docs,
        };
      },
    };
  }

  return {
    documents,
    operationCounts,
    collection(name) {
      return {
        doc(id) {
          return refFor(`${name}/${id}`);
        },
        where(field, op, value) {
          return queryFor(name).where(field, op, value);
        },
        orderBy(field, direction = "asc") {
          return queryFor(name).orderBy(field, direction);
        },
        aggregate(specification) {
          return queryFor(name).aggregate(specification);
        },
      };
    },
    lastTransactionOptions: null,
    async runTransaction(callback, options) {
      this.lastTransactionOptions = options ?? null;
      let hasWritten = false;
      const assertReadable = () => {
        if (enforceReadBeforeWrite && hasWritten) {
          throw new Error('Fake Firestore forbids transaction reads after writes.');
        }
      };
      const markWrite = () => {
        hasWritten = true;
      };
      const transaction = {
        async get(ref) {
          assertReadable();
          if (!ref.path && typeof ref.get === "function") return ref.get();
          operationCounts.documentReads += 1;
          return snapshotFor(ref.path);
        },
        create(ref, data) {
          markWrite();
          operationCounts.documentWrites += 1;
          if (documents.has(ref.path)) {
            throw new Error(`Document already exists: ${ref.path}`);
          }
          documents.set(ref.path, data);
        },
        set(ref, data, options) {
          markWrite();
          operationCounts.documentWrites += 1;
          const existing = documents.get(ref.path) ?? {};
          documents.set(ref.path, options?.merge ? { ...existing, ...data } : data);
        },
        update(ref, data) {
          markWrite();
          operationCounts.documentWrites += 1;
          if (!documents.has(ref.path)) {
            throw new Error(`Document does not exist: ${ref.path}`);
          }
          documents.set(ref.path, { ...documents.get(ref.path), ...data });
        },
      };

      return callback(transaction);
    },
  };
}

test("buildWalletDocument creates the default backend-owned wallet shape", () => {
  const wallet = buildWalletDocument({
    userId: "student_1",
    role: "student",
    timestamp: "server-time",
  });

  assert.deepEqual(wallet, {
    ...loadWalletSeal().walletFields("student_1"),
    role: "student",
    currency: WALLET_CURRENCY,
    availableBalance: 0,
    pendingBalance: 0,
    pendingWithdrawalBalance: 0,
    activeWithdrawalId: null,
    activeWithdrawalStartedAt: null,
    withdrawalConcurrencyVersion: 2,
    totalDeposited: 0,
    totalDepositFees: 0,
    totalSpent: 0,
    totalWithdrawn: 0,
    createdAt: "server-time",
    updatedAt: "server-time",
  });
});

test("calculateDepositCommission defaults to no deposit commission", () => {
  assert.deepEqual(calculateDepositCommission(100), {
    grossAmount: 100,
    commissionRateBps: DEPOSIT_COMMISSION_RATE_BPS,
    commissionAmount: 0,
    creditedAmount: 100,
    commissionCurrency: WALLET_CURRENCY,
  });
  assert.equal(calculateDepositCommission(155).commissionAmount, 0);
  assert.equal(calculateDepositCommission(155).creditedAmount, 155);
  assert.equal(calculateDepositCommission(999).commissionAmount, 0);
  assert.equal(calculateDepositCommission(999).creditedAmount, 999);
});

test("buildPendingDepositTransaction creates the pending Flutterwave deposit shape", () => {
  const deposit = buildPendingDepositTransaction({
    txId: "dep_123",
    userId: "student_1",
    amount: "1500",
    txRef: "UNIRIDE_DEP_student_1_123",
    paymentLink: "https://checkout.flutterwave.com/pay/test",
    source: "wallet_screen",
    timestamp: "server-time",
  });

  assert.deepEqual(deposit, {
    txId: "dep_123",
    userId: "student_1",
    activityOwnerId: "student_1",
    activitySchemaVersion: 1,
    type: "deposit",
    direction: "credit",
    amount: 1500,
    grossAmount: 1500,
    commissionRateBps: 0,
    commissionAmount: 0,
    creditedAmount: 1500,
    commissionCurrency: WALLET_CURRENCY,
    currency: WALLET_CURRENCY,
    status: "pending",
    credited: false,
    adminResolutionBucket: "user_did_not_complete_payment",
    provider: WALLET_PROVIDER_FLUTTERWAVE,
    txRef: "UNIRIDE_DEP_student_1_123",
    flutterwaveTransactionId: null,
    paymentLink: "https://checkout.flutterwave.com/pay/test",
    source: "wallet_screen",
    createdAt: "server-time",
    updatedAt: "server-time",
    verifiedAt: null,
    creditedAt: null,
    failedAt: null,
    failureReason: null,
  });
});

test("buildPendingDepositTransaction rejects invalid money amounts", () => {
  assert.throws(
    () =>
      buildPendingDepositTransaction({
        txId: "dep_123",
        userId: "student_1",
        amount: 0,
        txRef: "UNIRIDE_DEP_student_1_123",
      }),
    /amount must be a positive integer/
  );
});

test("accounting account builders create deterministic NGN account IDs", () => {
  assert.equal(
    buildFlutterwaveClearingAccountId(),
    "asset:provider:flutterwave:clearing:NGN"
  );
  assert.equal(buildOperatingBankAccountId(), "asset:bank:operating:NGN");
  assert.equal(
    buildUserAvailableLiabilityAccountId("student_1"),
    "liability:user:student_1:available:NGN"
  );
  assert.equal(
    buildUserPendingWithdrawalLiabilityAccountId("driver_1"),
    "liability:user:driver_1:pending_withdrawal:NGN"
  );
  assert.equal(
    buildPlatformFeeRevenueAccountId("deposit_fee"),
    "revenue:platform:deposit_fee:NGN"
  );
  assert.equal(
    buildOpeningBalanceOffsetAccountId(),
    "equity:platform:opening_balance_offset:NGN"
  );
});

test("postAccountingJournal posts a balanced journal and immutable entries", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  const clearingAccountId = buildFlutterwaveClearingAccountId();
  const userLiabilityAccountId = buildUserAvailableLiabilityAccountId("student_1");

  const result = await store.postAccountingJournal({
    journal: {
      journalId: "journal_deposit_1",
      sourceType: "wallet_deposit",
      sourceId: "dep_1",
      idempotencyKey: "dep_1",
      currency: WALLET_CURRENCY,
      description: "Verified deposit",
      occurredAt: "provider-time",
      metadata: { provider: WALLET_PROVIDER_FLUTTERWAVE },
    },
    entries: [
      {
        accountId: clearingAccountId,
        accountType: "asset",
        ownerType: "provider",
        provider: WALLET_PROVIDER_FLUTTERWAVE,
        debitMinor: 100_000,
        creditMinor: 0,
        currency: WALLET_CURRENCY,
      },
      {
        accountId: userLiabilityAccountId,
        accountType: "liability",
        ownerType: "user",
        userId: "student_1",
        debitMinor: 0,
        creditMinor: 100_000,
        currency: WALLET_CURRENCY,
      },
    ],
  });

  const journal = firestore.documents.get(`${ACCOUNTING_JOURNALS_COLLECTION}/journal_deposit_1`);
  const firstEntry = firestore.documents.get(
    `${ACCOUNTING_ENTRIES_COLLECTION}/journal_deposit_1_entry_001`
  );
  const secondEntry = firestore.documents.get(
    `${ACCOUNTING_ENTRIES_COLLECTION}/journal_deposit_1_entry_002`
  );
  const clearingAccount = firestore.documents.get(
    `${ACCOUNTING_ACCOUNTS_COLLECTION}/${clearingAccountId}`
  );
  const userLiabilityAccount = firestore.documents.get(
    `${ACCOUNTING_ACCOUNTS_COLLECTION}/${userLiabilityAccountId}`
  );

  assert.equal(result.journal.journalId, "journal_deposit_1");
  assert.equal(result.entries.length, 2);
  assert.equal(journal.totalDebitsMinor, 100_000);
  assert.equal(journal.totalCreditsMinor, 100_000);
  assert.equal(journal.currency, WALLET_CURRENCY);
  assert.equal(firstEntry.entryId, "journal_deposit_1_entry_001");
  assert.equal(firstEntry.accountId, clearingAccountId);
  assert.equal(firstEntry.debitMinor, 100_000);
  assert.equal(secondEntry.entryId, "journal_deposit_1_entry_002");
  assert.equal(secondEntry.accountId, userLiabilityAccountId);
  assert.equal(secondEntry.creditMinor, 100_000);
  assert.equal(clearingAccount.accountType, "asset");
  assert.equal(userLiabilityAccount.ownerType, "user");
});

test("postAccountingJournal rejects unbalanced journals", async () => {
  const store = createWalletStore({ firestore: createFakeFirestore() });

  await assert.rejects(
    () =>
      store.postAccountingJournal({
        journal: {
          journalId: "journal_unbalanced_1",
          sourceType: "test",
          sourceId: "source_1",
          currency: WALLET_CURRENCY,
        },
        entries: [
          {
            accountId: buildFlutterwaveClearingAccountId(),
            accountType: "asset",
            ownerType: "provider",
            provider: WALLET_PROVIDER_FLUTTERWAVE,
            debitMinor: 100_000,
            creditMinor: 0,
            currency: WALLET_CURRENCY,
          },
          {
            accountId: buildUserAvailableLiabilityAccountId("student_1"),
            accountType: "liability",
            ownerType: "user",
            userId: "student_1",
            debitMinor: 0,
            creditMinor: 90_000,
            currency: WALLET_CURRENCY,
          },
        ],
      }),
    /debits and credits must balance/
  );
});

test("postAccountingJournal blocks duplicate deterministic journal IDs", async () => {
  const store = createWalletStore({ firestore: createFakeFirestore() });
  const journal = {
    journalId: "journal_duplicate_1",
    sourceType: "test",
    sourceId: "source_1",
    idempotencyKey: "source_1",
    currency: WALLET_CURRENCY,
  };
  const entries = [
    {
      accountId: buildFlutterwaveClearingAccountId(),
      accountType: "asset",
      ownerType: "provider",
      provider: WALLET_PROVIDER_FLUTTERWAVE,
      debitMinor: 1_000,
      creditMinor: 0,
      currency: WALLET_CURRENCY,
    },
    {
      accountId: buildUserAvailableLiabilityAccountId("student_1"),
      accountType: "liability",
      ownerType: "user",
      userId: "student_1",
      debitMinor: 0,
      creditMinor: 1_000,
      currency: WALLET_CURRENCY,
    },
  ];

  await store.postAccountingJournal({ journal, entries });

  await assert.rejects(
    () => store.postAccountingJournal({ journal, entries }),
    (error) =>
      error.message === "Accounting journal already exists." &&
      error.code === "accounting/journal-exists"
  );
});

test("postAccountingJournal rejects invalid minor amounts and currency", async () => {
  const store = createWalletStore({ firestore: createFakeFirestore() });
  const validJournal = {
    journalId: "journal_invalid_1",
    sourceType: "test",
    sourceId: "source_1",
    currency: WALLET_CURRENCY,
  };

  await assert.rejects(
    () =>
      store.postAccountingJournal({
        journal: validJournal,
        entries: [
          {
            accountId: buildFlutterwaveClearingAccountId(),
            accountType: "asset",
            ownerType: "provider",
            debitMinor: 10.5,
            creditMinor: 0,
            currency: WALLET_CURRENCY,
          },
          {
            accountId: buildUserAvailableLiabilityAccountId("student_1"),
            accountType: "liability",
            ownerType: "user",
            debitMinor: 0,
            creditMinor: 10.5,
            currency: WALLET_CURRENCY,
          },
        ],
      }),
    /debitMinor must be a non-negative integer/
  );

  await assert.rejects(
    () =>
      store.postAccountingJournal({
        journal: { ...validJournal, journalId: "journal_invalid_2", currency: "USD" },
        entries: [
          {
            accountId: buildFlutterwaveClearingAccountId(),
            accountType: "asset",
            ownerType: "provider",
            debitMinor: 1,
            creditMinor: 0,
            currency: WALLET_CURRENCY,
          },
          {
            accountId: buildUserAvailableLiabilityAccountId("student_1"),
            accountType: "liability",
            ownerType: "user",
            debitMinor: 0,
            creditMinor: 1,
            currency: WALLET_CURRENCY,
          },
        ],
      }),
    /currency must be NGN/
  );
});

test("createPendingDeposit creates the wallet and pending deposit atomically", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  const deposit = await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });

  const wallet = firestore.documents.get("wallets/student_1");
  const storedDeposit = firestore.documents.get("wallet_transactions/dep_123");

  assert.equal(wallet.userId, "student_1");
  assert.equal(wallet.role, "student");
  assert.equal(wallet.availableBalance, 0);
  assert.equal(deposit.status, "pending");
  assert.equal(deposit.credited, false);
  assert.deepEqual(storedDeposit, deposit);
});

test("setDepositPaymentLink stores the checkout link on the matching pending deposit", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });

  await store.setDepositPaymentLink({
    txId: "dep_123",
    userId: "student_1",
    txRef: "UNIRIDE_DEP_student_1_123",
    paymentLink: "https://checkout.flutterwave.com/v3/hosted/pay/test",
  });

  const storedDeposit = firestore.documents.get("wallet_transactions/dep_123");

  assert.equal(
    storedDeposit.paymentLink,
    "https://checkout.flutterwave.com/v3/hosted/pay/test"
  );
  assert.equal(storedDeposit.txRef, "UNIRIDE_DEP_student_1_123");
  assert.equal(storedDeposit.status, "pending");
});

test("listPendingDepositsForReconciliation returns only stale pending Flutterwave deposits", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  const staleCreatedAt = new Date(1_000);
  const freshCreatedAt = new Date(20_000);
  const cutoff = new Date(10_000);

  firestore.documents.set(
    "wallet_transactions/stale",
    buildPendingDepositTransaction({
      txId: "stale",
      userId: "student_1",
      amount: 1000,
      txRef: "UNIRIDE_DEP_student_1_stale",
      source: "wallet_screen",
      timestamp: staleCreatedAt,
    })
  );
  firestore.documents.set(
    "wallet_transactions/fresh",
    buildPendingDepositTransaction({
      txId: "fresh",
      userId: "student_1",
      amount: 1000,
      txRef: "UNIRIDE_DEP_student_1_fresh",
      source: "wallet_screen",
      timestamp: freshCreatedAt,
    })
  );
  firestore.documents.set("wallet_transactions/successful", {
    ...buildPendingDepositTransaction({
      txId: "successful",
      userId: "student_1",
      amount: 1000,
      txRef: "UNIRIDE_DEP_student_1_successful",
      source: "wallet_screen",
      timestamp: staleCreatedAt,
    }),
    status: "successful",
  });
  firestore.documents.set("wallet_transactions/credited", {
    ...buildPendingDepositTransaction({
      txId: "credited",
      userId: "student_1",
      amount: 1000,
      txRef: "UNIRIDE_DEP_student_1_credited",
      source: "wallet_screen",
      timestamp: staleCreatedAt,
    }),
    credited: true,
  });
  firestore.documents.set("wallet_transactions/native_funding", {
    ...buildPendingDepositTransaction({
      txId: "native_funding",
      userId: "student_1",
      amount: 1000,
      txRef: "DGF-native-funding",
      source: "native_bank_transfer",
      timestamp: staleCreatedAt,
    }),
    fundingIntentId: "fund_123",
  });

  const deposits = await store.listPendingDepositsForReconciliation({
    olderThan: cutoff,
    limit: 25,
  });

  assert.deepEqual(
    deposits.map((deposit) => deposit.txId),
    ["stale"]
  );
});

test("markDepositAbandoned keeps the record and moves it to abandoned", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });

  const result = await store.markDepositAbandoned({
    txId: "dep_123",
    failureReason: "Deposit remained pending past the reconciliation window.",
  });

  const deposit = firestore.documents.get("wallet_transactions/dep_123");

  assert.deepEqual(result, {
    abandoned: true,
    txId: "dep_123",
    status: "abandoned",
    credited: false,
  });
  assert.equal(deposit.status, "abandoned");
  assert.equal(deposit.credited, false);
  assert.equal(
    deposit.failureReason,
    "Deposit remained pending past the reconciliation window."
  );
  assert.equal(firestore.documents.has("wallet_transactions/dep_123"), true);
});

test("markDepositAbandoned does not overwrite a credited successful deposit", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });
  await store.creditVerifiedDeposit({
    txId: "dep_123",
    flutterwaveTransactionId: 123456789,
  });

  const result = await store.markDepositAbandoned({
    txId: "dep_123",
    failureReason: "Deposit remained pending past the reconciliation window.",
  });
  const deposit = firestore.documents.get("wallet_transactions/dep_123");
  const wallet = firestore.documents.get("wallets/student_1");
  const ledgerRows = Array.from(firestore.documents.keys()).filter((key) =>
    key.startsWith("wallet_ledger/")
  );

  assert.deepEqual(result, {
    abandoned: false,
    txId: "dep_123",
    status: "successful",
    credited: true,
    reason: "already_finalized",
  });
  assert.equal(deposit.status, "successful");
  assert.equal(deposit.credited, true);
  assert.equal(wallet.availableBalance, 1000);
  assert.deepEqual(ledgerRows, ["wallet_ledger/ledger_dep_123"]);
});

test("markDepositAbandoned does not overwrite a pending credited deposit", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });
  firestore.documents.set("wallet_transactions/dep_123", {
    ...firestore.documents.get("wallet_transactions/dep_123"),
    credited: true,
  });

  const result = await store.markDepositAbandoned({
    txId: "dep_123",
    failureReason: "Deposit remained pending past the reconciliation window.",
  });
  const deposit = firestore.documents.get("wallet_transactions/dep_123");

  assert.deepEqual(result, {
    abandoned: false,
    txId: "dep_123",
    status: "pending",
    credited: true,
    reason: "already_finalized",
  });
  assert.equal(deposit.status, "pending");
  assert.equal(deposit.credited, true);
  assert.equal(deposit.abandonedAt, undefined);
});

test("markDepositAbandoned leaves non-pending deposits unchanged", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  for (const status of ["failed", "review_required", "abandoned"]) {
    firestore.documents.set(`wallet_transactions/${status}`, {
      ...buildPendingDepositTransaction({
        txId: status,
        userId: "student_1",
        amount: 1000,
        txRef: `UNIRIDE_DEP_student_1_${status}`,
        timestamp: "server-time",
      }),
      status,
      failureReason: "existing reason",
    });

    const result = await store.markDepositAbandoned({
      txId: status,
      failureReason: "new reason",
    });
    const deposit = firestore.documents.get(`wallet_transactions/${status}`);

    assert.deepEqual(result, {
      abandoned: false,
      txId: status,
      status,
      credited: false,
      reason: "not_pending",
    });
    assert.equal(deposit.status, status);
    assert.equal(deposit.failureReason, "existing reason");
    assert.equal(deposit.abandonedAt, undefined);
  }
});

test("markDepositAbandoned rejects missing or invalid deposit records", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await assert.rejects(
    () =>
      store.markDepositAbandoned({
        txId: "missing",
        failureReason: "Deposit remained pending past the reconciliation window.",
      }),
    /Deposit transaction not found/
  );

  firestore.documents.set("wallet_transactions/not_a_deposit", {
    txId: "not_a_deposit",
    type: "ride_payment",
    provider: "internal",
    status: "pending",
    credited: false,
  });

  await assert.rejects(
    () =>
      store.markDepositAbandoned({
        txId: "not_a_deposit",
        failureReason: "Deposit remained pending past the reconciliation window.",
      }),
    /Invalid deposit transaction/
  );
});

test("creditVerifiedDeposit updates wallet, marks deposit credited, and creates ledger atomically", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });

  const result = await store.creditVerifiedDeposit({
    txId: "dep_123",
    flutterwaveTransactionId: 123456789,
  });

  const wallet = firestore.documents.get("wallets/student_1");
  const deposit = firestore.documents.get("wallet_transactions/dep_123");
  const ledger = firestore.documents.get("wallet_ledger/ledger_dep_123");

  assert.equal(result.alreadyCredited, false);
  assert.equal(result.balanceBefore, 0);
  assert.equal(result.balanceAfter, 1000);
  assert.equal(result.grossAmount, 1000);
  assert.equal(result.commissionAmount, 0);
  assert.equal(result.creditedAmount, 1000);
  assert.equal(wallet.availableBalance, 1000);
  assert.equal(wallet.totalDeposited, 1000);
  assert.equal(wallet.totalDepositFees, 0);
  assert.equal(deposit.status, "successful");
  assert.equal(deposit.credited, true);
  assert.equal(deposit.grossAmount, 1000);
  assert.equal(deposit.commissionRateBps, 0);
  assert.equal(deposit.commissionAmount, 0);
  assert.equal(deposit.creditedAmount, 1000);
  assert.equal(deposit.flutterwaveTransactionId, 123456789);
  assert.equal(ledger.userId, "student_1");
  assert.equal(ledger.walletTransactionId, "dep_123");
  assert.equal(ledger.amount, 1000);
  assert.equal(ledger.grossAmount, 1000);
  assert.equal(ledger.commissionAmount, 0);
  assert.equal(ledger.creditedAmount, 1000);
  assert.equal(ledger.balanceBefore, 0);
  assert.equal(ledger.balanceAfter, 1000);
});

test("creditVerifiedDeposit is idempotent for duplicate confirmation calls", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });

  await store.creditVerifiedDeposit({
    txId: "dep_123",
    flutterwaveTransactionId: 123456789,
  });
  const second = await store.creditVerifiedDeposit({
    txId: "dep_123",
    flutterwaveTransactionId: 123456789,
  });

  const wallet = firestore.documents.get("wallets/student_1");
  const ledgerRows = Array.from(firestore.documents.keys()).filter((key) =>
    key.startsWith("wallet_ledger/")
  );

  assert.equal(second.alreadyCredited, true);
  assert.equal(wallet.availableBalance, 1000);
  assert.equal(wallet.totalDeposited, 1000);
  assert.equal(wallet.totalDepositFees, 0);
  assert.deepEqual(ledgerRows, ["wallet_ledger/ledger_dep_123"]);
});

test("direct funding credits verified principal and retains the requested amount", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  await store.createPendingDeposit({
    txId: "dep_direct",
    userId: "student_1",
    role: "student",
    amount: 1500,
    txRef: "DGF-direct-123",
    source: "native_bank_transfer",
  });
  firestore.documents.set("wallet_transactions/dep_direct", {
    ...firestore.documents.get("wallet_transactions/dep_direct"),
    fundingIntentId: "fund_123",
    requestedAmount: 1500,
  });
  firestore.documents.set("funding_intents/fund_123", {
    intentId: "fund_123",
    userId: "student_1",
    depositId: "dep_direct",
    status: "AWAITING_PAYMENT",
    requestedAmount: 1500,
  });

  await store.creditVerifiedDeposit({
    txId: "dep_direct",
    flutterwaveTransactionId: 987654321,
    creditedPrincipalAmount: 1400,
    fundingIntentId: "fund_123",
  });

  const wallet = firestore.documents.get("wallets/student_1");
  const deposit = firestore.documents.get("wallet_transactions/dep_direct");
  assert.equal(wallet.availableBalance, 1400);
  assert.equal(deposit.requestedAmount, 1500);
  assert.equal(deposit.amount, 1400);
  assert.equal(deposit.creditedAmount, 1400);
  assert.equal(deposit.fundingStatus, "CREDITED");
  const fundingIntent = firestore.documents.get("funding_intents/fund_123");
  assert.equal(fundingIntent.status, "CREDITED");
  assert.equal(fundingIntent.creditedAmount, 1400);
  assert.equal(fundingIntent.providerTransactionId, 987654321);
  assert.equal(
    firestore.documents.get(
      "deposit_provider_transaction_claims/flutterwave_987654321"
    ).walletTransactionId,
    "dep_direct"
  );
});

test("an idempotent native credit repairs a stale funding intent without adding money twice", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  await store.createPendingDeposit({
    txId: "dep_repair",
    userId: "student_1",
    role: "student",
    amount: 1500,
    txRef: "DGF-repair-123",
    source: "native_bank_transfer",
  });
  firestore.documents.set("wallet_transactions/dep_repair", {
    ...firestore.documents.get("wallet_transactions/dep_repair"),
    fundingIntentId: "fund_repair",
    requestedAmount: 1500,
  });
  firestore.documents.set("funding_intents/fund_repair", {
    intentId: "fund_repair",
    userId: "student_1",
    depositId: "dep_repair",
    status: "AWAITING_PAYMENT",
    requestedAmount: 1500,
  });

  await store.creditVerifiedDeposit({
    txId: "dep_repair",
    flutterwaveTransactionId: 778899,
    creditedPrincipalAmount: 1500,
    fundingIntentId: "fund_repair",
  });
  firestore.documents.set("funding_intents/fund_repair", {
    ...firestore.documents.get("funding_intents/fund_repair"),
    status: "AWAITING_PAYMENT",
    creditedAmount: null,
  });

  const replay = await store.creditVerifiedDeposit({
    txId: "dep_repair",
    flutterwaveTransactionId: 778899,
    creditedPrincipalAmount: 1400,
    fundingIntentId: "fund_repair",
  });

  assert.equal(replay.alreadyCredited, true);
  assert.equal(
    firestore.documents.get("wallets/student_1").availableBalance,
    1500
  );
  assert.equal(
    firestore.documents.get("funding_intents/fund_repair").status,
    "CREDITED"
  );
  assert.equal(
    firestore.documents.get("funding_intents/fund_repair").creditedAmount,
    1500
  );
  assert.equal(
    Array.from(firestore.documents.keys()).filter((key) =>
      key.startsWith("wallet_ledger/")
    ).length,
    1
  );
});

test("one provider transaction cannot credit two deposits", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  for (const txId of ["dep_first", "dep_second"]) {
    await store.createPendingDeposit({
      txId,
      userId: "student_1",
      role: "student",
      amount: 1000,
      txRef: `DGF-${txId}`,
      source: "native_bank_transfer",
    });
  }
  await store.creditVerifiedDeposit({
    txId: "dep_first",
    flutterwaveTransactionId: 123456789,
  });

  await assert.rejects(
    () =>
      store.creditVerifiedDeposit({
        txId: "dep_second",
        flutterwaveTransactionId: 123456789,
      }),
    (error) => error?.code === "wallet/provider-transaction-conflict"
  );
  assert.equal(
    firestore.documents.get("wallets/student_1").availableBalance,
    1000
  );
});

test("creditVerifiedDeposit credits legacy pending deposits without retroactive commission", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  const legacyDeposit = buildPendingDepositTransaction({
    txId: "dep_legacy",
    userId: "student_1",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_legacy",
    timestamp: "server-time",
  });
  delete legacyDeposit.grossAmount;
  delete legacyDeposit.commissionRateBps;
  delete legacyDeposit.commissionAmount;
  delete legacyDeposit.creditedAmount;
  delete legacyDeposit.commissionCurrency;

  firestore.documents.set("wallet_transactions/dep_legacy", legacyDeposit);
  await store.ensureWallet({ userId: "student_1", role: "student" });

  const result = await store.creditVerifiedDeposit({
    txId: "dep_legacy",
    flutterwaveTransactionId: 123456789,
  });

  const wallet = firestore.documents.get("wallets/student_1");
  const deposit = firestore.documents.get("wallet_transactions/dep_legacy");
  const ledger = firestore.documents.get("wallet_ledger/ledger_dep_legacy");

  assert.equal(result.walletBalance, 1000);
  assert.equal(wallet.availableBalance, 1000);
  assert.equal(wallet.totalDeposited, 1000);
  assert.equal(wallet.totalDepositFees, 0);
  assert.equal(deposit.commissionRateBps, 0);
  assert.equal(deposit.commissionAmount, 0);
  assert.equal(deposit.creditedAmount, 1000);
  assert.equal(ledger.amount, 1000);
});

test("ensureDriverPaymentProfile reads all transaction state before writing", async () => {
  const firestore = createFakeFirestore({ enforceReadBeforeWrite: true });
  const store = createWalletStore({ firestore });

  const profile = await store.ensureDriverPaymentProfile({
    driverId: "driver_1",
    displayName: "Ada Driver",
    vehicleLabel: "Toyota Corolla",
    plateNumber: "ABC-1234",
    photoUrl: null,
  });

  assert.equal(profile.driverId, "driver_1");
  assert.match(profile.paymentCode, /^[a-z0-9]{5}$/);
  assert.equal(
    firestore.documents.get(`driver_payment_code_index/${profile.paymentCode}`).driverId,
    "driver_1"
  );
});

test("ensureDriverPaymentProfile stores only safe QR profile metadata", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  const profile = await store.ensureDriverPaymentProfile({
    driverId: "driver_1",
    displayName: "Ada Driver",
    vehicleLabel: "Toyota Corolla",
    plateNumber: "ABC-1234",
    photoUrl: null,
  });

  const document = firestore.documents.get("driver_payment_profiles/driver_1");

  assert.equal(profile.driverId, "driver_1");
  assert.match(profile.paymentCode, /^[a-z0-9]{5}$/);
  assert.equal(profile.qrPayload, `uniride://pay/code/${profile.paymentCode}`);
  assert.equal(profile.displayName, "Ada Driver");
  assert.equal(profile.vehicleLabel, "Toyota Corolla");
  assert.equal(profile.plateNumberLast4, "1234");
  assert.equal(profile.isActive, true);
  assert.equal(profile.canReceivePayment, true);
  assert.equal(document.driverId, "driver_1");
  assert.equal(document.paymentCode, profile.paymentCode);
  assert.equal(document.qrPayload, profile.qrPayload);
  assert.equal(document.plateNumberLast4, "1234");
  const codeIndex = firestore.documents.get(
    `driver_payment_code_index/${profile.paymentCode}`
  );
  assert.equal(codeIndex.driverId, "driver_1");
  assert.equal(codeIndex.paymentCode, profile.paymentCode);
  assert.equal(Object.hasOwn(document, "phone"), false);
  assert.equal(Object.hasOwn(document, "plateNumber"), false);
  assert.equal(Object.hasOwn(document, "availableBalance"), false);
});

test("admin deposit reads return only Flutterwave deposits in newest-first order", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("wallet_transactions/dep_old", {
    txId: "dep_old",
    userId: "student_1",
    type: "deposit",
    provider: "flutterwave",
    status: "pending",
    credited: false,
    adminResolutionBucket: "user_did_not_complete_payment",
    amount: 1000,
    currency: "NGN",
    txRef: "ref_old",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  firestore.documents.set("wallet_transactions/dep_new", {
    txId: "dep_new",
    userId: "student_2",
    type: "deposit",
    provider: "flutterwave",
    status: "pending",
    credited: false,
    amount: 2000,
    currency: "NGN",
    txRef: "ref_new",
    createdAt: new Date("2026-01-02T00:00:00.000Z"),
  });
  firestore.documents.set("wallet_transactions/payment_1", {
    txId: "payment_1",
    type: "wallet_payment",
    provider: "internal",
    createdAt: new Date("2026-01-03T00:00:00.000Z"),
  });

  const deposits = await store.listAdminDeposits({ limit: 10 });

  assert.deepEqual(
    deposits.map((deposit) => deposit.txId),
    ["dep_new", "dep_old"]
  );
  assert.equal((await store.getDepositForAdmin("dep_new")).txRef, "ref_new");
  assert.equal(await store.getDepositForAdmin("payment_1"), null);
});

test("admin deposit pages use stable cursors and global bucket counts", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  const rows = [
    ["dep_1", "2026-01-01T00:00:00.000Z", "healthy"],
    ["dep_2", "2026-01-02T00:00:00.000Z", "healthy"],
    [
      "dep_3",
      "2026-01-03T00:00:00.000Z",
      "provider_confirmed_not_credited",
    ],
    ["dep_4", "2026-01-04T00:00:00.000Z", "user_did_not_complete_payment"],
  ];
  for (const [txId, createdAt, adminResolutionBucket] of rows) {
    firestore.documents.set(`wallet_transactions/${txId}`, {
      ...buildPendingDepositTransaction({
        txId,
        userId: "student_1",
        amount: 1000,
        txRef: `ref_${txId}`,
        timestamp: new Date(createdAt),
      }),
      adminResolutionBucket,
    });
  }

  const first = await store.listAdminDepositsPage({ limit: 2 });
  const second = await store.listAdminDepositsPage({
    limit: 2,
    cursor: first.pageInfo.nextCursor,
  });
  const summary = await store.getAdminDepositSummary();

  assert.deepEqual(
    first.records.map((deposit) => deposit.txId),
    ["dep_4", "dep_3"]
  );
  assert.equal(first.pageInfo.hasMore, true);
  assert.deepEqual(
    second.records.map((deposit) => deposit.txId),
    ["dep_2", "dep_1"]
  );
  assert.equal(second.pageInfo.hasMore, false);
  assert.equal(summary.total, 4);
  assert.equal(summary.checks.healthy, 2);
  assert.equal(summary.checks.provider_confirmed_not_credited, 1);
  assert.equal(summary.classificationPending, 0);
});

test("admin payment attempt pages filter by bucket without losing global counts", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  const attempts = [
    ["attempt_1", "student_1", "healthy", "2026-01-01T00:00:00.000Z"],
    [
      "attempt_2",
      "student_1",
      "debit_credit_mismatch",
      "2026-01-02T00:00:00.000Z",
    ],
    ["attempt_3", "student_2", "healthy", "2026-01-03T00:00:00.000Z"],
  ];
  for (const [attemptId, studentId, adminResolutionBucket, createdAt] of attempts) {
    firestore.documents.set(`wallet_payment_attempts/${attemptId}`, {
      attemptId,
      studentId,
      driverId: "driver_1",
      clientRequestId: `request_${attemptId}`,
      amount: 1000,
      driverAmount: 980,
      commissionAmount: 20,
      currency: "NGN",
      status: "successful",
      adminResolutionBucket,
      createdAt: new Date(createdAt),
      updatedAt: new Date(createdAt),
    });
  }

  const page = await store.listAdminWalletPaymentAttemptsPage({
    limit: 10,
    bucket: "healthy",
  });
  const summary = await store.getAdminPaymentSummary();

  assert.deepEqual(
    page.records.map((attempt) => attempt.attemptId),
    ["attempt_3", "attempt_1"]
  );
  assert.equal(summary.total, 3);
  assert.equal(summary.checks.healthy, 2);
  assert.equal(summary.checks.debit_credit_mismatch, 1);
});

test("recordDepositProviderVerification stores the safe provider snapshot", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("wallet_transactions/dep_1", {
    txId: "dep_1",
    userId: "student_1",
    type: "deposit",
    provider: "flutterwave",
    status: "pending",
    credited: false,
    amount: 1000,
    currency: "NGN",
    txRef: "ref_1",
  });

  await store.recordDepositProviderVerification({
    txId: "dep_1",
    providerStatus: "SUCCESSFUL",
    flutterwaveTransactionId: 12345,
    providerAmount: 1000,
    providerCurrency: "NGN",
    providerTxRef: "ref_1",
  });

  const deposit = await store.getDepositForAdmin("dep_1");
  assert.equal(deposit.providerStatus, "successful");
  assert.equal(deposit.flutterwaveTransactionId, 12345);
  assert.equal(deposit.providerAmount, 1000);
  assert.equal(deposit.providerCurrency, "NGN");
  assert.equal(deposit.providerTxRef, "ref_1");
  assert.notEqual(deposit.lastProviderVerifiedAt, null);
});

test("ensureDriverPaymentProfile preserves disabled eligibility on existing profiles", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    paymentCode: "abc12",
    qrPayload: "uniride://pay/code/abc12",
    displayName: "Old Driver",
    vehicleLabel: "Old Car",
    plateNumberLast4: "9999",
    photoUrl: null,
    isActive: false,
    canReceivePayment: false,
    createdAt: "created-time",
    updatedAt: "old-time",
  });

  const profile = await store.ensureDriverPaymentProfile({
    driverId: "driver_1",
    displayName: "Ada Driver",
    vehicleLabel: "Toyota Corolla",
    plateNumber: "ABC-1234",
    photoUrl: null,
  });

  const document = firestore.documents.get("driver_payment_profiles/driver_1");

  assert.equal(profile.displayName, "Ada Driver");
  assert.equal(profile.vehicleLabel, "Toyota Corolla");
  assert.equal(profile.plateNumberLast4, "1234");
  assert.equal(profile.paymentCode, "abc12");
  assert.equal(profile.qrPayload, "uniride://pay/code/abc12");
  assert.equal(profile.isActive, false);
  assert.equal(profile.canReceivePayment, false);
  assert.equal(document.paymentCode, "abc12");
  assert.equal(document.qrPayload, "uniride://pay/code/abc12");
  assert.equal(document.isActive, false);
  assert.equal(document.canReceivePayment, false);
});

test("resolveDriverIdByPaymentCode performs one code-index read only", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  firestore.documents.set("driver_payment_code_index/a1b2c", {
    driverId: "driver_1",
    paymentCode: "a1b2c",
  });

  const driverId = await store.resolveDriverIdByPaymentCode("A1B2C");

  assert.equal(driverId, "driver_1");
  assert.deepEqual(firestore.operationCounts, {
    documentReads: 1,
    documentWrites: 0,
  });
});

test("wallet PIN security tracks failures, lockout, and reset state", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  const firstSecurity = await store.setWalletPin({
    userId: "student_1",
    walletPinHash: "hash_1",
    walletPinSalt: "salt_1",
    walletPinAlgorithm: "scrypt_v1",
  });
  assert.equal(firstSecurity.pinFailedAttempts, 0);
  assert.equal(firstSecurity.pinLockedUntil, null);

  const failedSecurity = await store.recordWalletPinFailure({
    userId: "student_1",
    maxAttempts: 5,
    lockDurationMs: 15 * 60 * 1000,
    nowMs: 1000,
  });
  assert.equal(failedSecurity.pinFailedAttempts, 1);
  assert.equal(failedSecurity.pinLockedUntil, null);

  firestore.documents.set("wallet_security/student_1", {
    ...firestore.documents.get("wallet_security/student_1"),
    pinFailedAttempts: 4,
  });
  const lockedSecurity = await store.recordWalletPinFailure({
    userId: "student_1",
    maxAttempts: 5,
    lockDurationMs: 15 * 60 * 1000,
    nowMs: 1000,
  });
  assert.equal(lockedSecurity.pinFailedAttempts, 5);
  assert.equal(lockedSecurity.pinLockedUntil.getTime(), 901000);

  const resetSecurity = await store.resetWalletPinFailures("student_1");
  assert.equal(resetSecurity.pinFailedAttempts, 0);
  assert.equal(resetSecurity.pinLockedUntil, null);

  const changedSecurity = await store.setWalletPin({
    userId: "student_1",
    walletPinHash: "hash_2",
    walletPinSalt: "salt_2",
    walletPinAlgorithm: "scrypt_v1",
  });
  assert.equal(changedSecurity.walletPinHash, "hash_2");
  assert.equal(changedSecurity.pinFailedAttempts, 0);
  assert.equal(changedSecurity.pinLockedUntil, null);
});

test("payDriverWithWallet moves QR payment money atomically and records audit rows", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  seedWallet(firestore, "student_1", {
    ...buildWalletDocument({ userId: "student_1", role: "student" }),
    availableBalance: 1500,
  });
  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 500,
  });
  firestore.documents.set("users/student_1", {
    name: "Ada Student",
    phone: "+2348012345678",
    role: "student",
  });
  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    qrPayload: "uniride://pay/driver/driver_1",
    displayName: "Ada Driver",
    isActive: true,
    canReceivePayment: true,
  });
  const cleanSecurity = {
    userId: "student_1",
    walletPinHash: "hash_1",
    walletPinSalt: "salt_1",
    walletPinAlgorithm: "scrypt_v1",
    pinFailedAttempts: 0,
    pinLockedUntil: null,
    pinLastFailedAt: null,
    updatedAt: "unchanged",
  };
  firestore.documents.set("wallet_security/student_1", cleanSecurity);

  const result = await store.payDriverWithWallet({
    txId: "wtx_qr_123",
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_student_123",
    studentDisplayName: "Ada Student",
  });
  assert.deepEqual(firestore.operationCounts, {
    documentReads: 5,
    documentWrites: 6,
  });

  const studentWallet = firestore.documents.get("wallets/student_1");
  const driverWallet = firestore.documents.get("wallets/driver_1");
  const payment = firestore.documents.get("wallet_transactions/wtx_qr_123");
  const studentLedger = firestore.documents.get("wallet_ledger/ledger_wtx_qr_123_student");
  const driverLedger = firestore.documents.get("wallet_ledger/ledger_wtx_qr_123_driver");
  const operation = firestore.documents.get(
    "wallet_payment_attempts/student_1_qrpay_student_123"
  );

  assert.equal(result.walletBalance, 1190);
  assert.equal(result.driverAmount, 300);
  assert.equal(result.transactionDiagnostics.attemptCount, 1);
  assert.equal(Number.isSafeInteger(result.transactionDiagnostics.durationMs), true);
  assert.equal(result.transactionDiagnostics.durationMs >= 0, true);
  assert.equal(studentWallet.availableBalance, 1190);
  assert.equal(studentWallet.totalSpent, 310);
  assert.equal(driverWallet.availableBalance, 800);
  assert.equal(driverWallet.totalReceived, 300);
  assert.equal(payment.type, "permanent_qr_payment");
  assert.equal(payment.source, "driver_permanent_qr");
  assert.equal(payment.fromUserId, "student_1");
  assert.equal(payment.fromUserName, "Ada Student");
  assert.equal(payment.toUserId, "driver_1");
  assert.equal(payment.activityOwnerId, "driver_1");
  assert.equal(payment.activitySchemaVersion, 1);
  assert.equal(payment.toUserName, "Ada Driver");
  assert.equal(payment.amount, 300);
  assert.equal(payment.driverAmount, 300);
  assert.equal(payment.commissionAmount, 0);
  assert.equal(payment.serviceChargeAmount, 10);
  assert.equal(payment.walletDebitAmount, 310);
  assert.equal(studentLedger.direction, "debit");
  assert.equal(studentLedger.type, "qr_payment_sent");
  assert.equal(studentLedger.counterpartyName, "Ada Driver");
  assert.equal(driverLedger.direction, "credit");
  assert.equal(driverLedger.type, "qr_payment_received");
  assert.equal(driverLedger.counterpartyName, "Ada Student");
  assert.equal(
    firestore.documents.has("payment_idempotency/student_1_qrpay_student_123"),
    false
  );
  assert.equal(operation.posting.journalId, "qr_wtx_qr_123");
  assert.equal(operation.posting.totalDebitsMinor, 31000);
  assert.deepEqual(operation.posting.entries.map(({ debitMinor, creditMinor }) =>
    [debitMinor, creditMinor]), [[31000, 0], [0, 30000], [0, 1000]]);
  assert.equal(operation.recordType, "wallet_payment");
  assert.equal(operation.schemaVersion, 2);
  assert.equal(operation.status, "successful");
  assert.equal(operation.transactionId, "wtx_qr_123");
  assert.equal(operation.amount, 300);
  assert.equal(operation.driverAmount, 300);
  assert.equal(operation.walletBalanceAfter, 1190);
  assert.equal(operation.studentDisplayName, "Ada Student");
  assert.equal(operation.driverDisplayName, "Ada Driver");
  assert.equal(operation.authorizationMethod, "wallet_pin");
  assert.deepEqual(
    firestore.documents.get("wallet_security/student_1"),
    cleanSecurity
  );
  assert.deepEqual(operation.journal, {
    studentDebitAmount: 310,
    driverCreditAmount: 300,
    platformFeeCreditAmount: 10,
    balanced: true,
  });
  assert.deepEqual(
    await store.getPaymentIdempotencyForAdmin({
      studentId: "student_1",
      clientRequestId: "qrpay_student_123",
    }),
    {
      idempotencyId: "student_1_qrpay_student_123",
      userId: "student_1",
      clientRequestId: "qrpay_student_123",
      transactionId: "wtx_qr_123",
      driverId: "driver_1",
      amount: 300,
      driverAmount: 300,
      commissionAmount: 0,
      walletBalanceAfter: 1190,
      createdAt: operation.createdAt,
    }
  );
});

test("payDriverWithWallet clears only the PIN failure state it authenticated", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "student_1", {
    ...buildWalletDocument({ userId: "student_1", role: "student" }),
    availableBalance: 1500,
  });
  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 500,
  });
  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    displayName: "Ada Driver",
    isActive: true,
    canReceivePayment: true,
  });
  const firstFailureAt = new Date("2026-09-21T10:00:00.000Z");
  firestore.documents.set("wallet_security/student_1", {
    userId: "student_1",
    pinFailedAttempts: 1,
    pinLockedUntil: null,
    pinLastFailedAt: firstFailureAt,
  });

  await store.payDriverWithWallet({
    txId: "wtx_qr_pin_reset_1",
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_pin_reset_1",
    studentDisplayName: "Ada Student",
    pinFailureStateToClear: {
      pinFailedAttempts: 1,
      pinLockedUntil: null,
      pinLastFailedAt: firstFailureAt,
    },
  });
  assert.deepEqual(firestore.operationCounts, {
    documentReads: 6,
    documentWrites: 7,
  });

  const clearedSecurity = firestore.documents.get("wallet_security/student_1");
  assert.equal(clearedSecurity.pinFailedAttempts, 0);
  assert.equal(clearedSecurity.pinLockedUntil, null);
  assert.equal(clearedSecurity.pinLastFailedAt, null);

  const newerFailureAt = new Date("2026-09-21T10:01:00.000Z");
  firestore.documents.set("wallet_security/student_1", {
    ...clearedSecurity,
    pinFailedAttempts: 2,
    pinLastFailedAt: newerFailureAt,
  });
  await store.payDriverWithWallet({
    txId: "wtx_qr_pin_reset_2",
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_pin_reset_2",
    studentDisplayName: "Ada Student",
    pinFailureStateToClear: {
      pinFailedAttempts: 1,
      pinLockedUntil: null,
      pinLastFailedAt: firstFailureAt,
    },
  });
  assert.deepEqual(firestore.operationCounts, {
    documentReads: 12,
    documentWrites: 13,
  });

  const preservedSecurity = firestore.documents.get("wallet_security/student_1");
  assert.equal(preservedSecurity.pinFailedAttempts, 2);
  assert.equal(preservedSecurity.pinLastFailedAt, newerFailureAt);
});

test("payDriverWithWallet resolves schema-v2 retries from one operation without writes", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("wallet_payment_attempts/student_1_qrpay_student_123", {
    recordType: "wallet_payment",
    schemaVersion: 2,
    attemptId: "student_1_qrpay_student_123",
    studentId: "student_1",
    driverId: "driver_1",
    driverDisplayName: "Ada Driver",
    clientRequestId: "qrpay_student_123",
    amount: 300,
    driverAmount: 280,
    commissionAmount: 20,
    serviceChargeAmount: 0,
    walletDebitAmount: 300,
    totalPlatformFeeAmount: 20,
    pricingPolicyVersion: "qr_payment_v4",
    status: "successful",
    transactionId: "wtx_qr_existing",
    walletBalanceAfter: 1200,
    requestCount: 1,
  });

  const result = await store.payDriverWithWallet({
    txId: "wtx_qr_must_not_be_written",
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_student_123",
    driverEligibilityAuthorized: true,
    commissionAmount: 20,
  });

  assert.equal(result.idempotent, true);
  assert.equal(result.txId, "wtx_qr_existing");
  assert.equal(result.walletBalance, 1200);
  assert.equal(result.paymentOperationSchemaVersion, 2);
  assert.equal(
    firestore.documents.has("wallet_transactions/wtx_qr_must_not_be_written"),
    false
  );
  assert.equal(
    firestore.documents.get(
      "wallet_payment_attempts/student_1_qrpay_student_123"
    ).requestCount,
    1
  );
  assert.equal(firestore.documents.size, 1);
});

test("terminal payment failures are recorded once without intermediate states", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.markWalletPaymentAttemptFailed({
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_failed_123",
    commissionAmount: 20,
    failureCode: "INSUFFICIENT_BALANCE",
    failureMessage: "Insufficient wallet balance.",
  });
  await store.markWalletPaymentAttemptFailed({
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_failed_123",
    commissionAmount: 20,
    failureCode: "PAY_DRIVER_FAILED",
    reviewRequired: true,
  });

  const operation = firestore.documents.get(
    "wallet_payment_attempts/student_1_qrpay_failed_123"
  );
  assert.equal(firestore.documents.size, 1);
  assert.equal(operation.recordType, "wallet_payment");
  assert.equal(operation.schemaVersion, 2);
  assert.equal(operation.status, "failed");
  assert.equal(operation.failureCode, "INSUFFICIENT_BALANCE");
  assert.equal(operation.authorizationMethod, "wallet_pin");
  assert.notEqual(operation.authorizedAt, null);
  assert.deepEqual(
    await store.getPayDriverPaymentStatus({
      studentId: "student_1",
      clientRequestId: "qrpay_failed_123",
      driverId: "driver_1",
      amount: 300,
    }),
    {
      status: "not_completed",
      clientRequestId: "qrpay_failed_123",
      reasonCode: "INSUFFICIENT_BALANCE",
    }
  );
});

test("payment recovery exposes only sanitized terminal reason codes", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.markWalletPaymentAttemptFailed({
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_internal_failure_123",
    failureCode: "INTERNAL_LEDGER_DIAGNOSTIC",
    failureMessage: "Sensitive internal diagnostic.",
    reviewRequired: true,
  });

  assert.deepEqual(
    await store.getPayDriverPaymentStatus({
      studentId: "student_1",
      clientRequestId: "qrpay_internal_failure_123",
      driverId: "driver_1",
      amount: 300,
    }),
    {
      status: "not_completed",
      clientRequestId: "qrpay_internal_failure_123",
      reasonCode: "PAYMENT_REVIEW_REQUIRED",
    }
  );
});

test("fixed QR payment pricing debits the service charge and remains immutable", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "student_1", {
    ...buildWalletDocument({ userId: "student_1", role: "student" }),
    availableBalance: 1500,
  });
  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 500,
  });
  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    displayName: "Ada Driver",
    isActive: true,
    canReceivePayment: true,
  });

  await store.startWalletPaymentAttempt({
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_fixed_pricing_123",
    commissionAmount: 0,
    serviceChargeAmount: 10,
    walletDebitAmount: 310,
    totalPlatformFeeAmount: 10,
    pricingPolicyVersion: "qr_payment_v4",
  });
  const result = await store.payDriverWithWallet({
    txId: "wtx_qr_fixed_pricing",
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_fixed_pricing_123",
    studentDisplayName: "Ada Student",
    driverDisplayName: "Ada Driver",
    driverEligibilityAuthorized: true,
    commissionAmount: 20,
    serviceChargeAmount: 0,
    walletDebitAmount: 300,
    totalPlatformFeeAmount: 20,
    pricingPolicyVersion: "qr_payment_v2",
  });

  assert.equal(result.walletDebitAmount, 310);
  assert.equal(result.driverAmount, 300);
  assert.equal(result.serviceChargeAmount, 10);
  assert.equal(result.totalPlatformFeeAmount, 10);
  assert.equal(firestore.documents.get("wallets/student_1").availableBalance, 1190);
  assert.equal(firestore.documents.get("wallets/student_1").totalSpent, 310);
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 800);
  assert.equal(
    firestore.documents.get("wallet_transactions/wtx_qr_fixed_pricing").walletDebitAmount,
    310
  );
  assert.equal(
    firestore.documents.get("wallet_ledger/ledger_wtx_qr_fixed_pricing_student").amount,
    310
  );
});

test("wallet payment attempts are deterministic and reject conflicting retries", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  const first = await store.startWalletPaymentAttempt({
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_student_123",
    commissionAmount: 20,
  });
  const retry = await store.startWalletPaymentAttempt({
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_student_123",
    commissionAmount: 20,
  });

  assert.equal(first.attemptId, "student_1_qrpay_student_123");
  assert.equal(retry.requestCount, 2);
  await assert.rejects(
    () =>
      store.startWalletPaymentAttempt({
        studentId: "student_1",
        driverId: "driver_2",
        amount: 300,
        clientRequestId: "qrpay_student_123",
        commissionAmount: 20,
      }),
    (error) => error.code === "wallet/idempotency-conflict"
  );
});

test("wallet payment attempt failures never downgrade a successful transfer", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set(
    "wallet_payment_attempts/student_1_qrpay_student_123",
    {
      attemptId: "student_1_qrpay_student_123",
      studentId: "student_1",
      driverId: "driver_1",
      clientRequestId: "qrpay_student_123",
      amount: 300,
      status: "successful",
      transactionId: "wtx_qr_123",
    }
  );

  await store.markWalletPaymentAttemptFailed({
    studentId: "student_1",
    clientRequestId: "qrpay_student_123",
    failureCode: "PAY_DRIVER_FAILED",
    reviewRequired: true,
  });

  const attempt = firestore.documents.get(
    "wallet_payment_attempts/student_1_qrpay_student_123"
  );
  assert.equal(attempt.status, "successful");
  assert.equal(attempt.transactionId, "wtx_qr_123");
});

test("payDriverWithWallet returns prior QR payment for idempotent retry", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  firestore.documents.set("payment_idempotency/student_1_qrpay_student_123", {
    userId: "student_1",
    clientRequestId: "qrpay_student_123",
    transactionId: "wtx_qr_existing",
    driverId: "driver_1",
    driverDisplayName: "Ada Driver",
    amount: 300,
    driverAmount: 280,
    commissionAmount: 20,
    walletBalanceAfter: 1200,
  });

  const result = await store.payDriverWithWallet({
    txId: "wtx_qr_new",
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_student_123",
    driverEligibilityAuthorized: true,
    commissionAmount: 20,
  });

  assert.equal(result.idempotent, true);
  assert.equal(result.txId, "wtx_qr_existing");
  assert.equal(firestore.documents.has("wallet_transactions/wtx_qr_new"), false);
  assert.equal(
    firestore.documents.has(
      "wallet_payment_attempts/student_1_qrpay_student_123"
    ),
    false
  );
});

test("getPayDriverPaymentStatus returns successful idempotent QR payment status", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  firestore.documents.set("wallet_payment_attempts/student_1_qrpay_student_123", {
    recordType: "wallet_payment",
    schemaVersion: 2,
    attemptId: "student_1_qrpay_student_123",
    status: "successful",
    studentId: "student_1",
    clientRequestId: "qrpay_student_123",
    transactionId: "wtx_qr_existing",
    driverId: "driver_1",
    driverDisplayName: "Ada Driver",
    amount: 300,
    driverAmount: 280,
    commissionAmount: 20,
    walletBalanceAfter: 1200,
  });

  const result = await store.getPayDriverPaymentStatus({
    studentId: "student_1",
    clientRequestId: "qrpay_student_123",
    driverId: "driver_1",
    amount: 300,
  });

  assert.deepEqual(result, {
    status: "successful",
    txId: "wtx_qr_existing",
    clientRequestId: "qrpay_student_123",
    amount: 300,
    driverId: "driver_1",
    driverDisplayName: "Ada Driver",
    driverAmount: 280,
    commissionAmount: 20,
    serviceChargeAmount: 0,
    walletDebitAmount: 300,
    totalPlatformFeeAmount: 20,
    pricingPolicyVersion: "qr_payment_v1",
    walletBalance: 1200,
    currency: "NGN",
  });
  assert.deepEqual(firestore.operationCounts, {
    documentReads: 1,
    documentWrites: 0,
  });
});

test("getPayDriverPaymentStatus rejects a payment owned by another student", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("wallet_payment_attempts/student_1_qrpay_student_123", {
    recordType: "wallet_payment",
    schemaVersion: 2,
    status: "successful",
    studentId: "student_2",
    clientRequestId: "qrpay_student_123",
    transactionId: "wtx_qr_existing",
    driverId: "driver_1",
    amount: 300,
    driverAmount: 280,
    commissionAmount: 20,
    walletBalanceAfter: 1200,
  });

  await assert.rejects(
    store.getPayDriverPaymentStatus({
      studentId: "student_1",
      clientRequestId: "qrpay_student_123",
      driverId: "driver_1",
      amount: 300,
    }),
    (error) => error.code === "wallet/idempotency-conflict"
  );
  assert.deepEqual(firestore.operationCounts, {
    documentReads: 1,
    documentWrites: 0,
  });
});

test("getPayDriverPaymentStatus keeps an unknown client request pending", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  const result = await store.getPayDriverPaymentStatus({
    studentId: "student_1",
    clientRequestId: "qrpay_student_123",
  });

  assert.deepEqual(result, {
    status: "pending",
    clientRequestId: "qrpay_student_123",
  });
});

test("closing an unpaid code-based request prevents a late transfer", async () => {
  const firestore = createFakeFirestore({ enforceReadBeforeWrite: true });
  const store = createWalletStore({ firestore });
  const input = { studentId: "student_1", clientRequestId: "qrpay_cancel_123", amount: 300 };
  const cancelled = await store.closePayDriverPayment(input);
  assert.equal(cancelled.status, "not_completed");
  assert.deepEqual(await store.closePayDriverPayment(input), cancelled);
  assert.deepEqual(await store.getPayDriverPaymentStatus(input), cancelled);
  await assert.rejects(
    store.payDriverWithWallet({ ...input, txId: "wtx_late", driverId: "driver_1" }),
    { code: "wallet/idempotency-conflict" }
  );
  assert.equal(firestore.documents.size, 1);
});

test("closing a legacy committed payment returns the original receipt", async () => {
  const firestore = createFakeFirestore({ enforceReadBeforeWrite: true });
  const store = createWalletStore({ firestore });
  const input = { studentId: "student_1", clientRequestId: "qrpay_legacy_123", amount: 300 };
  firestore.documents.set("payment_idempotency/student_1_qrpay_legacy_123", {
    userId: "student_1",
    driverId: "driver_1",
    amount: 300,
    transactionId: "wtx_existing",
    walletBalanceAfter: 1200,
  });
  const result = await store.closePayDriverPayment(input);
  assert.equal(result.status, "successful");
  assert.equal(result.txId, "wtx_existing");
  assert.equal(firestore.operationCounts.documentWrites, 0);
});

test("payDriverWithWallet rejects disabled drivers and insufficient balance", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await assert.rejects(
    () =>
      store.payDriverWithWallet({
        txId: "wtx_qr_self",
        studentId: "student_1",
        driverId: "student_1",
        amount: 50,
        clientRequestId: "qrpay_self",
      }),
    (error) => error.code === "wallet/self-payment"
  );
  assert.equal(firestore.documents.size, 0);

  seedWallet(firestore, "student_1", {
    ...buildWalletDocument({ userId: "student_1", role: "student" }),
    availableBalance: 100,
  });
  seedWallet(firestore, "driver_1", { role: "rider" });
  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    qrPayload: "uniride://pay/driver/driver_1",
    displayName: "Ada Driver",
    isActive: false,
    canReceivePayment: false,
  });

  const disabledDiagnostics = {};
  await assert.rejects(
    () =>
      store.payDriverWithWallet({
        txId: "wtx_qr_disabled",
        studentId: "student_1",
        driverId: "driver_1",
        amount: 50,
        clientRequestId: "qrpay_disabled",
        transactionDiagnosticsSink: disabledDiagnostics,
      }),
    (error) => {
      assert.match(error.message, /Driver cannot receive payment/);
      return true;
    }
  );
  assert.equal(disabledDiagnostics.attemptCount, 1);
  assert.equal(Number.isSafeInteger(disabledDiagnostics.durationMs), true);

  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    qrPayload: "uniride://pay/driver/driver_1",
    displayName: "Ada Driver",
    isActive: true,
    canReceivePayment: true,
  });

  await assert.rejects(
    () =>
      store.payDriverWithWallet({
        txId: "wtx_qr_insufficient",
        studentId: "student_1",
        driverId: "driver_1",
        amount: 300,
        clientRequestId: "qrpay_insufficient",
        studentDisplayName: "Ada Student",
        driverDisplayName: "Ada Driver",
        driverEligibilityAuthorized: true,
      }),
    /Insufficient wallet balance/
  );
});

test("lockWithdrawalRequest creates an immutable provider attempt record", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 2000,
  });
  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    displayName: "Ada Driver",
    isActive: true,
    canReceivePayment: true,
  });
  firestore.documents.set("driver_bank_accounts/ba_1", {
    bankAccountId: "ba_1",
    userId: "driver_1",
    bankName: "GTBank",
    bankCode: "058",
    accountNumberLast4: "6789",
    encryptedAccountNumber: "encrypted-account",
    accountName: "ADA DRIVER",
    isVerified: true,
    isDefault: true,
    isDeleted: false,
  });

  const result = await store.lockWithdrawalRequest({
    withdrawalId: "wd_1",
    driverId: "driver_1",
    bankAccountId: "ba_1",
    amount: 1000,
    clientRequestId: "withdraw_123",
    flutterwaveReference: "UNIRIDE_WD_drv_20260531_a",
    idempotencyKey: "driver_1_withdraw_123",
    dayKey: "2026-05-31",
    dailyLimitAmount: 50000,
    feeAmount: 10,
    feePolicyVersion: "withdrawal_fee_v1",
    providerTransport: "fly_gateway_v1",
    providerKeyVersion: "sha256_v1",
    providerCallbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    providerNarration: "UniRide Driver Withdrawal",
  });

  const wallet = firestore.documents.get("wallets/driver_1");
  const withdrawal = firestore.documents.get("withdrawals/wd_1");
  const attempt = firestore.documents.get("withdrawal_attempts/wd_1_attempt_1");
  const job = firestore.documents.get("withdrawal_jobs/wd_1_attempt_1");
  const activity = firestore.documents.get(
    "wallet_transactions/withdrawal_activity_wd_1"
  );

  assert.equal(result.attempt.attemptId, "wd_1_attempt_1");
  assert.equal(wallet.availableBalance, 1000);
  assert.equal(wallet.pendingWithdrawalBalance, 1000);
  assert.equal(wallet.activeWithdrawalId, "wd_1");
  assert.equal(withdrawal.activeAttemptId, "wd_1_attempt_1");
  assert.equal(withdrawal.feeAmount, 10);
  assert.equal(withdrawal.netAmount, 990);
  assert.equal(activity.activityOwnerId, "driver_1");
  assert.equal(activity.activitySchemaVersion, 1);
  assert.equal(activity.withdrawalId, "wd_1");
  assert.equal(activity.status, "processing");
  assert.equal(withdrawal.feePolicyVersion, "withdrawal_fee_v1");
  assert.equal(attempt.providerReference, "UNIRIDE_WD_drv_20260531_a");
  assert.equal(attempt.providerIdempotencyKey, "driver_1_withdraw_123");
  assert.equal(attempt.providerTransport, "fly_gateway_v1");
  assert.equal(attempt.providerKeyVersion, "sha256_v1");
  assert.equal(
    attempt.providerCallbackUrl,
    "https://api.uniride.app/webhooks/flutterwave"
  );
  assert.equal(attempt.providerNarration, "UniRide Driver Withdrawal");
  assert.match(attempt.dispatchPayloadFingerprint, /^sha256:[a-f0-9]{64}$/);
  assert.equal(attempt.dispatchRecoveryCount, 0);
  assert.equal(attempt.amount, 990);
  assert.equal(attempt.grossAmount, 1000);
  assert.equal(attempt.feeAmount, 10);
  assert.equal(attempt.netAmount, 990);
  assert.equal(attempt.status, "processing");
  assert.equal(job.withdrawalId, "wd_1");
  assert.equal(job.attemptId, "wd_1_attempt_1");
  assert.equal(job.phase, "dispatch");
  assert.equal(job.status, "ready");
  assert.equal(
    firestore.documents.get("accounting_journals/wd_1_lock").totalDebitsMinor,
    100000
  );

  const started = await store.markWithdrawalDispatchStarted({
    withdrawalId: "wd_1",
    driverId: "driver_1",
    attemptId: "wd_1_attempt_1",
  });
  assert.equal(started.dispatchStatus, "dispatch_started");
  assert.equal(
    firestore.documents.get("withdrawal_attempts/wd_1_attempt_1").dispatchStatus,
    "dispatch_started"
  );
  await assert.rejects(
    store.markWithdrawalDispatchStarted({
      withdrawalId: "wd_1",
      driverId: "driver_1",
      attemptId: "wd_1_attempt_1",
    }),
    (error) => error.code === "wallet/withdrawal-dispatch-already-claimed"
  );

  const replay = await store.lockWithdrawalRequest({
    withdrawalId: "wd_replay_unused",
    driverId: "driver_1",
    bankAccountId: "ba_1",
    amount: 1000,
    clientRequestId: "withdraw_123",
    flutterwaveReference: "UNIRIDE_WD_replay_unused",
    idempotencyKey: "driver_1_withdraw_123",
    dayKey: "2026-05-31",
    dailyLimitAmount: 50000,
    providerCallbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    providerNarration: "UniRide Driver Withdrawal",
  });
  assert.equal(replay.idempotent, true);
  assert.equal(replay.withdrawal.withdrawalId, "wd_1");

  await assert.rejects(
    store.lockWithdrawalRequest({
      withdrawalId: "wd_2",
      driverId: "driver_1",
      bankAccountId: "ba_1",
      amount: 500,
      clientRequestId: "withdraw_456",
      flutterwaveReference: "UNIRIDE_WD_drv_20260531_b",
      idempotencyKey: "driver_1_withdraw_456",
      dayKey: "2026-05-31",
      dailyLimitAmount: 50000,
      providerCallbackUrl: "https://api.uniride.app/webhooks/flutterwave",
      providerNarration: "UniRide Driver Withdrawal",
    }),
    (error) =>
      error.code === "wallet/active-withdrawal-exists" &&
      error.withdrawal?.withdrawalId === "wd_1"
  );
  assert.equal(firestore.documents.has("withdrawals/wd_2"), false);
});

test("withdrawal job leases renew and webhook wakes shorten the next retry", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("withdrawal_jobs/wd_1_attempt_1", {
    jobId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    attemptId: "wd_1_attempt_1",
    driverId: "driver_1",
    phase: "verify",
    status: "ready",
    nextAttemptAt: new Date(1_000_000),
    leaseOwner: null,
    leaseToken: null,
    leaseExpiresAt: null,
    attemptCount: 0,
  });

  const claimed = await store.claimWithdrawalJob({
    jobId: "wd_1_attempt_1",
    workerId: "worker_1",
    leaseToken: "lease_1",
    nowMs: 1_000_000,
    leaseMs: 60_000,
  });
  assert.equal(claimed.status, "leased");
  assert.equal(
    await store.renewWithdrawalJobLease({
      jobId: "wd_1_attempt_1",
      leaseToken: "lease_1",
      nowMs: 1_010_000,
      leaseMs: 60_000,
    }),
    true
  );

  await store.recordWithdrawalWebhookEvent({
    eventId: "flw_event_1",
    withdrawalId: "wd_1",
    attemptId: "wd_1_attempt_1",
    driverId: "driver_1",
    providerTransferId: "trf_1",
    providerReference: "UNIRIDEWD1",
    providerStatus: "SUCCESSFUL",
    receivedAtMs: 1_011_000,
  });
  assert.equal(
    await store.rescheduleWithdrawalJob({
      jobId: "wd_1_attempt_1",
      leaseToken: "lease_1",
      phase: "verify",
      nextAttemptAt: new Date(1_030_000),
    }),
    true
  );

  const job = firestore.documents.get("withdrawal_jobs/wd_1_attempt_1");
  assert.equal(job.status, "ready");
  assert.equal(job.nextAttemptAt.getTime(), 1_011_000);
  assert.equal(job.webhookWakeRequestedAt, null);
});

test("withdrawal webhook records only candidate identity and conflicting candidates enter review", async () => {
  const firestore = createFakeFirestore({ enforceReadBeforeWrite: true });
  const store = createWalletStore({ firestore });
  firestore.documents.set("withdrawals/wd_candidate", {
    withdrawalId: "wd_candidate",
    driverId: "driver_1",
    amount: 1000,
    feeAmount: 10,
    netAmount: 990,
    currency: "NGN",
    status: "processing",
    activeAttemptId: "wd_candidate_attempt_1",
    finalizedAttemptId: null,
  });
  firestore.documents.set("withdrawal_attempts/wd_candidate_attempt_1", {
    attemptId: "wd_candidate_attempt_1",
    withdrawalId: "wd_candidate",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "dispatch_unknown",
    providerTransferId: null,
    providerReference: "UNIRIDEWDcandidate123",
  });
  firestore.documents.set("withdrawal_jobs/wd_candidate_attempt_1", {
    jobId: "wd_candidate_attempt_1",
    withdrawalId: "wd_candidate",
    attemptId: "wd_candidate_attempt_1",
    driverId: "driver_1",
    phase: "dispatch",
    status: "ready",
    nextAttemptAt: new Date(2_000_000),
  });

  const recorded = await store.recordWithdrawalWebhookEvent({
    eventId: "flw_candidate_1",
    withdrawalId: "wd_candidate",
    attemptId: "wd_candidate_attempt_1",
    driverId: "driver_1",
    providerTransferId: "trf_candidate_1",
    providerReference: "UNIRIDEWDcandidate123",
    providerStatus: "PENDING",
    receivedAtMs: 1_000_000,
  });
  assert.equal(recorded.candidateRecorded, true);
  const attempt = firestore.documents.get("withdrawal_attempts/wd_candidate_attempt_1");
  assert.equal(attempt.candidateProviderTransferId, "trf_candidate_1");
  assert.equal(attempt.providerTransferId, null);
  assert.equal(
    firestore.documents.get("withdrawal_jobs/wd_candidate_attempt_1").nextAttemptAt.getTime(),
    1_000_000
  );

  const conflict = await store.recordWithdrawalWebhookEvent({
    eventId: "flw_candidate_2",
    withdrawalId: "wd_candidate",
    attemptId: "wd_candidate_attempt_1",
    driverId: "driver_1",
    providerTransferId: "trf_candidate_2",
    providerReference: "UNIRIDEWDcandidate123",
    providerStatus: "PENDING",
    receivedAtMs: 1_001_000,
  });
  assert.equal(conflict.contradiction, true);
  assert.equal(firestore.documents.get("withdrawals/wd_candidate").status, "review_required");
  assert.equal(
    firestore.documents.get("withdrawal_attempts/wd_candidate_attempt_1").reviewCode,
    "PROVIDER_IDENTITY_MISMATCH"
  );
  assert.equal(
    firestore.documents.get("withdrawal_jobs/wd_candidate_attempt_1").status,
    "complete"
  );
});

test("withdrawal recovery alert markers are emitted once per severity", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("withdrawal_attempts/wd_alert_attempt_1", {
    attemptId: "wd_alert_attempt_1",
    withdrawalId: "wd_alert",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "dispatch_recovery_waiting",
  });

  assert.equal((await store.recordWithdrawalRecoveryAlert({
    attemptId: "wd_alert_attempt_1", level: "warning", nowMs: 1_000_000,
  })).emitted, true);
  assert.equal((await store.recordWithdrawalRecoveryAlert({
    attemptId: "wd_alert_attempt_1", level: "warning", nowMs: 1_000_001,
  })).emitted, false);
  assert.equal((await store.recordWithdrawalRecoveryAlert({
    attemptId: "wd_alert_attempt_1", level: "critical", nowMs: 4_600_000,
  })).emitted, true);
});

test("withdrawal operational health reports active ambiguous recovery age and stalled count", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  const nowMs = 10_000_000;
  firestore.documents.set("withdrawal_runtime/dispatcher", {
    workerId: "worker_1",
    status: "running",
    gatewayReady: true,
    providerTransport: "fly_gateway_v1",
    heartbeatAt: new Date(nowMs - 1_000),
  });
  firestore.documents.set("withdrawal_attempts/wd_health_attempt_1", {
    attemptId: "wd_health_attempt_1",
    withdrawalId: "wd_health",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "dispatch_recovery_stalled",
    dispatchStartedAt: new Date(nowMs - 11 * 60 * 1000),
    dispatchRecoveryCount: 4,
  });
  // Terminal attempts must not inflate the active ambiguous count.
  firestore.documents.set("withdrawal_attempts/wd_old_attempt_1", {
    attemptId: "wd_old_attempt_1",
    withdrawalId: "wd_old",
    status: "failed",
    dispatchStatus: "dispatch_unknown",
    dispatchStartedAt: new Date(nowMs - 2 * 60 * 60 * 1000),
  });

  const health = await store.getWithdrawalOperationalHealth({ nowMs });
  assert.equal(health.level, "warning");
  assert.equal(health.ambiguousRecovery.count, 1);
  assert.equal(health.ambiguousRecovery.stalledCount, 1);
  assert.equal(health.ambiguousRecovery.oldestAgeMs, 11 * 60 * 1000);
  assert.deepEqual(health.ambiguousRecovery.attempts, [{
    withdrawalId: "wd_health",
    attemptId: "wd_health_attempt_1",
    dispatchStatus: "dispatch_recovery_stalled",
    recoveryCount: 4,
    ambiguityAgeMs: 11 * 60 * 1000,
  }]);
});

test("withdrawal dispatcher readiness rejects stale or implausibly future heartbeats", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  const nowMs = 2_000_000;
  firestore.documents.set("withdrawal_runtime/dispatcher", {
    workerId: "worker_1",
    status: "running",
    gatewayReady: true,
    providerTransport: "fly_gateway_v1",
    heartbeatAt: new Date(nowMs - 1_000),
  });

  assert.equal(
    (await store.getWithdrawalDispatcherReadiness({ nowMs })).ready,
    true
  );

  firestore.documents.get("withdrawal_runtime/dispatcher").heartbeatAt =
    new Date(nowMs + 31_000);
  assert.deepEqual(
    await store.getWithdrawalDispatcherReadiness({ nowMs }),
    {
      ready: false,
      reason: "dispatcher_clock_skew",
      heartbeatAt: new Date(nowMs + 31_000),
    }
  );

  await assert.rejects(
    store.getWithdrawalDispatcherReadiness({ nowMs: Number.NaN }),
    /nowMs must be a valid timestamp/
  );
});

test("lockWithdrawalRequest rejects orphaned pending funds behind a terminal pointer", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 2000,
    pendingWithdrawalBalance: 500,
    activeWithdrawalId: "wd_old",
  });
  firestore.documents.set("withdrawals/wd_old", {
    withdrawalId: "wd_old",
    driverId: "driver_1",
    amount: 500,
    status: "successful",
    finalizedAttemptId: "wd_old_attempt_1",
  });
  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    isActive: true,
    canReceivePayment: true,
  });
  firestore.documents.set("driver_bank_accounts/ba_1", {
    bankAccountId: "ba_1",
    userId: "driver_1",
    bankName: "GTBank",
    bankCode: "058",
    accountNumberLast4: "6789",
    encryptedAccountNumber: "encrypted-account",
    accountName: "ADA DRIVER",
    isVerified: true,
    isDeleted: false,
  });

  await assert.rejects(
    store.lockWithdrawalRequest({
      withdrawalId: "wd_new",
      driverId: "driver_1",
      bankAccountId: "ba_1",
      amount: 1000,
      clientRequestId: "withdraw_new_123",
      flutterwaveReference: "UNIRIDEWDNEW123",
      idempotencyKey: "UNIRIDEWDIDEMPOTENCYNEW123",
      dayKey: "2026-10-01",
      dailyLimitAmount: 50000,
      providerCallbackUrl: "https://api.uniride.app/webhooks/flutterwave",
      providerNarration: "UniRide Driver Withdrawal",
    }),
    (error) => error.code === "wallet/active-withdrawal-invalid"
  );
  assert.equal(firestore.documents.has("withdrawals/wd_new"), false);
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 2000);
});

test("lockWithdrawalRequest fails closed until the wallet concurrency migration is applied", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  const wallet = {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 2000,
  };
  delete wallet.withdrawalConcurrencyVersion;
  seedWallet(firestore, "driver_1", wallet);
  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    isActive: true,
    canReceivePayment: true,
  });
  firestore.documents.set("driver_bank_accounts/ba_1", {
    bankAccountId: "ba_1",
    userId: "driver_1",
    bankName: "GTBank",
    bankCode: "058",
    accountNumberLast4: "6789",
    encryptedAccountNumber: "encrypted-account",
    accountName: "ADA DRIVER",
    isVerified: true,
    isDeleted: false,
  });

  await assert.rejects(
    store.lockWithdrawalRequest({
      withdrawalId: "wd_unmigrated",
      driverId: "driver_1",
      bankAccountId: "ba_1",
      amount: 1000,
      clientRequestId: "withdraw_unmigrated",
      flutterwaveReference: "UNIRIDE_WD_unmigrated",
      idempotencyKey: "driver_1_withdraw_unmigrated",
      dayKey: "2026-08-02",
      dailyLimitAmount: 50000,
      providerCallbackUrl: "https://api.uniride.app/webhooks/flutterwave",
      providerNarration: "UniRide Driver Withdrawal",
    }),
    (error) => error.code === "wallet/withdrawal-concurrency-not-ready"
  );
  assert.equal(firestore.documents.has("withdrawals/wd_unmigrated"), false);
});

test("getWithdrawalStatusForDriver resolves only the authenticated driver's request", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("withdrawal_idempotency/driver_1_withdraw_123", {
    driverId: "driver_1",
    clientRequestId: "withdraw_123",
    withdrawalId: "wd_1",
  });
  firestore.documents.set("withdrawals/wd_1", {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    clientRequestId: "withdraw_123",
    amount: 1000,
    status: "processing",
  });

  const found = await store.getWithdrawalStatusForDriver({
    driverId: "driver_1",
    clientRequestId: "withdraw_123",
  });
  assert.equal(found.status, "processing");
  assert.equal(found.terminal, false);
  assert.equal(found.withdrawal.withdrawalId, "wd_1");

  const hidden = await store.getWithdrawalStatusForDriver({
    driverId: "driver_2",
    clientRequestId: "withdraw_123",
  });
  assert.equal(hidden.status, "not_found");
  assert.equal(hidden.withdrawal, null);
});

test("wallet store exposes fenced dispatch recovery but no new payout operation", () => {
  const store = createWalletStore({ firestore: createFakeFirestore() });

  assert.equal(typeof store.claimWithdrawalDispatchRecovery, "function");
  assert.equal(typeof store.markWithdrawalDispatchRecoveryFailed, "function");
  assert.equal(store.createWithdrawalRetryAttempt, undefined);
});

test("setWithdrawalTransferDispatch persists only the active claimed attempt", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("withdrawals/wd_1", {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    status: "processing",
    activeAttemptId: "wd_1_attempt_1",
    finalizedAttemptId: null,
  });
  firestore.documents.set("withdrawal_attempts/wd_1_attempt_1", {
    attemptId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "dispatch_started",
    providerTransferId: null,
  });

  const result = await store.setWithdrawalTransferDispatch({
    withdrawalId: "wd_1",
    driverId: "driver_1",
    attemptId: "wd_1_attempt_1",
    flutterwaveTransferId: "trf_1",
    flutterwaveStatus: "NEW",
  });

  assert.equal(result.updated, true);
  assert.equal(result.recoveryApplied, false);
  assert.equal(
    firestore.documents.get("withdrawal_attempts/wd_1_attempt_1").providerTransferId,
    "trf_1"
  );

  firestore.documents.get("withdrawals/wd_1").status = "review_required";
  firestore.documents.get("withdrawal_attempts/wd_1_attempt_1").dispatchStatus =
    "dispatch_unknown";
  const replay = await store.setWithdrawalTransferDispatch({
    withdrawalId: "wd_1",
    driverId: "driver_1",
    attemptId: "wd_1_attempt_1",
    flutterwaveTransferId: "trf_2",
    flutterwaveStatus: "NEW",
  });

  assert.equal(replay.updated, false);
  assert.equal(
    firestore.documents.get("withdrawal_attempts/wd_1_attempt_1").providerTransferId,
    "trf_1"
  );
});

test("dispatch recovery lease permits one worker and fences transfer persistence", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "driver_1", {
    activeWithdrawalId: "wd_recovery", pendingWithdrawalBalance: 1000,
  });
  firestore.documents.set("withdrawals/wd_recovery", {
    amount: 1000,
    withdrawalId: "wd_recovery",
    driverId: "driver_1",
    status: "processing",
    activeAttemptId: "wd_recovery_attempt_1",
    finalizedAttemptId: null,
  });
  firestore.documents.set("withdrawal_attempts/wd_recovery_attempt_1", {
    attemptId: "wd_recovery_attempt_1",
    withdrawalId: "wd_recovery",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "dispatch_unknown",
    providerTransferId: null,
    providerReference: "UNIRIDEWDrecovery123",
    providerIdempotencyKey: "UNIRIDEWDIDEMPOTENCY123",
    providerTransport: "fly_gateway_v1",
    providerCallbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    providerNarration: "UniRide Driver Withdrawal",
    dispatchPayloadFingerprint: "sha256:locked",
    traceId: "wd_recovery",
    dispatchRecoveryCount: 0,
  });

  const first = await store.claimWithdrawalDispatchRecovery({
    attemptId: "wd_recovery_attempt_1",
    claimToken: "claim_token_1",
    nowMs: 100000,
  });
  const concurrent = await store.claimWithdrawalDispatchRecovery({
    attemptId: "wd_recovery_attempt_1",
    claimToken: "claim_token_2",
    nowMs: 100001,
  });

  assert.equal(first.claimed, true);
  assert.equal(first.attempt.dispatchRecoveryCount, 1);
  assert.equal(concurrent.claimed, false);
  assert.equal(concurrent.reason, "lease_active");

  const fenced = await store.setWithdrawalTransferDispatch({
    withdrawalId: "wd_recovery",
    driverId: "driver_1",
    attemptId: "wd_recovery_attempt_1",
    flutterwaveTransferId: "trf_wrong_worker",
    flutterwaveStatus: "NEW",
    recoveryClaimToken: "claim_token_2",
  });
  assert.equal(fenced.updated, false);

  const persisted = await store.setWithdrawalTransferDispatch({
    withdrawalId: "wd_recovery",
    driverId: "driver_1",
    attemptId: "wd_recovery_attempt_1",
    flutterwaveTransferId: "trf_recovered",
    flutterwaveStatus: "NEW",
    recoveryClaimToken: "claim_token_1",
  });
  assert.equal(persisted.updated, true);
  assert.equal(persisted.recoveryApplied, true);
  assert.equal(
    firestore.documents.get("withdrawal_attempts/wd_recovery_attempt_1")
      .providerTransferId,
    "trf_recovered"
  );
});

test("dispatch recovery remains processing after repeated temporary failures", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "driver_1", {
    activeWithdrawalId: "wd_exhaust", pendingWithdrawalBalance: 1000,
  });
  firestore.documents.set("withdrawals/wd_exhaust", {
    amount: 1000,
    withdrawalId: "wd_exhaust",
    driverId: "driver_1",
    status: "processing",
    activeAttemptId: "wd_exhaust_attempt_1",
    finalizedAttemptId: null,
  });
  firestore.documents.set("withdrawal_attempts/wd_exhaust_attempt_1", {
    attemptId: "wd_exhaust_attempt_1",
    withdrawalId: "wd_exhaust",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "dispatch_unknown",
    providerTransferId: null,
    providerReference: "UNIRIDEWDexhaust123",
    providerIdempotencyKey: "UNIRIDEWDIDEMPOTENCY456",
    providerTransport: "fly_gateway_v1",
    providerCallbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    providerNarration: "UniRide Driver Withdrawal",
    dispatchPayloadFingerprint: "sha256:locked",
    traceId: "wd_exhaust",
    dispatchRecoveryCount: 0,
  });

  await store.claimWithdrawalDispatchRecovery({
    attemptId: "wd_exhaust_attempt_1",
    claimToken: "claim_token_1",
    nowMs: 100000,
  });
  const firstFailure = await store.markWithdrawalDispatchRecoveryFailed({
    attemptId: "wd_exhaust_attempt_1",
    claimToken: "claim_token_1",
    reason: "Network response was lost.",
    retryable: true,
    nextRecoveryAt: new Date(200000),
  });
  assert.equal(firstFailure.reviewRequired, false);

  const early = await store.claimWithdrawalDispatchRecovery({
    attemptId: "wd_exhaust_attempt_1",
    claimToken: "claim_token_early",
    nowMs: 199999,
  });
  assert.equal(early.claimed, false);
  assert.equal(early.reason, "not_due");

  const second = await store.claimWithdrawalDispatchRecovery({
    attemptId: "wd_exhaust_attempt_1",
    claimToken: "claim_token_2",
    nowMs: 200000,
  });
  assert.equal(second.claimed, true);
  assert.equal(second.attempt.dispatchRecoveryCount, 2);

  const unresolved = await store.markWithdrawalDispatchRecoveryFailed({
    attemptId: "wd_exhaust_attempt_1",
    claimToken: "claim_token_2",
    reason: "Provider response remains unknown.",
    retryable: true,
  });
  assert.equal(unresolved.reviewRequired, false);
  assert.equal(firestore.documents.get("withdrawals/wd_exhaust").status, "processing");
  assert.equal(
    firestore.documents.get("withdrawal_attempts/wd_exhaust_attempt_1").dispatchStatus,
    "dispatch_recovery_waiting"
  );
});

test("durably replayed provider rejection leaves dispatch safe to reverse", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("withdrawals/wd_rejected", {
    withdrawalId: "wd_rejected",
    driverId: "driver_1",
    status: "processing",
    activeAttemptId: "wd_rejected_attempt_1",
    finalizedAttemptId: null,
  });
  firestore.documents.set("withdrawal_attempts/wd_rejected_attempt_1", {
    attemptId: "wd_rejected_attempt_1",
    withdrawalId: "wd_rejected",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "dispatch_recovery_started",
    dispatchRecoveryClaimToken: "claim_1",
    providerTransferId: null,
  });

  const result = await store.markWithdrawalDispatchRecoveryFailed({
    attemptId: "wd_rejected_attempt_1",
    claimToken: "claim_1",
    reason: "Gateway replayed its durable provider rejection.",
    retryable: false,
    definitivelyRejected: true,
  });

  assert.equal(result.safeToReverse, true);
  assert.equal(result.reviewRequired, false);
  assert.equal(firestore.documents.get("withdrawals/wd_rejected").status, "processing");
  assert.equal(
    firestore.documents.get("withdrawal_attempts/wd_rejected_attempt_1").dispatchStatus,
    "failed_before_provider"
  );
});

test("bank account changes are blocked while a driver withdrawal is active", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    activeWithdrawalId: "wd_active",
  });
  firestore.documents.set("withdrawals/wd_active", {
    withdrawalId: "wd_active",
    driverId: "driver_1",
    status: "processing",
    finalizedAttemptId: null,
  });
  firestore.documents.set("driver_bank_accounts/ba_active", {
    bankAccountId: "ba_active",
    userId: "driver_1",
    bankName: "Old Bank",
    bankCode: "001",
    encryptedAccountNumber: "old-ciphertext",
    accountNumberLast4: "1111",
    accountName: "DRIVER ONE",
    isVerified: true,
    isDefault: true,
    isDeleted: false,
  });

  await assert.rejects(
    store.updateDriverBankAccount({
      bankAccountId: "ba_active",
      driverId: "driver_1",
      bankName: "New Bank",
      bankCode: "058",
      encryptedAccountNumber: "new-ciphertext",
      accountNumberLast4: "6789",
      accountName: "DRIVER ONE",
    }),
    (error) => error.code === "wallet/active-withdrawal-exists"
  );
  await assert.rejects(
    store.deleteDriverBankAccount({
      driverId: "driver_1",
      bankAccountId: "ba_active",
    }),
    (error) => error.code === "wallet/active-withdrawal-exists"
  );
  assert.equal(firestore.documents.get("driver_bank_accounts/ba_active").isDeleted, false);
  assert.equal(firestore.documents.get("driver_bank_accounts/ba_active").bankName, "Old Bank");
});
test("reverseWithdrawalPending rejects a stale failed attempt", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 1000,
    pendingWithdrawalBalance: 1000,
    activeWithdrawalId: "wd_1",
  });
  firestore.documents.set("withdrawals/wd_1", {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    amount: 1000,
    feeAmount: 10,
    netAmount: 990,
    currency: "NGN",
    status: "processing",
    activeAttemptId: "wd_1_attempt_2",
    finalizedAttemptId: null,
  });
  firestore.documents.set("withdrawal_attempts/wd_1_attempt_1", {
    attemptId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    driverId: "driver_1",
    status: "failed",
    dispatchStatus: "sent",
    providerTransferId: "trf_failed",
    verifiedAt: new Date(0),
  });
  firestore.documents.set("withdrawal_attempts/wd_1_attempt_2", {
    attemptId: "wd_1_attempt_2",
    withdrawalId: "wd_1",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "dispatch_started",
  });

  await assert.rejects(
    store.reverseWithdrawalPending({
      withdrawalId: "wd_1",
      attemptId: "wd_1_attempt_1",
    }),
    (error) => error.code === "wallet/withdrawal-attempt-not-active"
  );
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 1000);
  assert.equal(firestore.documents.get("wallets/driver_1").pendingWithdrawalBalance, 1000);
});

test("reverseWithdrawalPending returns locked funds only for safe failed attempts", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 1000,
    pendingWithdrawalBalance: 1000,
    activeWithdrawalId: "wd_1",
    activeWithdrawalStartedAt: "started",
  });
  firestore.documents.set("withdrawals/wd_1", {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    amount: 1000,
    currency: "NGN",
    feeAmount: 0,
    netAmount: 1000,
    status: "review_required",
    activeAttemptId: "wd_1_attempt_1",
    finalizedAttemptId: null,
    dayKey: "2026-05-31",
  });
  firestore.documents.set("withdrawal_attempts/wd_1_attempt_1", {
    attemptId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    driverId: "driver_1",
    attemptNumber: 1,
    provider: "flutterwave",
    providerReference: "UNIRIDE_WD_drv_20260531_a",
    status: "failed",
    dispatchStatus: "failed_before_provider",
  });
  firestore.documents.set("withdrawal_daily_limits/driver_1_2026-05-31", {
    driverId: "driver_1",
    dayKey: "2026-05-31",
    amount: 1000,
  });

  const result = await store.reverseWithdrawalPending({
    withdrawalId: "wd_1",
    attemptId: "wd_1_attempt_1",
    reason: "Provider dispatch never started.",
    adminId: "admin_1",
  });

  const wallet = firestore.documents.get("wallets/driver_1");
  const withdrawal = firestore.documents.get("withdrawals/wd_1");
  const attempt = firestore.documents.get("withdrawal_attempts/wd_1_attempt_1");
  const ledger = firestore.documents.get("wallet_ledger/ledger_wd_1_withdrawal_reversal");
  const daily = firestore.documents.get("withdrawal_daily_limits/driver_1_2026-05-31");
  assert.equal(result.withdrawal.status, "failed");
  assert.equal(wallet.availableBalance, 2000);
  assert.equal(wallet.pendingWithdrawalBalance, 0);
  assert.equal(wallet.activeWithdrawalId, null);
  assert.equal(withdrawal.status, "failed");
  assert.ok(withdrawal.reversedAt);
  assert.equal(withdrawal.closedByAdminId, "admin_1");
  assert.equal(attempt.status, "failed");
  assert.equal(ledger.type, "withdrawal_reversal");
  assert.equal(ledger.direction, "credit_available");
  assert.equal(daily.amount, 0);

  const second = await store.reverseWithdrawalPending({
    withdrawalId: "wd_1",
    attemptId: "wd_1_attempt_1",
  });
  assert.equal(second.alreadyReversed, true);
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 2000);

  firestore.documents.set("withdrawals/wd_unknown", {
    withdrawalId: "wd_unknown",
    driverId: "driver_1",
    amount: 500,
    currency: "NGN",
    status: "review_required",
    activeAttemptId: "wd_unknown_attempt_1",
    finalizedAttemptId: null,
  });
  firestore.documents.set("withdrawal_attempts/wd_unknown_attempt_1", {
    attemptId: "wd_unknown_attempt_1",
    withdrawalId: "wd_unknown",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "dispatch_unknown",
  });

  await assert.rejects(
    () =>
      store.reverseWithdrawalPending({
        withdrawalId: "wd_unknown",
        attemptId: "wd_unknown_attempt_1",
      }),
    /not safely returnable/
  );
});

test("markWithdrawalAttemptDispatchFailed persists safe provider diagnostics", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  firestore.documents.set("withdrawals/wd_diag", {
    withdrawalId: "wd_diag",
    driverId: "driver_1",
    amount: 1000,
    currency: "NGN",
    feeAmount: 0,
    netAmount: 1000,
    status: "processing",
    activeAttemptId: "wd_diag_attempt_1",
    finalizedAttemptId: null,
  });
  firestore.documents.set("withdrawal_attempts/wd_diag_attempt_1", {
    attemptId: "wd_diag_attempt_1",
    withdrawalId: "wd_diag",
    driverId: "driver_1",
    attemptNumber: 1,
    provider: "flutterwave",
    providerReference: "UNIRIDE_WD_drv_20260531_diag",
    status: "processing",
    dispatchStatus: "dispatch_started",
  });

  const diagnostics = {
    source: "provider_dispatch_error",
    providerErrorStatus: 400,
    providerErrorResponse: {
      status: "failed",
      message: "Request is not valid",
    },
  };

  const result = await store.markWithdrawalAttemptDispatchFailed({
    withdrawalId: "wd_diag",
    attemptId: "wd_diag_attempt_1",
    reason: "Transfer dispatch did not return a provider confirmation.",
    beforeProvider: false,
    rawSafeProviderResponse: diagnostics,
  });

  const attempt = firestore.documents.get("withdrawal_attempts/wd_diag_attempt_1");
  assert.equal(result.updated, true);
  assert.equal(result.withdrawal.status, "processing");
  assert.equal(result.attempt.status, "processing");
  assert.equal(attempt.dispatchStatus, "dispatch_unknown");
  assert.deepEqual(attempt.rawSafeProviderResponse, diagnostics);
  assert.deepEqual(result.attempt.rawSafeProviderResponse, diagnostics);
});

test("late initial dispatch failure cannot overwrite a recovered transfer", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("withdrawals/wd_late", {
    withdrawalId: "wd_late",
    driverId: "driver_1",
    status: "processing",
    activeAttemptId: "wd_late_attempt_1",
    finalizedAttemptId: null,
    flutterwaveTransferId: "trf_recovered",
  });
  firestore.documents.set("withdrawal_attempts/wd_late_attempt_1", {
    attemptId: "wd_late_attempt_1",
    withdrawalId: "wd_late",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "sent",
    providerTransferId: "trf_recovered",
  });

  const result = await store.markWithdrawalAttemptDispatchFailed({
    withdrawalId: "wd_late",
    attemptId: "wd_late_attempt_1",
    reason: "The original HTTP caller completed late.",
    beforeProvider: true,
  });

  assert.equal(result.updated, false);
  assert.equal(
    firestore.documents.get("withdrawal_attempts/wd_late_attempt_1").dispatchStatus,
    "sent"
  );
  assert.equal(
    firestore.documents.get("withdrawal_attempts/wd_late_attempt_1").providerTransferId,
    "trf_recovered"
  );
});

test("releaseWithdrawalDispatchForRetry returns a definitely unsent attempt to pending", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("withdrawals/wd_retry", {
    withdrawalId: "wd_retry",
    driverId: "driver_1",
    status: "processing",
    activeAttemptId: "wd_retry_attempt_1",
    finalizedAttemptId: null,
  });
  firestore.documents.set("withdrawal_attempts/wd_retry_attempt_1", {
    attemptId: "wd_retry_attempt_1",
    withdrawalId: "wd_retry",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "dispatch_started",
    dispatchStartedAt: new Date(1000),
    providerTransferId: null,
  });

  const result = await store.releaseWithdrawalDispatchForRetry({
    withdrawalId: "wd_retry",
    attemptId: "wd_retry_attempt_1",
    reason: "Gateway rate limited before journaling.",
  });

  const attempt = firestore.documents.get("withdrawal_attempts/wd_retry_attempt_1");
  assert.equal(result.updated, true);
  assert.equal(attempt.status, "processing");
  assert.equal(attempt.dispatchStatus, "pending");
  assert.equal(attempt.dispatchStartedAt, null);
  assert.equal(attempt.providerTransferId, null);
});

test("setWithdrawalTransferDispatch is idempotent for an already persisted identity", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("withdrawals/wd_persisted", {
    withdrawalId: "wd_persisted",
    driverId: "driver_1",
    status: "processing",
    activeAttemptId: "wd_persisted_attempt_1",
    finalizedAttemptId: null,
    flutterwaveTransferId: "trf_same",
  });
  firestore.documents.set("withdrawal_attempts/wd_persisted_attempt_1", {
    attemptId: "wd_persisted_attempt_1",
    withdrawalId: "wd_persisted",
    driverId: "driver_1",
    status: "processing",
    dispatchStatus: "sent",
    providerTransferId: "trf_same",
  });

  const same = await store.setWithdrawalTransferDispatch({
    withdrawalId: "wd_persisted",
    driverId: "driver_1",
    attemptId: "wd_persisted_attempt_1",
    flutterwaveTransferId: "trf_same",
  });
  const conflict = await store.setWithdrawalTransferDispatch({
    withdrawalId: "wd_persisted",
    driverId: "driver_1",
    attemptId: "wd_persisted_attempt_1",
    flutterwaveTransferId: "trf_other",
  });

  assert.equal(same.updated, true);
  assert.equal(same.idempotent, true);
  assert.equal(conflict.updated, false);
  assert.equal(conflict.conflict, true);
});

test("finalizeWithdrawal auto-reverses verified failed provider transfers and restores daily limit", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 1000,
    pendingWithdrawalBalance: 1000,
    activeWithdrawalId: "wd_1",
  });
  firestore.documents.set("withdrawals/wd_1", {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    amount: 1000,
    currency: "NGN",
    feeAmount: 10,
    netAmount: 990,
    feePolicyVersion: "withdrawal_fee_v1",
    status: "processing",
    activeAttemptId: "wd_1_attempt_1",
    finalizedAttemptId: null,
    flutterwaveReference: "UNIRIDE_WD_drv_20260531_a",
    dayKey: "2026-05-31",
  });
  firestore.documents.set("withdrawal_attempts/wd_1_attempt_1", {
    attemptId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    driverId: "driver_1",
    attemptNumber: 1,
    provider: "flutterwave",
    providerTransferId: "trf_1",
    providerReference: "UNIRIDE_WD_drv_20260531_a",
    providerIdempotencyKey: "idem_1",
    traceId: "trace_1",
    status: "processing",
    dispatchStatus: "sent",
  });
  firestore.documents.set("withdrawal_daily_limits/driver_1_2026-05-31", {
    driverId: "driver_1",
    dayKey: "2026-05-31",
    amount: 1000,
  });

  const result = await store.finalizeWithdrawal({
    withdrawalId: "wd_1",
    attemptId: "wd_1_attempt_1",
    flutterwaveReference: "UNIRIDE_WD_drv_20260531_a",
    providerTransferId: "trf_1",
    providerStatus: "failed",
    amount: 990,
    currency: "NGN",
    failureReason: "Flutterwave transfer failed.",
  });

  const wallet = firestore.documents.get("wallets/driver_1");
  const withdrawal = firestore.documents.get("withdrawals/wd_1");
  const attempt = firestore.documents.get("withdrawal_attempts/wd_1_attempt_1");
  const ledger = firestore.documents.get("wallet_ledger/ledger_wd_1_withdrawal_reversal");
  const daily = firestore.documents.get("withdrawal_daily_limits/driver_1_2026-05-31");
  const reversalJournal = firestore.documents.get(
    "accounting_journals/wd_1_reversal"
  );

  assert.equal(result.withdrawal.status, "failed");
  assert.equal(wallet.availableBalance, 2000);
  assert.equal(wallet.pendingWithdrawalBalance, 0);
  assert.equal(wallet.activeWithdrawalId, null);
  assert.equal(withdrawal.status, "failed");
  assert.equal(withdrawal.flutterwaveStatus, "failed");
  assert.equal(withdrawal.flutterwaveTransferId, "trf_1");
  assert.ok(withdrawal.reversedAt);
  assert.equal(attempt.status, "failed");
  assert.equal(attempt.providerStatus, "failed");
  assert.ok(attempt.verifiedAt);
  assert.equal(ledger.type, "withdrawal_reversal");
  assert.equal(ledger.amount, 1000);
  assert.equal(ledger.feeAmount, 10);
  assert.equal(ledger.netAmount, 990);
  assert.equal(ledger.feeRecognized, false);
  assert.equal(reversalJournal.entryCount, 2);
  assert.equal(reversalJournal.totalDebitsMinor, 100000);
  assert.equal(reversalJournal.totalCreditsMinor, 100000);
  assert.equal(
    firestore.documents.has("accounting_entries/wd_1_reversal_entry_003"),
    false
  );
  assert.equal(daily.amount, 0);
});

test("finalizeWithdrawal clears its active pointer after verified success", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 1000,
    pendingWithdrawalBalance: 1000,
    activeWithdrawalId: "wd_1",
  });
  firestore.documents.set("withdrawals/wd_1", {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    amount: 1000,
    feeAmount: 10,
    netAmount: 990,
    feePolicyVersion: "withdrawal_fee_v1",
    currency: "NGN",
    status: "processing",
    activeAttemptId: "wd_1_attempt_1",
    flutterwaveReference: "UNIRIDE_WD_success",
  });
  firestore.documents.set("withdrawal_attempts/wd_1_attempt_1", {
    attemptId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    driverId: "driver_1",
    providerReference: "UNIRIDE_WD_success",
    status: "processing",
    dispatchStatus: "sent",
  });

  const result = await store.finalizeWithdrawal({
    withdrawalId: "wd_1",
    attemptId: "wd_1_attempt_1",
    flutterwaveReference: "UNIRIDE_WD_success",
    providerStatus: "successful",
    providerTransferId: "trf_success",
    amount: 990,
    currency: "NGN",
  });

  const wallet = firestore.documents.get("wallets/driver_1");
  const successLedger = firestore.documents.get(
    "wallet_ledger/ledger_wd_1_withdrawal_success"
  );
  const successJournal = firestore.documents.get(
    "accounting_journals/wd_1_success"
  );
  const pendingEntry = firestore.documents.get(
    "accounting_entries/wd_1_success_entry_001"
  );
  const clearingEntry = firestore.documents.get(
    "accounting_entries/wd_1_success_entry_002"
  );
  const feeEntry = firestore.documents.get(
    "accounting_entries/wd_1_success_entry_003"
  );
  assert.equal(result.withdrawal.status, "successful");
  assert.equal(
    firestore.documents.get("wallet_transactions/withdrawal_activity_wd_1").status,
    "successful"
  );
  assert.equal(wallet.pendingWithdrawalBalance, 0);
  assert.equal(wallet.activeWithdrawalId, null);
  assert.equal(wallet.totalWithdrawn, 990);
  assert.equal(firestore.documents.get("withdrawals/wd_1").status, "successful");
  assert.equal(successLedger.grossAmount, 1000);
  assert.equal(successLedger.feeAmount, 10);
  assert.equal(successLedger.netAmount, 990);
  assert.equal(successLedger.platformFeeRevenueAmount, 10);
  assert.equal(successJournal.totalDebitsMinor, 100000);
  assert.equal(successJournal.totalCreditsMinor, 100000);
  assert.equal(pendingEntry.debitMinor, 100000);
  assert.equal(clearingEntry.creditMinor, 99000);
  assert.equal(feeEntry.creditMinor, 1000);
});

test("finalizeWithdrawal blocks success when wallet accounting is inconsistent", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 1000,
    pendingWithdrawalBalance: 1500,
    activeWithdrawalId: "wd_1",
  });
  firestore.documents.set("withdrawals/wd_1", {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    amount: 1000,
    feeAmount: 10,
    netAmount: 990,
    feePolicyVersion: "withdrawal_fee_v1",
    currency: "NGN",
    status: "processing",
    activeAttemptId: "wd_1_attempt_1",
    flutterwaveReference: "UNIRIDE_WD_INCONSISTENT",
  });
  firestore.documents.set("withdrawal_attempts/wd_1_attempt_1", {
    attemptId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    driverId: "driver_1",
    providerReference: "UNIRIDE_WD_INCONSISTENT",
    status: "processing",
    dispatchStatus: "sent",
  });

  const result = await store.finalizeWithdrawal({
    withdrawalId: "wd_1",
    attemptId: "wd_1_attempt_1",
    flutterwaveReference: "UNIRIDE_WD_INCONSISTENT",
    providerStatus: "successful",
    providerTransferId: "trf_success",
    amount: 990,
    currency: "NGN",
  });

  const wallet = firestore.documents.get("wallets/driver_1");
  const withdrawal = firestore.documents.get("withdrawals/wd_1");
  assert.equal(result.withdrawal.status, "review_required");
  assert.equal(result.withdrawal.reviewReason, withdrawal.reviewReason);
  assert.equal(withdrawal.reviewCode, "PENDING_BALANCE_INVARIANT_BROKEN");
  assert.equal(wallet.pendingWithdrawalBalance, 1500);
  assert.equal(wallet.activeWithdrawalId, "wd_1");
  assert.equal(wallet.totalWithdrawn, 0);
  assert.equal(firestore.documents.has("accounting_journals/wd_1_success"), false);
});

test("finalizeWithdrawal returns gross funds after a verified late provider reversal", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 1000,
    pendingWithdrawalBalance: 1000,
    activeWithdrawalId: "wd_1",
  });
  firestore.documents.set("withdrawals/wd_1", {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    amount: 1000,
    feeAmount: 10,
    netAmount: 990,
    feePolicyVersion: "withdrawal_fee_v1",
    currency: "NGN",
    status: "processing",
    activeAttemptId: "wd_1_attempt_1",
    finalizedAttemptId: null,
    flutterwaveReference: "UNIRIDE_WD_reversed",
  });
  firestore.documents.set("withdrawal_attempts/wd_1_attempt_1", {
    attemptId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    driverId: "driver_1",
    providerReference: "UNIRIDE_WD_reversed",
    status: "processing",
    dispatchStatus: "sent",
  });

  await store.finalizeWithdrawal({
    withdrawalId: "wd_1",
    attemptId: "wd_1_attempt_1",
    flutterwaveReference: "UNIRIDE_WD_reversed",
    providerStatus: "successful",
    providerTransferId: "trf_reversed",
    amount: 990,
    currency: "NGN",
  });
  await store.recordWithdrawalAttemptProviderStatus({
    attemptId: "wd_1_attempt_1",
    providerTransferId: "trf_reversed",
    providerReference: "UNIRIDE_WD_reversed",
    providerStatus: "reversed",
    amount: 990,
    currency: "NGN",
  });
  const result = await store.finalizeWithdrawal({
    withdrawalId: "wd_1",
    attemptId: "wd_1_attempt_1",
    flutterwaveReference: "UNIRIDE_WD_reversed",
    providerStatus: "reversed",
    providerTransferId: "trf_reversed",
    amount: 990,
    currency: "NGN",
  });

  const wallet = firestore.documents.get("wallets/driver_1");
  const withdrawal = firestore.documents.get("withdrawals/wd_1");
  const reversalJournal = firestore.documents.get(
    "accounting_journals/wd_1_provider_reversal"
  );
  assert.equal(result.withdrawal.status, "reversed");
  assert.equal(wallet.availableBalance, 2000);
  assert.equal(wallet.pendingWithdrawalBalance, 0);
  assert.equal(wallet.totalWithdrawn, 0);
  assert.equal(withdrawal.status, "reversed");
  assert.ok(withdrawal.fundsReturnedAt);
  assert.equal(reversalJournal.totalDebitsMinor, 100000);
  assert.equal(reversalJournal.totalCreditsMinor, 100000);
  assert.ok(
    firestore.documents.has(
      "wallet_ledger/ledger_wd_1_provider_reversal"
    )
  );
});

test("finalizeWithdrawal stops retrying a late reversal when wallet totals require review", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 1000,
    pendingWithdrawalBalance: 0,
    totalWithdrawn: 0,
  });
  firestore.documents.set("withdrawals/wd_1", {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    amount: 1000,
    feeAmount: 10,
    netAmount: 990,
    feePolicyVersion: "withdrawal_fee_v1",
    currency: "NGN",
    status: "successful",
    activeAttemptId: "wd_1_attempt_1",
    finalizedAttemptId: "wd_1_attempt_1",
    flutterwaveReference: "UNIRIDE_WD_reversed",
    flutterwaveTransferId: "trf_reversed",
    completedAt: "completed",
  });
  firestore.documents.set("withdrawal_attempts/wd_1_attempt_1", {
    attemptId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    driverId: "driver_1",
    providerReference: "UNIRIDE_WD_reversed",
    providerTransferId: "trf_reversed",
    status: "successful",
    dispatchStatus: "sent",
  });

  const result = await store.finalizeWithdrawal({
    withdrawalId: "wd_1",
    attemptId: "wd_1_attempt_1",
    flutterwaveReference: "UNIRIDE_WD_reversed",
    providerStatus: "reversed",
    providerTransferId: "trf_reversed",
    amount: 990,
    currency: "NGN",
  });

  const withdrawal = firestore.documents.get("withdrawals/wd_1");
  const attempt = firestore.documents.get("withdrawal_attempts/wd_1_attempt_1");
  assert.equal(result.withdrawal.status, "review_required");
  assert.equal(withdrawal.status, "review_required");
  assert.equal(
    withdrawal.reviewCode,
    "FINALIZED_REVERSAL_ACCOUNTING_INVARIANT_BROKEN"
  );
  assert.equal(attempt.status, "review_required");
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 1000);
  assert.equal(
    firestore.documents.has("wallet_ledger/ledger_wd_1_provider_reversal"),
    false
  );
});

test("reverseWithdrawalPending persists review status when pending balance is inconsistent", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 1000,
    pendingWithdrawalBalance: 500,
  });
  firestore.documents.set("withdrawals/wd_1", {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    amount: 1000,
    currency: "NGN",
    feeAmount: 0,
    netAmount: 1000,
    status: "review_required",
    activeAttemptId: "wd_1_attempt_1",
    finalizedAttemptId: null,
    dayKey: "2026-05-31",
  });
  firestore.documents.set("withdrawal_attempts/wd_1_attempt_1", {
    attemptId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    driverId: "driver_1",
    attemptNumber: 1,
    provider: "flutterwave",
    providerTransferId: "trf_1",
    providerReference: "UNIRIDE_WD_drv_20260531_a",
    status: "failed",
    dispatchStatus: "sent",
    verifiedAt: "verified",
  });

  await assert.rejects(
    () =>
      store.reverseWithdrawalPending({
        withdrawalId: "wd_1",
        attemptId: "wd_1_attempt_1",
      }),
    /Pending withdrawal balance does not match withdrawal amount/
  );

  const stored = firestore.documents.get("withdrawals/wd_1");
  assert.equal(stored.status, "review_required");
  assert.equal(
    stored.reviewReason,
    "Pending withdrawal balance does not match withdrawal amount."
  );
});

test("finalizeWithdrawal returns review-required when failed reversal finds inconsistent pending balance", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  seedWallet(firestore, "driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 1000,
    pendingWithdrawalBalance: 1500,
  });
  firestore.documents.set("withdrawals/wd_1", {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    amount: 1000,
    currency: "NGN",
    feeAmount: 0,
    netAmount: 1000,
    status: "processing",
    activeAttemptId: "wd_1_attempt_1",
    finalizedAttemptId: null,
    flutterwaveReference: "UNIRIDE_WD_drv_20260531_a",
    dayKey: "2026-05-31",
  });
  firestore.documents.set("withdrawal_attempts/wd_1_attempt_1", {
    attemptId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    driverId: "driver_1",
    attemptNumber: 1,
    provider: "flutterwave",
    providerTransferId: "trf_1",
    providerReference: "UNIRIDE_WD_drv_20260531_a",
    status: "processing",
    dispatchStatus: "sent",
  });

  const result = await store.finalizeWithdrawal({
    withdrawalId: "wd_1",
    attemptId: "wd_1_attempt_1",
    flutterwaveReference: "UNIRIDE_WD_drv_20260531_a",
    providerTransferId: "trf_1",
    providerStatus: "failed",
    amount: 1000,
    currency: "NGN",
    failureReason: "Flutterwave transfer failed.",
  });

  const stored = firestore.documents.get("withdrawals/wd_1");
  assert.equal(result.alreadyFinalized, false);
  assert.equal(result.withdrawal.status, "review_required");
  assert.equal(stored.status, "review_required");
  assert.equal(
    stored.reviewReason,
    "Pending withdrawal balance does not match withdrawal amount."
  );
});

test("markWithdrawalReview records admin audit fields and rejects finalized withdrawals", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  firestore.documents.set("withdrawals/wd_review", {
    withdrawalId: "wd_review",
    driverId: "driver_1",
    amount: 1000,
    currency: "NGN",
    status: "processing",
    finalizedAttemptId: null,
  });
  const reviewed = await store.markWithdrawalReview({
    withdrawalId: "wd_review",
    reason: "Provider details need manual review.",
    adminId: "admin_1",
  });

  const stored = firestore.documents.get("withdrawals/wd_review");
  assert.equal(reviewed.status, "review_required");
  assert.equal(stored.reviewReason, "Provider details need manual review.");
  assert.equal(stored.reviewMarkedByAdminId, "admin_1");
  assert.ok(stored.reviewMarkedAt);

  firestore.documents.set("withdrawals/wd_success", {
    withdrawalId: "wd_success",
    driverId: "driver_1",
    amount: 1000,
    currency: "NGN",
    status: "successful",
    finalizedAttemptId: "wd_success_attempt_1",
  });

  await assert.rejects(
    () =>
      store.markWithdrawalReview({
        withdrawalId: "wd_success",
        reason: "should not apply",
        adminId: "admin_1",
      }),
    /Terminal withdrawals cannot be marked for review/
  );
  assert.equal(firestore.documents.get("withdrawals/wd_success").status, "successful");
});


test("updateDriverBankAccount replaces verified details for the owning driver", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("driver_bank_accounts/ba_edit", {
    bankAccountId: "ba_edit",
    userId: "driver_1",
    bankName: "Old Bank",
    bankCode: "001",
    encryptedAccountNumber: "old-ciphertext",
    accountNumberLast4: "1111",
    accountName: "OLD NAME",
    isVerified: true,
    isDefault: true,
    isDeleted: false,
  });

  const account = await store.updateDriverBankAccount({
    bankAccountId: "ba_edit",
    driverId: "driver_1",
    bankName: "New Bank",
    bankCode: "058",
    encryptedAccountNumber: "new-ciphertext",
    accountNumberLast4: "6789",
    accountName: "NEW NAME",
  });

  assert.equal(account.bankName, "New Bank");
  assert.equal(account.accountNumberLast4, "6789");
  assert.equal(account.isVerified, true);
  assert.equal(account.isDefault, true);
  assert.equal(
    firestore.documents.get("driver_bank_accounts/ba_edit").encryptedAccountNumber,
    "new-ciphertext"
  );
});

test("getAdminWalletFinancialSummary aggregates valid available balances from one snapshot", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "student_1", {
    userId: "student_1",
    role: "student",
    currency: "NGN",
    availableBalance: 1200,
    pendingWithdrawalBalance: 900,
  });
  seedWallet(firestore, "student_2", {
    userId: "student_2",
    role: "student",
    currency: "NGN",
    availableBalance: 300,
  });
  seedWallet(firestore, "driver_1", {
    userId: "driver_1",
    role: "rider",
    currency: "NGN",
    availableBalance: 750,
  });
  firestore.documents.set("wallets/invalid_role", {
    userId: "invalid_role",
    role: "admin",
    currency: "NGN",
    availableBalance: 100,
  });
  firestore.documents.set("wallets/invalid_currency", {
    userId: "invalid_currency",
    role: "student",
    currency: "USD",
    availableBalance: 100,
  });
  firestore.documents.set("wallets/invalid_negative", {
    userId: "invalid_negative",
    role: "rider",
    currency: "NGN",
    availableBalance: -1,
  });
  firestore.documents.set("wallets/invalid_type", {
    userId: "invalid_type",
    role: "student",
    currency: "NGN",
    availableBalance: "100",
  });

  const summary = await store.getAdminWalletFinancialSummary();

  assert.deepEqual(summary, {
    currency: "NGN",
    userWalletBalance: 1500,
    driverWalletBalance: 750,
    totalLiability: 2250,
    userWalletCount: 2,
    driverWalletCount: 1,
    excludedWalletCount: 4,
    complete: false,
    calculatedAt: 1785405600000,
  });
  assert.deepEqual(firestore.lastTransactionOptions, { readOnly: true });
});

test("getAdminWalletFinancialSummary returns complete zero totals for no wallets", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  const summary = await store.getAdminWalletFinancialSummary();

  assert.equal(summary.userWalletBalance, 0);
  assert.equal(summary.driverWalletBalance, 0);
  assert.equal(summary.totalLiability, 0);
  assert.equal(summary.excludedWalletCount, 0);
  assert.equal(summary.complete, true);
});

test("getAdminWalletFinancialSummary rejects totals outside safe integer range", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "student_1", {
    userId: "student_1",
    role: "student",
    currency: "NGN",
    availableBalance: Number.MAX_SAFE_INTEGER,
  });
  seedWallet(firestore, "driver_1", {
    userId: "driver_1",
    role: "rider",
    currency: "NGN",
    availableBalance: 1,
  });

  await assert.rejects(
    store.getAdminWalletFinancialSummary(),
    (error) => error.code === "wallet/summary-data-invalid"
  );
});

test("account deletion fence blocks bank-account and PIN mutations", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  seedWallet(firestore, "driver_deleting", {
    userId: "driver_deleting",
    accountDeletionPending: true,
  });
  firestore.documents.set("driver_bank_accounts/ba_existing", {
    bankAccountId: "ba_existing",
    userId: "driver_deleting",
    bankName: "Old Bank",
    bankCode: "044",
    encryptedAccountNumber: "old-ciphertext",
    accountNumberLast4: "1234",
    accountName: "DRIVER DELETING",
    isVerified: true,
    isDefault: true,
    isDeleted: false,
  });
  firestore.documents.set("wallet_security/driver_deleting", {
    userId: "driver_deleting",
    walletPinHash: "hash",
    walletPinSalt: "salt",
    walletPinAlgorithm: "scrypt-v1",
    pinFailedAttempts: 0,
  });
  const isDeletionFence = (error) =>
    error?.code === "wallet/account-deletion-pending";

  await assert.rejects(
    store.createDriverBankAccount({
      bankAccountId: "ba_new",
      driverId: "driver_deleting",
      bankName: "New Bank",
      bankCode: "058",
      encryptedAccountNumber: "ciphertext",
      accountNumberLast4: "6789",
      accountName: "DRIVER DELETING",
    }),
    isDeletionFence
  );
  await assert.rejects(
    store.updateDriverBankAccount({
      bankAccountId: "ba_existing",
      driverId: "driver_deleting",
      bankName: "New Bank",
      bankCode: "058",
      encryptedAccountNumber: "new-ciphertext",
      accountNumberLast4: "6789",
      accountName: "DRIVER DELETING",
    }),
    isDeletionFence
  );
  await assert.rejects(
    store.deleteDriverBankAccount({
      driverId: "driver_deleting",
      bankAccountId: "ba_existing",
    }),
    isDeletionFence
  );
  await assert.rejects(
    store.setWalletPin({
      userId: "driver_deleting",
      walletPinHash: "new-hash",
      walletPinSalt: "new-salt",
      walletPinAlgorithm: "scrypt-v1",
    }),
    isDeletionFence
  );
  await assert.rejects(
    store.recordWalletPinFailure({
      userId: "driver_deleting",
      maxAttempts: 5,
      lockDurationMs: 60_000,
    }),
    isDeletionFence
  );
  await assert.rejects(
    store.resetWalletPinFailures("driver_deleting"),
    isDeletionFence
  );
  await assert.rejects(
    store.ensureDriverPaymentProfile({
      driverId: "driver_deleting",
      displayName: "Driver Deleting",
      plateNumber: "ABC-1234",
    }),
    isDeletionFence
  );

  assert.equal(firestore.documents.has("driver_bank_accounts/ba_new"), false);
  assert.equal(
    firestore.documents.has("driver_payment_profiles/driver_deleting"),
    false
  );
  assert.equal(
    firestore.documents.get("driver_bank_accounts/ba_existing").bankName,
    "Old Bank"
  );
  assert.equal(
    firestore.documents.get("wallet_security/driver_deleting").walletPinHash,
    "hash"
  );
});

test("accepted payout decimals survive retries and incomplete status updates", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  firestore.documents.set("withdrawals/wd_precision", {
    withdrawalId: "wd_precision", driverId: "driver", amount: 200, feeAmount: 10, netAmount: 190,
    currency: "NGN", status: "processing", activeAttemptId: "attempt_precision",
  });
  firestore.documents.set("withdrawal_attempts/attempt_precision", {
    attemptId: "attempt_precision", withdrawalId: "wd_precision", driverId: "driver",
    providerReference: "ref_precision", status: "processing", dispatchStatus: "sent",
  });
  const normalization = normalizeTransferMoney("190.004").normalization;
  const input = { attemptId: "attempt_precision", providerStatus: "successful", amount: 190,
    amountNormalization: normalization, currency: "NGN", providerReference: "ref_precision" };
  await store.recordWithdrawalAttemptProviderStatus(input);
  const stored = firestore.documents.get("withdrawal_attempts/attempt_precision");
  // Firestore map key ordering is not a financial difference.
  stored.providerAmountNormalization = Object.fromEntries(Object.entries(normalization).reverse());
  await store.recordWithdrawalAttemptProviderStatus(input);
  await store.recordWithdrawalAttemptProviderStatus({ attemptId: input.attemptId, providerStatus: "successful" });
  assert.deepEqual(firestore.documents.get("withdrawal_attempts/attempt_precision").providerAmountNormalization, normalization);
  await assert.rejects(store.recordWithdrawalAttemptProviderStatus({ ...input,
    amountNormalization: normalizeTransferMoney("190.000").normalization }),
    { code: "wallet/withdrawal-provider-details-mismatch" });
  assert.equal(firestore.documents.get("withdrawal_attempts/attempt_precision").providerAmountNormalization.reportedNgn, "190.004");
});
