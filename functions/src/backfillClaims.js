const { initializeApp, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

const { buildUniRideClaims, normalizeAppRole } = require("./claimModel");

if (getApps().length === 0) {
  initializeApp();
}

function parseArgs(argv) {
  const options = {
    apply: false,
    dryRun: true,
    uid: null,
  };

  for (const arg of argv) {
    if (arg === "--apply") {
      options.apply = true;
      options.dryRun = false;
      continue;
    }
    if (arg.startsWith("--uid=")) {
      options.uid = arg.slice("--uid=".length).trim() || null;
    }
  }

  return options;
}

async function loadCandidateDocs({ uid }) {
  const firestore = getFirestore();
  if (uid != null) {
    const doc = await firestore.collection("users").doc(uid).get();
    return doc.exists ? [doc] : [];
  }

  const snapshot = await firestore.collection("users").get();
  return snapshot.docs;
}

async function backfillClaims(options = {}) {
  const auth = getAuth();
  const candidates = await loadCandidateDocs(options);
  const summary = {
    scanned: 0,
    updated: 0,
    skipped: 0,
    invalid: 0,
    dryRun: options.dryRun !== false,
  };

  for (const doc of candidates) {
    summary.scanned += 1;
    const data = doc.data() ?? {};
    if (data.deleted === true) {
      summary.skipped += 1;
      continue;
    }

    const appRole = normalizeAppRole(data.role);
    if (appRole == null) {
      summary.invalid += 1;
      console.warn(JSON.stringify({ event: "backfill_claims_invalid_role", uid: doc.id, role: data.role }));
      continue;
    }

    const userRecord = await auth.getUser(doc.id);
    const nextClaims = buildUniRideClaims({
      existingClaims: userRecord.customClaims ?? {},
      appRole,
    });
    const currentClaims = userRecord.customClaims ?? {};

    if (
      currentClaims.role === nextClaims.role &&
      currentClaims.app_role === nextClaims.app_role &&
      currentClaims.is_admin === nextClaims.is_admin
    ) {
      summary.skipped += 1;
      continue;
    }

    if (!summary.dryRun) {
      await auth.setCustomUserClaims(doc.id, nextClaims);
    }
    summary.updated += 1;
    console.log(JSON.stringify({
      event: summary.dryRun ? "backfill_claims_preview" : "backfill_claims_updated",
      uid: doc.id,
      appRole,
    }));
  }

  return summary;
}

if (require.main === module) {
  const options = parseArgs(process.argv.slice(2));
  backfillClaims(options)
    .then((summary) => {
      console.log(JSON.stringify({ event: "backfill_claims_complete", ...summary }));
    })
    .catch((error) => {
      console.error(JSON.stringify({
        event: "backfill_claims_failed",
        message: error instanceof Error ? error.message : String(error),
      }));
      process.exit(1);
    });
}

module.exports = {
  backfillClaims,
  parseArgs,
};
