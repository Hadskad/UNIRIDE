const { spawnSync } = require("child_process");
const path = require("path");

const SECRET_NAME = "PAYOUT_GATEWAY_HMAC_KEYS_JSON";

function requireCanonical32ByteBase64(value) {
  const normalized = typeof value === "string" ? value.trim() : "";
  const decoded = Buffer.from(normalized, "base64");
  if (decoded.length !== 32 || decoded.toString("base64") !== normalized) {
    throw new Error("PAYOUT_GATEWAY_HMAC_SECRET must be canonical base64 encoding exactly 32 bytes.");
  }
  return normalized;
}

function buildSecretAssignment(rawSecret) {
  const secret = requireCanonical32ByteBase64(rawSecret);
  return `${SECRET_NAME}=${JSON.stringify({ v1: secret })}`;
}

function defaultFlyctlPath() {
  if (process.env.FLYCTL_PATH) return process.env.FLYCTL_PATH;
  if (process.platform === "win32") {
    return path.join(process.env.USERPROFILE ?? "", ".fly", "bin", "flyctl.exe");
  }
  return "fly";
}

function main() {
  const app = process.env.FLY_APP?.trim() || "digicamp-payout-service";
  const assignment = buildSecretAssignment(process.env.PAYOUT_GATEWAY_HMAC_SECRET);
  const result = spawnSync(
    defaultFlyctlPath(),
    ["secrets", "set", "--app", app, assignment],
    { stdio: "inherit", windowsHide: true }
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { buildSecretAssignment, requireCanonical32ByteBase64 };
