const test = require("node:test");
const assert = require("node:assert/strict");

const {
  issueReason,
} = require("../scripts/audit-permanent-funding-identity-claims");

function document(id, data) {
  return { id, data: () => data };
}

test("identity claim audit accepts active and in-flight bindings", () => {
  const activeClaim = document("a".repeat(64), {
    uid: "student_1",
    state: "active",
    accountVersion: 2,
    accountReference: "PFA-active",
  });
  const activeAccount = document("student_1", {
    uid: "student_1",
    state: "SUSPENDED",
    identityClaimId: activeClaim.id,
    accountVersion: 2,
    reference: "PFA-active",
  });
  assert.equal(issueReason(activeClaim, activeAccount), null);

  const reservedClaim = document("b".repeat(64), {
    uid: "student_2",
    state: "reserved",
    accountVersion: 1,
    accountReference: "PFA-pending",
  });
  const pendingAccount = document("student_2", {
    uid: "student_2",
    state: "RECONCILING_CREATE",
    identityClaimId: reservedClaim.id,
    accountVersion: 1,
    reference: "PFA-pending",
  });
  assert.equal(issueReason(reservedClaim, pendingAccount), null);
  for (const state of ["PROVISIONING_REVIEW", "RETRY_REQUIRED"]) {
    assert.equal(
      issueReason(reservedClaim, document("student_2", {
        ...pendingAccount.data(),
        state,
      })),
      null
    );
  }
});

test("identity claim audit classifies broken bindings without emitting fingerprints", () => {
  const claim = document("c".repeat(64), {
    uid: "student_1",
    state: "active",
    accountVersion: 2,
    accountReference: "PFA-active",
  });
  const account = document("student_1", {
    uid: "student_1",
    state: "ACTIVE",
    identityClaimId: "d".repeat(64),
    accountVersion: 2,
    reference: "PFA-active",
  });
  assert.equal(issueReason(claim, null), "account_missing");
  assert.equal(issueReason(claim, account), "account_claim_mismatch");
});
