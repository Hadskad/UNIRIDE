const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} = require("@firebase/rules-unit-testing");
const {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
} = require("firebase/firestore");

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

test("email signup contact numbers and provenance are server-managed", { skip: !emulatorAvailable }, async (context) => {
  const rules = fs.readFileSync(path.join(__dirname, "..", "..", "firestore.rules"), "utf8");
  const environment = await initializeTestEnvironment({
    projectId: process.env.GCLOUD_PROJECT ?? "demo-uniride-email-rules",
    firestore: { rules },
  });
  context.after(() => environment.cleanup());
  await environment.withSecurityRulesDisabled(async (adminContext) => {
    const db = adminContext.firestore();
    await setDoc(doc(db, "users", "email_student"), {
      name: "Email Student", phone: "+2348000000000", role: "student",
      signupMethod: "email_password", contactPhoneVerified: false, deleted: false,
    });
    await setDoc(doc(db, "email_contact_phone_corrections", "case_123"), { uid: "email_student" });
  });
  const db = environment.authenticatedContext("email_student", { app_role: "student" }).firestore();
  await assertSucceeds(updateDoc(doc(db, "users", "email_student"), { name: "New Name" }));
  await assertFails(updateDoc(doc(db, "users", "email_student"), { phone: "+2348111111111" }));
  await assertFails(updateDoc(doc(db, "users", "email_student"), { contactPhoneVerified: true }));
  await assertFails(getDoc(doc(db, "email_contact_phone_corrections", "case_123")));
});

test("wallet owners cannot change balances or write integrity and close records", { skip: !emulatorAvailable }, async (context) => {
  const rules = fs.readFileSync(path.join(__dirname, "..", "..", "firestore.rules"), "utf8");
  const environment = await initializeTestEnvironment({
    projectId: process.env.GCLOUD_PROJECT ?? "demo-uniride-wallet-integrity",
    firestore: { rules },
  });
  context.after(() => environment.cleanup());
  const collections = ["wallet_provisioning", "wallet_integrity_queue", "wallet_integrity_checkpoints",
    "wallet_integrity_audit", "wallet_integrity_cases", "wallet_integrity_provider_evidence", "wallet_close_state"];
  const uid = "wallet_rules_student";
  await environment.withSecurityRulesDisabled(async (adminContext) => {
    const firestore = adminContext.firestore();
    await Promise.all([
      setDoc(doc(firestore, "wallets", uid), { userId: uid, availableBalance: 0 }),
      ...collections.map((name) => setDoc(doc(firestore, name, uid), { userId: uid })),
    ]);
  });
  const owner = environment.authenticatedContext(uid, { app_role: "student" }).firestore();
  await assertSucceeds(getDoc(doc(owner, "wallets", uid)));
  await assertFails(updateDoc(doc(owner, "wallets", uid), { availableBalance: 1000, walletVersion: 42 }));
  for (const name of collections) {
    const ref = doc(owner, name, uid);
    await assertFails(getDoc(ref));
    await assertFails(setDoc(ref, { userId: uid }));
  }
});

test(
  "wallet activity rules enforce owner-scoped reads and deny client writes",
  { skip: !emulatorAvailable },
  async (context) => {
    const rules = fs.readFileSync(
      path.join(__dirname, "..", "..", "firestore.rules"),
      "utf8"
    );
    const environment = await initializeTestEnvironment({
      projectId: process.env.GCLOUD_PROJECT ?? "demo-uniride-wallet-activity",
      firestore: { rules },
    });
    context.after(() => environment.cleanup());

    await environment.withSecurityRulesDisabled(async (adminContext) => {
      const firestore = adminContext.firestore();
      await Promise.all([
        setDoc(doc(firestore, "wallet_transactions", "payment_driver_1"), {
          activityOwnerId: "driver_1",
          toUserId: "driver_1",
          source: "driver_permanent_qr",
          type: "permanent_qr_payment",
          createdAt: new Date("2026-10-06T10:00:00.000Z"),
        }),
        setDoc(doc(firestore, "wallet_transactions", "deposit_driver_1"), {
          activityOwnerId: "driver_1",
          userId: "driver_1",
          type: "deposit",
          createdAt: new Date("2026-10-06T09:00:00.000Z"),
        }),
        setDoc(doc(firestore, "wallet_transactions", "payment_driver_2"), {
          activityOwnerId: "driver_2",
          toUserId: "driver_2",
          source: "driver_permanent_qr",
          type: "permanent_qr_payment",
          createdAt: new Date("2026-10-06T08:00:00.000Z"),
        }),
      ]);
    });

    const driverOne = environment
      .authenticatedContext("driver_1")
      .firestore();
    const driverTwo = environment
      .authenticatedContext("driver_2")
      .firestore();
    const signedOut = environment.unauthenticatedContext().firestore();
    const transactions = collection(driverOne, "wallet_transactions");

    await assertSucceeds(
      getDocs(
        query(
          transactions,
          where("activityOwnerId", "==", "driver_1"),
          orderBy("createdAt", "desc"),
          orderBy("__name__", "desc"),
          limit(6)
        )
      )
    );
    await assertFails(
      getDocs(
        query(
          collection(driverTwo, "wallet_transactions"),
          where("activityOwnerId", "==", "driver_1"),
          orderBy("createdAt", "desc"),
          orderBy("__name__", "desc"),
          limit(6)
        )
      )
    );
    await assertFails(
      getDocs(
        query(
          collection(signedOut, "wallet_transactions"),
          where("activityOwnerId", "==", "driver_1"),
          orderBy("createdAt", "desc"),
          orderBy("__name__", "desc"),
          limit(6)
        )
      )
    );
    await assertFails(getDocs(transactions));
    await assertFails(
      getDoc(doc(driverOne, "wallet_transactions", "payment_driver_2"))
    );

    // Existing clients remain authorized through the original ownership
    // fields during the supported rollback window.
    await assertSucceeds(
      getDocs(
        query(
          transactions,
          where("toUserId", "==", "driver_1"),
          where("source", "==", "driver_permanent_qr"),
          orderBy("createdAt", "desc"),
          limit(6)
        )
      )
    );
    await assertSucceeds(
      getDocs(
        query(
          transactions,
          where("userId", "==", "driver_1"),
          where("type", "==", "deposit"),
          orderBy("createdAt", "desc"),
          limit(6)
        )
      )
    );
    await assertFails(
      setDoc(doc(driverOne, "wallet_transactions", "client_write"), {
        activityOwnerId: "driver_1",
        type: "deposit",
        createdAt: new Date(),
      })
    );
  }
);

test(
  "permanent funding operational and financial collections are server-only",
  { skip: !emulatorAvailable },
  async (context) => {
    const rules = fs.readFileSync(
      path.join(__dirname, "..", "..", "firestore.rules"),
      "utf8"
    );
    const environment = await initializeTestEnvironment({
      projectId: process.env.GCLOUD_PROJECT ?? "demo-uniride-permanent-funding",
      firestore: { rules },
    });
    context.after(() => environment.cleanup());
    const names = [
      "permanent_funding_accounts",
      "permanent_funding_identity_claims",
      "permanent_funding_customer_index",
      "permanent_funding_virtual_account_index",
      "permanent_funding_reference_index",
      "permanent_funding_webhook_events",
      "permanent_funding_deposits",
      "permanent_funding_remainders",
      "permanent_funding_limit_counters",
      "permanent_funding_audit",
      "permanent_funding_runtime",
      "permanent_funding_provider_rate_limits",
    ];
    await environment.withSecurityRulesDisabled(async (adminContext) => {
      await Promise.all(
        names.map((name) =>
          setDoc(doc(adminContext.firestore(), name, "student_1"), {
            uid: "student_1",
          })
        )
      );
    });
    const student = environment.authenticatedContext("student_1").firestore();
    for (const name of names) {
      await assertFails(getDoc(doc(student, name, "student_1")));
      await assertFails(setDoc(doc(student, name, "client_write"), { uid: "student_1" }));
    }
  }
);

test(
  "phone auth internals are server-only and verified profile phones are immutable",
  { skip: !emulatorAvailable },
  async (context) => {
    const rules = fs.readFileSync(
      path.join(__dirname, "..", "..", "firestore.rules"),
      "utf8"
    );
    const environment = await initializeTestEnvironment({
      projectId: process.env.GCLOUD_PROJECT ?? "demo-uniride-driver-registration",
      firestore: { rules },
    });
    context.after(() => environment.cleanup());

    await environment.withSecurityRulesDisabled(async (adminContext) => {
      const firestore = adminContext.firestore();
      await Promise.all([
        setDoc(doc(firestore, "users", "driver_1"), {
          name: "Driver One",
          phone: "+2348000000000",
          role: "rider",
          plateNumber: "abc-123",
          deleted: false,
          createdAt: new Date(),
        }),
        setDoc(doc(firestore, "users", "student_1"), {
          name: "Student One",
          phone: "+2348111111111",
          role: "student",
          deleted: false,
          createdAt: new Date(),
        }),
        setDoc(doc(firestore, "driver_identity_reservations", "phone:test"), {
          type: "phone",
          ownerUid: "driver_1",
          active: true,
        }),
        setDoc(doc(firestore, "driver_registration_operations", "driver_1"), {
          uid: "driver_1",
          status: "active",
        }),
        setDoc(doc(firestore, "driver_auth_identities", "driver_1"), {
          uid: "driver_1",
          identityType: "phone",
        }),
        setDoc(doc(firestore, "driver_auth_signup_attempts", "attempt_1"), {
          state: "prepared",
        }),
        setDoc(doc(firestore, "driver_auth_rate_limits", "limit_1"), {
          count: 1,
        }),
        setDoc(doc(firestore, "driver_auth_cancellations", "driver_1"), {
          state: "deletion_pending",
        }),
        setDoc(doc(firestore, "student_registration_operations", "student_1"), {
          uid: "student_1",
          status: "active",
        }),
        setDoc(doc(firestore, "student_auth_identities", "student_1"), {
          uid: "student_1",
          identityType: "phone",
        }),
        setDoc(doc(firestore, "student_auth_signup_attempts", "attempt_2"), {
          state: "prepared",
        }),
        setDoc(doc(firestore, "student_auth_cancellations", "student_1"), {
          state: "deletion_pending",
        }),
        setDoc(doc(firestore, "account_phone_reservations", "phone_hash"), {
          ownerUid: "student_1",
          role: "student",
          active: true,
        }),
        setDoc(doc(firestore, "account_phone_auth_rate_limits", "limit_2"), {
          count: 1,
        }),
      ]);
    });

    const driver = environment.authenticatedContext("driver_1", {
      app_role: "rider",
    }).firestore();
    const student = environment.authenticatedContext("student_1", {
      app_role: "student",
    }).firestore();
    const phoneStudent = environment.authenticatedContext("student_1", {
      app_role: "student",
      email: "student-v1-opaque@demo-uniride.firebaseapp.com",
      firebase: { sign_in_provider: "phone" },
    }).firestore();
    const passwordStudent = environment.authenticatedContext("student_1", {
      app_role: "student",
      email: "student-v1-opaque@demo-uniride.firebaseapp.com",
      firebase: { sign_in_provider: "password" },
    }).firestore();
    await assertFails(
      updateDoc(doc(driver, "users", "driver_1"), {
        phone: "+2348111111111",
      })
    );
    await assertSucceeds(
      updateDoc(doc(driver, "users", "driver_1"), {
        plateNumber: "new-Plate-9",
      })
    );
    await assertSucceeds(
      updateDoc(doc(student, "users", "student_1"), {
        phone: "+2348222222222",
      })
    );
    await assertFails(getDoc(doc(phoneStudent, "users", "student_1")));
    await assertSucceeds(getDoc(doc(passwordStudent, "users", "student_1")));
    await assertFails(
      updateDoc(doc(passwordStudent, "users", "student_1"), {
        phone: "+2348333333333",
      })
    );
    await assertFails(
      getDoc(doc(driver, "driver_identity_reservations", "phone:test"))
    );
    await assertFails(
      setDoc(doc(driver, "driver_identity_reservations", "phone:other"), {
        type: "phone",
        ownerUid: "driver_1",
        active: true,
      })
    );
    await assertFails(
      getDoc(doc(driver, "driver_registration_operations", "driver_1"))
    );
    for (const [collectionName, documentId] of [
      ["driver_auth_identities", "driver_1"],
      ["driver_auth_signup_attempts", "attempt_1"],
      ["driver_auth_rate_limits", "limit_1"],
      ["driver_auth_cancellations", "driver_1"],
      ["student_registration_operations", "student_1"],
      ["student_auth_identities", "student_1"],
      ["student_auth_signup_attempts", "attempt_2"],
      ["student_auth_cancellations", "student_1"],
      ["account_phone_reservations", "phone_hash"],
      ["account_phone_auth_rate_limits", "limit_2"],
    ]) {
      await assertFails(getDoc(doc(driver, collectionName, documentId)));
      await assertFails(
        setDoc(doc(driver, collectionName, `${documentId}_write`), { test: true })
      );
    }
  }
);

test(
  "funding intents, webhook inbox rows, and provider claims are server-only",
  { skip: !emulatorAvailable },
  async (context) => {
    const rules = fs.readFileSync(
      path.join(__dirname, "..", "..", "firestore.rules"),
      "utf8"
    );
    const environment = await initializeTestEnvironment({
      projectId: process.env.GCLOUD_PROJECT ?? "demo-uniride-funding-rules",
      firestore: { rules },
    });
    context.after(() => environment.cleanup());

    await environment.withSecurityRulesDisabled(async (adminContext) => {
      const firestore = adminContext.firestore();
      await Promise.all([
        setDoc(doc(firestore, "funding_intents", "fund_1"), {
          userId: "student_1",
          status: "AWAITING_PAYMENT",
        }),
        setDoc(doc(firestore, "provider_webhook_events", "event_1"), {
          state: "pending",
        }),
        setDoc(doc(firestore, "deposit_provider_transaction_claims", "991001"), {
          userId: "student_1",
        }),
        setDoc(doc(firestore, "funding_review_audit", "audit_1"), {
          userId: "student_1",
          action: "RESOLVE_NO_PAYMENT",
        }),
        setDoc(doc(firestore, "funding_notification_outbox", "notice_1"), {
          userId: "student_1",
          state: "pending",
        }),
      ]);
    });

    const student = environment.authenticatedContext("student_1", {
      app_role: "student",
    }).firestore();
    for (const [collectionName, documentId] of [
      ["funding_intents", "fund_1"],
      ["provider_webhook_events", "event_1"],
      ["deposit_provider_transaction_claims", "991001"],
      ["funding_review_audit", "audit_1"],
      ["funding_notification_outbox", "notice_1"],
    ]) {
      await assertFails(getDoc(doc(student, collectionName, documentId)));
      await assertFails(
        setDoc(doc(student, collectionName, `${documentId}_client_write`), {
          userId: "student_1",
        })
      );
    }
  }
);
