function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function registerFcmToken({ db, logger }) {
  const upsert = db.prepare(`
    INSERT INTO user_fcm_tokens (uid, token, platform, updatedAt)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(token) DO UPDATE SET
      uid = excluded.uid,
      platform = excluded.platform,
      updatedAt = excluded.updatedAt
  `);

  return (req, res) => {
    const body = req.body ?? {};
    const token = asNonEmptyString(body.token);
    const platform = asNonEmptyString(body.platform);

    if (token == null) {
      return res.status(400).json({ error: "Expected token." });
    }

    const uid = req.user?.uid ?? null;
    if (!uid) {
      return res.status(401).json({ error: "Missing auth user." });
    }

    const now = Date.now();
    try {
      upsert.run(uid, token, platform, now);
      logger?.info?.({ event: "fcm_token_registered", uid, platform: platform ?? null });
      return res.status(200).json({ ok: true });
    } catch (e) {
      logger?.error?.({ event: "fcm_token_register_failed", uid, err: String(e) });
      return res.status(500).json({ error: "Failed to register token." });
    }
  };
}

module.exports = {
  registerFcmToken,
};

