function normalizeMode(raw) {
  const value = (raw ?? "").toString().trim().toLowerCase();
  if (value === "supabase") return "supabase";
  return "sqlite";
}

async function createStores({ logger } = {}) {
  const mode = normalizeMode(process.env.UNIRIDE_STORAGE);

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

