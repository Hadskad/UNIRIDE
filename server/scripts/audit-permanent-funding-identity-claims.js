const { FieldPath } = require("firebase-admin/firestore");

const PAGE_SIZE = 500;
const CLAIMS_COLLECTION = "permanent_funding_identity_claims";
const ACCOUNTS_COLLECTION = "permanent_funding_accounts";
const DEFAULT_RESERVED_STALE_MS = 24 * 60 * 60 * 1000;

function toMillis(value) {
  if (value == null) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return null;
}

async function readAll(collection) {
  const documents = [];
  let cursor = null;
  do {
    let query = collection.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor != null) query = query.startAfter(cursor);
    const snapshot = await query.get();
    documents.push(...snapshot.docs);
    cursor = snapshot.size === PAGE_SIZE ? snapshot.docs.at(-1) : null;
  } while (cursor != null);
  return documents;
}

function issueReason(claimDocument, accountDocument) {
  const claim = claimDocument.data() ?? {};
  if (accountDocument == null) return "account_missing";
  const account = accountDocument.data() ?? {};
  if (account.identityClaimId !== claimDocument.id) return "account_claim_mismatch";
  if (account.uid !== claim.uid || accountDocument.id !== claim.uid) {
    return "uid_mismatch";
  }
  if (Number(account.accountVersion ?? 0) !== Number(claim.accountVersion ?? 0)) {
    return "account_version_mismatch";
  }
  if (account.reference !== claim.accountReference) return "reference_mismatch";
  const expectedState = new Set([
    "PROVISIONING_CUSTOMER",
    "PROVISIONING_ACCOUNT",
    "RECONCILING_CREATE",
    "PROVISIONING_REVIEW",
    "RETRY_REQUIRED",
  ]).has(account.state)
    ? "reserved"
    : "active";
  if (claim.state !== expectedState) return "claim_state_mismatch";
  return null;
}

async function auditPermanentFundingIdentityClaims(
  firestore,
  { nowMs = Date.now(), reservedStaleMs = DEFAULT_RESERVED_STALE_MS } = {}
) {
  const [claims, accounts] = await Promise.all([
    readAll(firestore.collection(CLAIMS_COLLECTION)),
    readAll(firestore.collection(ACCOUNTS_COLLECTION)),
  ]);
  const accountsByUid = new Map(accounts.map((document) => [document.id, document]));
  const claimsById = new Map(claims.map((document) => [document.id, document]));
  const reasons = {};
  const addIssue = (reason) => {
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  };

  for (const claim of claims) {
    const reason = issueReason(claim, accountsByUid.get(claim.data()?.uid));
    if (reason != null) addIssue(reason);
    const updatedAtMs = toMillis(claim.data()?.updatedAt);
    if (
      claim.data()?.state === "reserved" &&
      (updatedAtMs == null || nowMs - updatedAtMs > reservedStaleMs)
    ) {
      addIssue("reserved_claim_stale");
    }
  }
  for (const accountDocument of accounts) {
    const account = accountDocument.data() ?? {};
    if (typeof account.identityClaimId !== "string") continue;
    if (!claimsById.has(account.identityClaimId)) addIssue("claim_missing");
  }

  const issueCount = Object.values(reasons).reduce((total, count) => total + count, 0);
  return {
    inspectedClaimCount: claims.length,
    inspectedAccountCount: accounts.length,
    issueCount,
    reasons,
  };
}

async function main() {
  const firebase = require("../firebase");
  const report = await auditPermanentFundingIdentityClaims(firebase.firestore());
  console.log(JSON.stringify(report, null, 2));
  if (report.issueCount > 0) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Permanent funding identity claim audit failed.", {
      code: error?.code ?? "unknown",
    });
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_RESERVED_STALE_MS,
  auditPermanentFundingIdentityClaims,
  issueReason,
};
