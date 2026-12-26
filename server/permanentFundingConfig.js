const { MAX_WHOLE_NAIRA } = require("./money");
const DEFAULT_PER_TRANSACTION_LIMIT_NAIRA = 20_000;
const DEFAULT_PROVIDER_REQUESTS_PER_MINUTE = 400;
const DEFAULT_PROVISIONING_FOREGROUND_DEADLINE_MS = 25_000;
const DEFAULT_PROVISIONING_RESUME_AFTER_MS = 90_000;
const DEFAULT_PROVISIONING_RECONCILIATION_DEADLINE_MS = 5 * 60_000;
const DEFAULT_ACTIVATION_PROVIDER_TIMEOUT_MS = 8_000;
const DEFAULT_ACTIVATION_REQUEST_BUDGET_MS = 20_000;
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
  const requestedForegroundDeadlineMs =
    readPositiveInteger(env.PFA_PROVISIONING_FOREGROUND_DEADLINE_MS) ??
    DEFAULT_PROVISIONING_FOREGROUND_DEADLINE_MS;
  const requestedReconciliationDeadlineMs =
    readPositiveInteger(env.PFA_PROVISIONING_RECONCILIATION_DEADLINE_MS) ??
    DEFAULT_PROVISIONING_RECONCILIATION_DEADLINE_MS;
  const requestedResumeAfterMs =
    readPositiveInteger(env.PFA_PROVISIONING_RESUME_AFTER_MS) ??
    DEFAULT_PROVISIONING_RESUME_AFTER_MS;
  const requestedProviderTimeoutMs =
    readPositiveInteger(env.PFA_ACTIVATION_PROVIDER_TIMEOUT_MS) ??
    DEFAULT_ACTIVATION_PROVIDER_TIMEOUT_MS;
  const requestedActivationBudgetMs =
    readPositiveInteger(env.PFA_ACTIVATION_REQUEST_BUDGET_MS) ??
    DEFAULT_ACTIVATION_REQUEST_BUDGET_MS;
  const provisioningTimingReady =
    requestedProviderTimeoutMs >= 1_000 &&
    requestedProviderTimeoutMs <= requestedActivationBudgetMs &&
    requestedActivationBudgetMs >= 5_000 &&
    requestedActivationBudgetMs <= 20_000 &&
    requestedForegroundDeadlineMs >= requestedActivationBudgetMs + 5_000 &&
    requestedForegroundDeadlineMs <= 120_000 &&
    requestedResumeAfterMs >= requestedForegroundDeadlineMs &&
    requestedResumeAfterMs <= requestedReconciliationDeadlineMs &&
    requestedReconciliationDeadlineMs >= requestedForegroundDeadlineMs &&
    requestedReconciliationDeadlineMs <= 15 * 60_000;

  return {
    requestedActivationEnabled,
    activationEnabled:
      requestedActivationEnabled && limitsReady && identityClaimsReady &&
      provisioningTimingReady,
    limitsReady,
    releaseEnv,
    identityKeyring,
    identityClaimsReady,
    identityConfigErrorCode,
    provisioningTimingReady,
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
    provisioningForegroundDeadlineMs: provisioningTimingReady
      ? requestedForegroundDeadlineMs
      : DEFAULT_PROVISIONING_FOREGROUND_DEADLINE_MS,
    provisioningReconciliationDeadlineMs: provisioningTimingReady
      ? requestedReconciliationDeadlineMs
      : DEFAULT_PROVISIONING_RECONCILIATION_DEADLINE_MS,
    provisioningResumeAfterMs: provisioningTimingReady
      ? requestedResumeAfterMs
      : DEFAULT_PROVISIONING_RESUME_AFTER_MS,
    activationProviderTimeoutMs: provisioningTimingReady
      ? requestedProviderTimeoutMs
      : DEFAULT_ACTIVATION_PROVIDER_TIMEOUT_MS,
    activationRequestBudgetMs: provisioningTimingReady
      ? requestedActivationBudgetMs
      : DEFAULT_ACTIVATION_REQUEST_BUDGET_MS,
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
  DEFAULT_PROVISIONING_FOREGROUND_DEADLINE_MS,
  DEFAULT_PROVISIONING_RESUME_AFTER_MS,
  DEFAULT_PROVISIONING_RECONCILIATION_DEADLINE_MS,
  DEFAULT_ACTIVATION_PROVIDER_TIMEOUT_MS,
  DEFAULT_ACTIVATION_REQUEST_BUDGET_MS,
  permanentFundingConfig,
  readBoolean,
  readPositiveInteger,
};
