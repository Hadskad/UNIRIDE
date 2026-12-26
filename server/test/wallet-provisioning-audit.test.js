const test = require("node:test");
const assert = require("node:assert/strict");

const {
  classifyWalletProvisioningCandidate,
} = require("../scripts/audit-wallet-provisioning");

test("wallet provisioning backfill accepts only clean active Student profiles", () => {
  assert.deepEqual(
    classifyWalletProvisioningCandidate({
      userExists: true,
      profile: { role: "student", deleted: false },
      walletExists: false,
    }),
    { status: "eligible", reasons: [] },
  );
});

test("wallet provisioning backfill routes financial history to review", () => {
  assert.deepEqual(
    classifyWalletProvisioningCandidate({
      userExists: true,
      profile: { role: "student", deleted: false },
      walletExists: false,
      evidenceLabels: ["permanent_funding_account", "wallet_transaction_user"],
    }),
    {
      status: "review_required",
      reasons: [
        "financial_evidence:permanent_funding_account",
        "financial_evidence:wallet_transaction_user",
      ],
    },
  );
});

test("wallet provisioning backfill never repairs deleted or Driver profiles", () => {
  assert.deepEqual(
    classifyWalletProvisioningCandidate({
      userExists: true,
      profile: { role: "student", deleted: true },
      walletExists: false,
    }),
    { status: "review_required", reasons: ["profile_deleted"] },
  );
  assert.deepEqual(
    classifyWalletProvisioningCandidate({
      userExists: true,
      profile: { role: "rider", deleted: false },
      walletExists: false,
    }),
    { status: "review_required", reasons: ["role_not_student"] },
  );
});
