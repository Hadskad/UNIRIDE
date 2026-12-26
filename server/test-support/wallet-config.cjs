const { randomBytes } = require("node:crypto");

process.env.GCLOUD_PROJECT ??= "demo-wallet-tests";
process.env.WALLET_INTEGRITY_KEYRING ??= JSON.stringify({
  activeKeyId: "test", keys: { test: randomBytes(32).toString("base64url") },
});
process.env.WALLET_SPENDING_PAUSED = "false";
