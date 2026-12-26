const STAGING_UPSTREAM_HOST = "uniride-api-staging.onrender.com";

function boundedInteger(value, { name, fallback, minimum, maximum }) {
  const parsed = value == null || value === "" ? fallback : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}.`);
  }
  return parsed;
}

export function loadConfig(environment = process.env) {
  if (environment.FAULT_PROXY_ENV !== "staging") {
    throw new Error('FAULT_PROXY_ENV must be exactly "staging".');
  }

  const upstreamBaseUrl = new URL(
    environment.UPSTREAM_BASE_URL ?? `https://${STAGING_UPSTREAM_HOST}`
  );
  if (
    upstreamBaseUrl.protocol !== "https:" ||
    upstreamBaseUrl.hostname !== STAGING_UPSTREAM_HOST ||
    upstreamBaseUrl.port !== "" ||
    upstreamBaseUrl.username !== "" ||
    upstreamBaseUrl.password !== "" ||
    !["", "/"].includes(upstreamBaseUrl.pathname) ||
    upstreamBaseUrl.search !== "" ||
    upstreamBaseUrl.hash !== ""
  ) {
    throw new Error(
      `UPSTREAM_BASE_URL must be exactly https://${STAGING_UPSTREAM_HOST}.`
    );
  }

  const controlToken = environment.FAULT_PROXY_CONTROL_TOKEN ?? "";
  if (controlToken.length < 32 || controlToken.length > 512) {
    throw new Error("FAULT_PROXY_CONTROL_TOKEN must contain 32 to 512 characters.");
  }

  return {
    environment: "staging",
    upstreamBaseUrl,
    controlToken,
    port: boundedInteger(environment.PORT, {
      name: "PORT",
      fallback: 8080,
      minimum: 1,
      maximum: 65535,
    }),
    requestBodyLimitBytes: boundedInteger(environment.REQUEST_BODY_LIMIT_BYTES, {
      name: "REQUEST_BODY_LIMIT_BYTES",
      fallback: 1_048_576,
      minimum: 16_384,
      maximum: 4_194_304,
    }),
    responseBodyLimitBytes: boundedInteger(environment.RESPONSE_BODY_LIMIT_BYTES, {
      name: "RESPONSE_BODY_LIMIT_BYTES",
      fallback: 1_048_576,
      minimum: 16_384,
      maximum: 4_194_304,
    }),
    upstreamTimeoutMs: boundedInteger(environment.UPSTREAM_TIMEOUT_MS, {
      name: "UPSTREAM_TIMEOUT_MS",
      fallback: 25_000,
      minimum: 1_000,
      maximum: 60_000,
    }),
    statusTimeoutMs: boundedInteger(environment.STATUS_TIMEOUT_MS, {
      name: "STATUS_TIMEOUT_MS",
      fallback: 8_000,
      minimum: 1_000,
      maximum: 15_000,
    }),
    evidenceHistoryLimit: boundedInteger(environment.EVIDENCE_HISTORY_LIMIT, {
      name: "EVIDENCE_HISTORY_LIMIT",
      fallback: 20,
      minimum: 1,
      maximum: 100,
    }),
  };
}

export { STAGING_UPSTREAM_HOST };
