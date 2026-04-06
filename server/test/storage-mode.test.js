const test = require("node:test");
const assert = require("node:assert/strict");

const { createStores } = require("../storage");

function restoreEnv(snapshot) {
  for (const key of Object.keys(snapshot)) {
    if (snapshot[key] == null) {
      delete process.env[key];
    } else {
      process.env[key] = snapshot[key];
    }
  }
}

test("createStores rejects sqlite mode in production", async () => {
  const snapshot = {
    NODE_ENV: process.env.NODE_ENV,
    UNIRIDE_STORAGE: process.env.UNIRIDE_STORAGE,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };

  process.env.NODE_ENV = "production";
  delete process.env.UNIRIDE_STORAGE;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  try {
    await assert.rejects(
      createStores(),
      /Production storage must use UNIRIDE_STORAGE=supabase\./
    );
  } finally {
    restoreEnv(snapshot);
  }
});

test("createStores allows supabase mode in production", async () => {
  const snapshot = {
    NODE_ENV: process.env.NODE_ENV,
    UNIRIDE_STORAGE: process.env.UNIRIDE_STORAGE,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };

  process.env.NODE_ENV = "production";
  process.env.UNIRIDE_STORAGE = "supabase";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";

  try {
    const result = await createStores();
    assert.equal(result.mode, "supabase");
    assert.ok(result.stores);
    result.stores.close?.();
  } finally {
    restoreEnv(snapshot);
  }
});
