function normalizeMode(raw) {
  const value = (raw ?? "").toString().trim().toLowerCase();
  if (value === "supabase") return "supabase";
  return "supabase";
}

async function createStores({ logger } = {}) {
  const mode = normalizeMode(process.env.UNIRIDE_STORAGE);
  const nodeEnv = (process.env.NODE_ENV ?? "").toString().trim().toLowerCase();

  if (nodeEnv === "production" && mode !== "supabase") {
    const msg = "Production storage must use UNIRIDE_STORAGE=supabase.";
    logger?.error?.({ event: "storage_init_failed", mode, err: msg });
    throw new Error(msg);
  }

  if (mode === "supabase") {
    const supabaseUrl = (process.env.SUPABASE_URL ?? "").toString().trim();
    const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").toString().trim();
    if (!supabaseUrl || !serviceKey) {
      const msg = "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY for UNIRIDE_STORAGE=supabase.";
      logger?.error?.({ event: "storage_init_failed", mode, err: msg });
      throw new Error(msg);
    }
    const { createSupabaseStores } = require("./supabaseStores");
    const stores = await createSupabaseStores({ supabaseUrl, serviceKey, logger });
    return { mode, stores };
  }

  const { createSqliteStores } = require("./sqliteStores");
  const stores = createSqliteStores({ logger });
  return { mode, stores };
}

module.exports = {
  createStores,
};
