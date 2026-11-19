const { MAX_WHOLE_NAIRA } = require("./money");
const DEFAULT_PER_TRANSACTION_LIMIT_NAIRA = 20_000;
const DEFAULT_PROVIDER_REQUESTS_PER_MINUTE = 400;
const {
  parseIdentityKeyring,
  requireReleaseEnv,
} = require("./permanentFundingIdentity");

function readBoolean(value, fallback = false) {
  if (value == null || `${value}`.trim().length === 0) return fallback;
  const normalized = `${value}`.trim().toLowerCase();
  if (["1", "true", "on", "yes"].includes(normalized)) return true;
  if (["0", "false", "off", "no"].includes(normalized)) return false;
  return fallback;
}

function readPositiveInteger(value, fallback = null) {
  if (value == null || `${value}`.trim().length === 0) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function permanentFundingConfig(env = process.env) {
  const perTransactionLimitNaira =
    readPositiveInteger(env.PFA_AUTO_CREDIT_MAX_NGN, DEFAULT_PER_TRANSACTION_LIMIT_NAIRA);
  const dailyLimitNaira = readPositiveInteger(env.PFA_DAILY_AUTO_CREDIT_MAX_NGN);
  const monthlyLimitNaira = readPositiveInteger(
    env.PFA_MONTHLY_AUTO_CREDIT_MAX_NGN
  );
  const limitsReady =
    perTransactionLimitNaira != null &&
    dailyLimitNaira != null && monthlyLimitNaira <= MAX_WHOLE_NAIRA &&
    monthlyLimitNaira != null &&
    dailyLimitNaira >= perTransactionLimitNaira &&
    monthlyLimitNaira >= dailyLimitNaira;
  const requestedActivationEnabled = readBoolean(
    env.PERMANENT_FUNDING_ACTIVATION_ENABLED,
    false
  );
  let identityKeyring = null;
  let identityConfigErrorCode = null;
  try {
    identityKeyring = parseIdentityKeyring(env.PFA_IDENTITY_HMAC_KEYRING_JSON);
  } catch (error) {
    identityConfigErrorCode = error?.code ?? "PFA_IDENTITY_CONFIG_INVALID";
  }
  let releaseEnv = `${env.RELEASE_ENV ?? ""}`.trim().toLowerCase();
  let releaseEnvReady = false;
  try {
    releaseEnv = requireReleaseEnv(releaseEnv);
    if (env.NODE_ENV === "production" && !["staging", "production"].includes(releaseEnv)) {
      throw new Error("Deployed services require a staging or production identity namespace.");
    }
    releaseEnvReady = true;
  } catch (error) {
    identityConfigErrorCode ??= error?.code ?? "PFA_IDENTITY_CONFIG_INVALID";
  }
  const identityClaimsReady = identityKeyring != null && releaseEnvReady;
  const processingMode = `${env.PERMANENT_FUNDING_PROCESSING_MODE ?? "auto"}`
    .trim()
    .toLowerCase();

  return {
    requestedActivationEnabled,
    activationEnabled:
      requestedActivationEnabled && limitsReady && identityClaimsReady,
    limitsReady,
    releaseEnv,
    identityKeyring,
    identityClaimsReady,
    identityConfigErrorCode,
    processingMode: processingMode === "auto" ? "auto" : "hold_all",
    consentVersion:
      `${env.PERMANENT_FUNDING_CONSENT_VERSION ?? "pfa-privacy-v2"}`.trim() ||
      "pfa-privacy-v2",
    perTransactionLimitNaira,
    dailyLimitNaira,
    monthlyLimitNaira,
    providerRequestsPerMinute: Math.min(
      450,
      readPositiveInteger(env.PFA_PROVIDER_REQUESTS_PER_MINUTE) ??
        DEFAULT_PROVIDER_REQUESTS_PER_MINUTE
    ),
    webhookBatchSize: Math.min(
      100,
      readPositiveInteger(env.PFA_WEBHOOK_BATCH_SIZE) ?? 25
    ),
    provisioningBatchSize: Math.min(
      100,
      readPositiveInteger(env.PFA_PROVISIONING_BATCH_SIZE) ?? 25
    ),
    workerConcurrency: Math.min(
      16,
      readPositiveInteger(env.PFA_WORKER_CONCURRENCY) ?? 4
    ),
    leaseMs: readPositiveInteger(env.PFA_WORKER_LEASE_MS) ?? 60_000,
    reconciliationLagMs:
      readPositiveInteger(env.PFA_RECONCILIATION_LAG_MS) ?? 5 * 60_000,
    reconciliationOverlapMs:
      readPositiveInteger(env.PFA_RECONCILIATION_OVERLAP_MS) ?? 15 * 60_000,
    reconciliationLookbackMs:
      readPositiveInteger(env.PFA_RECONCILIATION_LOOKBACK_MS) ?? 2 * 60 * 60_000,
    reconciliationMaxPages: Math.min(
      20,
      readPositiveInteger(env.PFA_RECONCILIATION_MAX_PAGES) ?? 5
    ),
  };
}

module.exports = {
  DEFAULT_PER_TRANSACTION_LIMIT_NAIRA,
  DEFAULT_PROVIDER_REQUESTS_PER_MINUTE,
  permanentFundingConfig,
  readBoolean,
  readPositiveInteger,
};
