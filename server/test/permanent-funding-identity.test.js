const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createIdentityClaimCandidates,
  parseIdentityKeyring,
  requireIdentityNumber,
} = require("../permanentFundingIdentity");

const key = Buffer.alloc(32, 7).toString("base64");

test("identity fingerprints are deterministic and domain separated", () => {
  const keyring = parseIdentityKeyring(JSON.stringify({ current: "v1", keys: { v1: key } }));
  const input = { keyring, releaseEnv: "production", identityNumber: "01234567890" };
  const bvn = createIdentityClaimCandidates({ ...input, identityType: "bvn" });
  const repeat = createIdentityClaimCandidates({ ...input, identityType: "bvn" });
  const nin = createIdentityClaimCandidates({ ...input, identityType: "nin" });
  const staging = createIdentityClaimCandidates({
    ...input,
    releaseEnv: "staging",
    identityType: "bvn",
  });

  assert.equal(bvn[0].claimId, repeat[0].claimId);
  assert.match(bvn[0].claimId, /^[a-f0-9]{64}$/);
  assert.notEqual(bvn[0].claimId, nin[0].claimId);
  assert.notEqual(bvn[0].claimId, staging[0].claimId);
  assert.doesNotMatch(JSON.stringify(bvn), /01234567890/);
});

test("identity keyrings prefer the current key while retaining legacy candidates", () => {
  const keyring = parseIdentityKeyring(
    JSON.stringify({
      current: "v2",
      keys: {
        v1: Buffer.alloc(32, 1).toString("base64"),
        v2: Buffer.alloc(32, 2).toString("base64"),
      },
    })
  );
  const candidates = createIdentityClaimCandidates({
    keyring,
    releaseEnv: "production",
    identityType: "nin",
    identityNumber: "12345678901",
  });
  assert.deepEqual(candidates.map((candidate) => candidate.keyVersion), ["v2", "v1"]);
  assert.equal(candidates[0].current, true);
  assert.equal(candidates[1].current, false);
});

test("identity configuration and identifiers fail closed without exposing values", () => {
  assert.throws(
    () => parseIdentityKeyring(""),
    (error) => error.code === "PFA_IDENTITY_CONFIG_MISSING"
  );
  assert.throws(
    () => parseIdentityKeyring(JSON.stringify({ current: "v1", keys: { v1: Buffer.alloc(32).toString("base64") } })),
    { code: "PFA_IDENTITY_CONFIG_INVALID" }
  );
  assert.throws(
    () => parseIdentityKeyring(JSON.stringify({ current: "v1", keys: { v1: "c2hvcnQ=" } })),
    (error) =>
      error.code === "PFA_IDENTITY_CONFIG_INVALID" &&
      !error.message.includes("c2hvcnQ")
  );
  assert.equal(requireIdentityNumber(" 01234567890 "), "01234567890");
  assert.throws(
    () => requireIdentityNumber("1234-567-890"),
    (error) => error.code === "PFA_IDENTITY_INVALID" && !error.message.includes("1234")
  );
  assert.throws(
    () =>
      createIdentityClaimCandidates({
        keyring: parseIdentityKeyring(
          JSON.stringify({ current: "v1", keys: { v1: key } })
        ),
        releaseEnv: "prodution",
        identityType: "bvn",
        identityNumber: "12345678901",
      }),
    (error) => error.code === "PFA_IDENTITY_CONFIG_INVALID"
  );
});
