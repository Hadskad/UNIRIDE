import assert from "node:assert/strict";
import test from "node:test";

import { loadConfig } from "../src/config.js";

const TOKEN = "test-control-token-that-is-at-least-32-characters";

function validEnvironment(overrides = {}) {
  return {
    FAULT_PROXY_ENV: "staging",
    UPSTREAM_BASE_URL: "https://uniride-api-staging.onrender.com",
    FAULT_PROXY_CONTROL_TOKEN: TOKEN,
    ...overrides,
  };
}

test("configuration accepts only the exact staging upstream", () => {
  const config = loadConfig(validEnvironment());
  assert.equal(config.environment, "staging");
  assert.equal(config.upstreamBaseUrl.href, "https://uniride-api-staging.onrender.com/");

  for (const invalidUrl of [
    "http://uniride-api-staging.onrender.com",
    "https://uniride-api-staging.onrender.com:444",
    "https://uniride-api-staging.onrender.com/health",
    "https://uniride-api-staging.onrender.com?target=other",
    "https://uniride-142c3.onrender.com",
    "https://uniride-api-staging.onrender.com.evil.example",
  ]) {
    assert.throws(
      () => loadConfig(validEnvironment({ UPSTREAM_BASE_URL: invalidUrl })),
      /UPSTREAM_BASE_URL/
    );
  }
});

test("configuration rejects missing staging guard and weak control tokens", () => {
  assert.throws(
    () => loadConfig(validEnvironment({ FAULT_PROXY_ENV: "production" })),
    /FAULT_PROXY_ENV/
  );
  assert.throws(
    () => loadConfig(validEnvironment({ FAULT_PROXY_CONTROL_TOKEN: "too-short" })),
    /FAULT_PROXY_CONTROL_TOKEN/
  );
});

test("configuration bounds timeouts and body limits", () => {
  assert.throws(
    () => loadConfig(validEnvironment({ UPSTREAM_TIMEOUT_MS: "999999" })),
    /UPSTREAM_TIMEOUT_MS/
  );
  assert.throws(
    () => loadConfig(validEnvironment({ REQUEST_BODY_LIMIT_BYTES: "1" })),
    /REQUEST_BODY_LIMIT_BYTES/
  );
  assert.throws(
    () => loadConfig(validEnvironment({ RESPONSE_BODY_LIMIT_BYTES: "1" })),
    /RESPONSE_BODY_LIMIT_BYTES/
  );
});
