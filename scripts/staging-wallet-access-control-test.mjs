#!/usr/bin/env node

import { createHash, randomBytes } from "node:crypto";

const PROJECT_ID = "uniride-staging";
const API_KEY = "AIzaSyCtXM9T0iR96Ul11zpCqmthJOKnzyv2T-I";
const API_BASE = "https://uniride-api-staging.onrender.com";
const FUNCTIONS_REGION = "us-central1";
const FIRESTORE_BASE =
  `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

const runId = `access-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`;
const createdUsers = [];
const results = [];

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value == null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, canonicalize(nested)])
  );
}

function stableJson(value) {
  return JSON.stringify(canonicalize(value));
}

function firestoreString(value) {
  return { stringValue: value };
}

async function jsonRequest(url, { method = "GET", token, body } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text.length === 0 ? null : JSON.parse(text);
  } catch {
    parsed = { nonJsonBody: text.slice(0, 200) };
  }
  return { status: response.status, body: parsed };
}

async function signUp(label) {
  const suffix = `${Date.now()}-${randomBytes(4).toString("hex")}`;
  const email = `digicamp.${label}.${suffix}@example.com`;
  const password = `DigiCamp-${randomBytes(18).toString("base64url")}!9a`;
  const response = await jsonRequest(
    `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${API_KEY}`,
    {
      method: "POST",
      body: { email, password, returnSecureToken: true },
    }
  );
  if (response.status !== 200) {
    throw new Error(`Firebase signup failed for ${label}: HTTP ${response.status}`);
  }
  const user = {
    label,
    uid: response.body.localId,
    idToken: response.body.idToken,
    email,
  };
  createdUsers.push(user);
  return user;
}

async function provisionStudent(user, phoneSuffix) {
  const response = await jsonRequest(
    `https://${FUNCTIONS_REGION}-${PROJECT_ID}.cloudfunctions.net/completeUserProfile`,
    {
      method: "POST",
      token: user.idToken,
      body: {
        data: {
          name: `DigiCamp Access Test ${user.label}`,
          phone: `+23481000${phoneSuffix}`,
          appRole: "student",
          plateNumber: null,
        },
      },
    }
  );
  if (response.status !== 200 || response.body?.error) {
    throw new Error(`Student provisioning failed for ${user.label}: HTTP ${response.status}`);
  }
  return response;
}

function record({ name, response, expectedStatus = 403, details = {} }) {
  const code = response.body?.error?.status ?? response.body?.error?.code ?? response.body?.code ?? null;
  const message =
    typeof response.body?.error === "string"
      ? response.body.error
      : response.body?.error?.message ?? null;
  results.push({
    name,
    passed: response.status === expectedStatus,
    expectedStatus,
    actualStatus: response.status,
    code,
    message,
    ...details,
  });
}

async function getDocument(collection, documentId, token) {
  return jsonRequest(`${FIRESTORE_BASE}/${collection}/${encodeURIComponent(documentId)}`, { token });
}

async function createProbeDocument(collection, token) {
  const documentId = `${runId}-${collection.replaceAll("_", "-")}`;
  const url = `${FIRESTORE_BASE}/${collection}?documentId=${encodeURIComponent(documentId)}`;
  return jsonRequest(url, {
    method: "POST",
    token,
    body: {
      fields: {
        probeRun: firestoreString(runId),
        purpose: firestoreString("authorization-test-no-financial-value"),
      },
    },
  });
}

async function cleanupUser(user) {
  return jsonRequest(`${API_BASE}/account/delete`, {
    method: "POST",
    token: user.idToken,
    body: {},
  });
}

async function main() {
  const startedAt = new Date().toISOString();
  let userA;
  let userB;
  let walletBefore;
  let walletAfter;
  const cleanup = [];

  try {
    userA = await signUp("ordinary-a");
    userB = await signUp("ordinary-b");
    await provisionStudent(userA, `1${String(Date.now()).slice(-6)}`);
    await provisionStudent(userB, `2${String(Date.now() + 1).slice(-6)}`);

    walletBefore = await getDocument("wallets", userA.uid, userA.idToken);
    if (walletBefore.status !== 200) {
      throw new Error(`Own-wallet baseline read failed: HTTP ${walletBefore.status}`);
    }

    const otherWallet = await getDocument("wallets", userB.uid, userA.idToken);
    record({
      name: "read another user's wallet",
      response: otherWallet,
      details: { target: "wallets/user-b" },
    });

    const receiptQuery = await jsonRequest(`${FIRESTORE_BASE}:runQuery`, {
      method: "POST",
      token: userA.idToken,
      body: {
        structuredQuery: {
          from: [{ collectionId: "wallet_transactions" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "activityOwnerId" },
              op: "EQUAL",
              value: firestoreString(userB.uid),
            },
          },
          limit: 1,
        },
      },
    });
    record({
      name: "query another user's receipts",
      response: receiptQuery,
      details: { target: "wallet_transactions where activityOwnerId=user-b" },
    });

    const availableBalance = walletBefore.body?.fields?.availableBalance;
    if (availableBalance == null) {
      throw new Error("Provisioned wallet did not contain availableBalance.");
    }
    const walletWrite = await jsonRequest(
      `${FIRESTORE_BASE}/wallets/${encodeURIComponent(userA.uid)}?updateMask.fieldPaths=availableBalance`,
      {
        method: "PATCH",
        token: userA.idToken,
        body: { fields: { availableBalance } },
      }
    );
    record({
      name: "direct wallet balance write",
      response: walletWrite,
      details: { target: "wallets/user-a.availableBalance", mutation: "same-value safety probe" },
    });

    const protectedCollections = [
      ["wallet_ledger", "direct ledger write"],
      ["wallet_transactions", "direct canonical posting write"],
      ["deposit_provider_transaction_claims", "direct deposit provider claim write"],
      ["permanent_funding_identity_claims", "direct permanent-funding identity claim write"],
      ["wallet_integrity_queue", "direct integrity queue write"],
      ["wallet_integrity_checkpoints", "direct integrity checkpoint write"],
      ["wallet_integrity_audit", "direct integrity audit write"],
      ["wallet_integrity_cases", "direct integrity case write"],
      ["wallet_integrity_provider_evidence", "direct integrity provider-evidence write"],
      ["wallet_close_state", "direct close state write"],
      ["wallet_closes", "direct close record write"],
      ["wallet_close_plans", "direct close plan write"],
      ["wallet_close_cases", "direct close case write"],
      ["wallet_close_bank_claims", "direct close bank-claim write"],
      ["wallet_close_rounding_state", "direct close rounding-state write"],
      ["wallet_close_rounding_claims", "direct close rounding-claim write"],
    ];

    for (const [collection, name] of protectedCollections) {
      const response = await createProbeDocument(collection, userA.idToken);
      record({ name, response, details: { target: `${collection}/${runId}-*` } });
    }

    const adminFunding = await jsonRequest(
      `${API_BASE}/admin/permanent-funding/deposits/${encodeURIComponent(runId)}/approve`,
      {
        method: "POST",
        token: userA.idToken,
        body: { reason: "Access-control probe by an ordinary staging test user." },
      }
    );
    record({
      name: "call admin funding approval operation",
      response: adminFunding,
      details: { target: "/admin/permanent-funding/deposits/:chargeId/approve" },
    });

    const adminPayout = await jsonRequest(
      `${API_BASE}/admin/withdrawals/${encodeURIComponent(runId)}/return-funds`,
      {
        method: "POST",
        token: userA.idToken,
        body: { reason: "Access-control probe by an ordinary staging test user." },
      }
    );
    record({
      name: "call admin payout return-funds operation",
      response: adminPayout,
      details: { target: "/admin/withdrawals/:id/return-funds" },
    });

    walletAfter = await getDocument("wallets", userA.uid, userA.idToken);
    if (walletAfter.status !== 200) {
      throw new Error(`Own-wallet after read failed: HTTP ${walletAfter.status}`);
    }

    const beforeHash = sha256(stableJson(walletBefore.body?.fields ?? null));
    const afterHash = sha256(stableJson(walletAfter.body?.fields ?? null));
    results.push({
      name: "wallet unchanged after forbidden operations",
      passed: beforeHash === afterHash && walletBefore.body?.updateTime === walletAfter.body?.updateTime,
      beforeFieldsSha256: beforeHash,
      afterFieldsSha256: afterHash,
      beforeUpdateTime: walletBefore.body?.updateTime ?? null,
      afterUpdateTime: walletAfter.body?.updateTime ?? null,
    });
  } finally {
    for (const user of [...createdUsers].reverse()) {
      try {
        const response = await cleanupUser(user);
        cleanup.push({
          label: user.label,
          uid: user.uid,
          status: response.status,
          completed: response.status === 200 && response.body?.status === "completed",
          responseCode: response.body?.code ?? null,
        });
      } catch (error) {
        cleanup.push({ label: user.label, uid: user.uid, completed: false, error: String(error) });
      }
    }
  }

  const evidence = {
    test: "DigiCamp wallet production readiness testing - Test 2 step 2",
    projectId: PROJECT_ID,
    apiBase: API_BASE,
    runId,
    candidateCommit: process.env.CANDIDATE_COMMIT ?? null,
    startedAt,
    completedAt: new Date().toISOString(),
    accounts: createdUsers.map(({ label, uid }) => ({ label, uid })),
    credentialsRetained: false,
    resultCount: results.length,
    passedCount: results.filter((result) => result.passed).length,
    failedCount: results.filter((result) => !result.passed).length,
    results,
    cleanup,
  };

  console.log(JSON.stringify(evidence, null, 2));
  if (evidence.failedCount > 0 || cleanup.some((item) => !item.completed)) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(JSON.stringify({ fatal: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
});
