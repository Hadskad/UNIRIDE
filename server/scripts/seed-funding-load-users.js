const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function required(value, name) {
  const normalized = `${value ?? ""}`.trim();
  if (!normalized) throw new Error(`${name} is required.`);
  return normalized;
}

function runIdFromEnv(env = process.env) {
  const value = required(env.LOAD_TEST_RUN_ID, "LOAD_TEST_RUN_ID").toLowerCase();
  if (!/^[a-z0-9]{1,20}$/.test(value)) {
    throw new Error("LOAD_TEST_RUN_ID must contain 1-20 lowercase letters or numbers.");
  }
  return value;
}

function userCountFromEnv(env = process.env) {
  const parsed = Number(env.LOAD_TEST_USER_COUNT ?? 250);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5000) {
    throw new Error("LOAD_TEST_USER_COUNT must be between 1 and 5000.");
  }
  return parsed;
}

function assertLoadTestEnvironment(env = process.env) {
  if (`${env.LOAD_TEST_TARGET_ENV ?? ""}`.trim().toLowerCase() !== "staging") {
    throw new Error("User seeding requires LOAD_TEST_TARGET_ENV=staging.");
  }
  const projectId = required(
    env.GCLOUD_PROJECT ?? env.GOOGLE_CLOUD_PROJECT,
    "GCLOUD_PROJECT"
  );
  if (required(env.LOAD_TEST_CONFIRM_PROJECT, "LOAD_TEST_CONFIRM_PROJECT") !== projectId) {
    throw new Error("LOAD_TEST_CONFIRM_PROJECT must exactly match GCLOUD_PROJECT.");
  }
  return projectId;
}

async function mapWithConcurrency(values, concurrency, callback) {
  let cursor = 0;
  const results = new Array(values.length);
  const workers = Array.from(
    { length: Math.min(concurrency, values.length) },
    async () => {
      while (cursor < values.length) {
        const index = cursor++;
        results[index] = await callback(values[index], index);
      }
    }
  );
  await Promise.all(workers);
  return results;
}

async function main() {
  const projectId = assertLoadTestEnvironment();
  const runId = runIdFromEnv();
  const count = userCountFromEnv();
  const password =
    `${process.env.LOAD_TEST_USER_PASSWORD ?? ""}`.trim() ||
    `Lt!${crypto.randomBytes(18).toString("base64url")}`;
  if (password.length < 12) {
    throw new Error("LOAD_TEST_USER_PASSWORD must contain at least 12 characters.");
  }

  // Load Firebase only after every staging-environment guard has passed.
  const firebase = require("../firebase");
  const auth = firebase.auth();
  const firestore = firebase.firestore();
  const indexes = Array.from({ length: count }, (_, index) => index + 1);
  const users = await mapWithConcurrency(indexes, 10, async (number) => {
    const suffix = number.toString().padStart(5, "0");
    const uid = `loadtest_${runId}_${suffix}`;
    const email = `digicamp.loadtest+${runId}.${suffix}@example.com`;
    let record;
    try {
      record = await auth.getUser(uid);
      if (record.email !== email) {
        throw new Error(`Existing load-test user ${uid} has an unexpected email.`);
      }
      record = await auth.updateUser(uid, {
        password,
        emailVerified: true,
        disabled: false,
      });
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
      record = await auth.createUser({
        uid,
        email,
        password,
        emailVerified: true,
        displayName: `Load Test Student ${suffix}`,
      });
    }
    await auth.setCustomUserClaims(uid, {
      ...(record.customClaims ?? {}),
      app_role: "student",
      load_test: true,
      load_test_run_id: runId,
    });
    await firestore.collection("users").doc(uid).set(
      {
        uid,
        email,
        name: `Load Test Student ${suffix}`,
        role: "student",
        loadTestRunId: runId,
        updatedAt: new Date(),
      },
      { merge: true }
    );
    return { uid, email, password };
  });

  const outputPath = path.resolve(
    process.env.LOAD_TEST_USERS_FILE ??
      path.join(__dirname, "..", "..", "load-tests", ".secrets", `${runId}-users.json`)
  );
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(
    outputPath,
    JSON.stringify(
      {
        schemaVersion: 1,
        projectId,
        runId,
        createdAt: new Date().toISOString(),
        users,
      },
      null,
      2
    ),
    { encoding: "utf8", mode: 0o600 }
  );
  process.stdout.write(
    `Seeded ${users.length} isolated load-test users for ${projectId}.\n` +
      `Credential manifest: ${outputPath}\n`
  );
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  assertLoadTestEnvironment,
  mapWithConcurrency,
  runIdFromEnv,
  userCountFromEnv,
};
