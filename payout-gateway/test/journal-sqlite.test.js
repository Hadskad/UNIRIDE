const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createSqliteGatewayJournal } = require("../journal");

test("SQLite payout journal persists idempotency and nonce claims across restarts", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "uniride-payout-journal-"));
  const databasePath = path.join(directory, "journal.sqlite");
  const hmacSecret = Buffer.alloc(32, 19).toString("base64");
  const idempotencyKey = "UNIRIDEWDIDEMPOTENCY123456";
  const metadata = {
    withdrawalId: "wd_12345678",
    attemptId: "wd_12345678_attempt_1",
    providerReference: "UNIRIDEWDREFERENCE123",
  };
  const payload = {
    ...metadata,
    accountNumber: "0123456789",
    amountNaira: 500,
  };
  const response = {
    id: "transfer_1",
    reference: metadata.providerReference,
    status: "NEW",
    amount: 500,
    currency: "NGN",
  };

  try {
    const first = createSqliteGatewayJournal({ path: databasePath, hmacSecret });
    const payloadDigest = first.payloadDigest(payload);
    assert.deepEqual(
      first.beginOperation({ idempotencyKey, payloadDigest, metadata, nowMs: 1_000_000 }),
      { action: "execute", state: "received" }
    );
    assert.equal(first.claimNonce("v1:nonce_1", 1_000_000), true);
    first.completeOperation({ idempotencyKey, response, nowMs: 1_000_100 });
    first.close();

    const second = createSqliteGatewayJournal({ path: databasePath, hmacSecret });
    assert.deepEqual(
      second.beginOperation({ idempotencyKey, payloadDigest, metadata, nowMs: 1_000_200 }),
      { action: "completed", response }
    );
    assert.equal(second.claimNonce("v1:nonce_1", 1_000_200), false);
    assert.deepEqual(
      second.beginOperation({
        idempotencyKey,
        payloadDigest: second.payloadDigest({ ...payload, amountNaira: 501 }),
        metadata,
        nowMs: 1_000_200,
      }),
      { action: "conflict" }
    );
    assert.equal(second.healthCheck(1_000_300), true);
    const interruptedKey = "UNIRIDEWDIDEMPOTENCY654321";
    assert.deepEqual(second.beginOperation({
      idempotencyKey: interruptedKey, payloadDigest, metadata, nowMs: 1_000_300,
    }), { action: "execute", state: "received" });
    second.close();

    const recovered = createSqliteGatewayJournal({ path: databasePath, hmacSecret });
    try {
      assert.deepEqual(recovered.beginOperation({
        idempotencyKey: interruptedKey, payloadDigest, metadata, nowMs: 1_061_000,
      }), { action: "unresolved" });
      const recovery = recovered.claimOperationRecovery({
        idempotencyKey: interruptedKey,
        payloadDigest,
        metadata,
        claimToken: "claim_1",
        nowMs: 1_061_000,
      });
      assert.equal(recovery.action, "recover");
      assert.equal(recovery.operation.recoveryCount, 1);
      assert.deepEqual(recovered.claimOperationRecovery({
        idempotencyKey: interruptedKey,
        payloadDigest,
        metadata,
        claimToken: "claim_2",
        nowMs: 1_061_001,
      }), { action: "pending", leaseUntil: 1_121_000 });
      assert.throws(
        () => recovered.completeOperation({
          idempotencyKey: interruptedKey,
          response,
          nowMs: 1_061_002,
          recoveryClaimToken: "claim_2",
        }),
        /not journaled/
      );
      recovered.completeOperation({
        idempotencyKey: interruptedKey,
        response,
        nowMs: 1_061_003,
        recoveryClaimToken: "claim_1",
      });
      assert.deepEqual(recovered.getOperation(interruptedKey).response, response);
      // Late work from the original request cannot replace terminal recovery
      // evidence. An identical completion is idempotent; failures and
      // conflicting completions leave the recovered row untouched.
      recovered.completeOperation({
        idempotencyKey: interruptedKey,
        response,
        nowMs: 1_061_004,
      });
      recovered.failOperation({
        idempotencyKey: interruptedKey,
        error: { code: "LATE_FAILURE" },
        rejected: true,
        nowMs: 1_061_005,
      });
      assert.throws(
        () => recovered.completeOperation({
          idempotencyKey: interruptedKey,
          response: { ...response, id: "transfer_conflict" },
          nowMs: 1_061_006,
        }),
        /not journaled/
      );
      assert.equal(recovered.getOperation(interruptedKey).state, "completed");
      assert.deepEqual(recovered.getOperation(interruptedKey).response, response);
    } finally {
      recovered.close();
    }

    const databaseBytes = fs.readFileSync(databasePath);
    assert.equal(databaseBytes.includes(Buffer.from(payload.accountNumber)), false);
    assert.equal(databaseBytes.includes(Buffer.from(hmacSecret)), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
