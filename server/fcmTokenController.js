function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function registerFcmToken({ fcmTokens, notificationAttempts, logger }) {
  return async (req, res) => {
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
      const appRole = (req.auth?.appRole ?? "").toString().trim();
      const audience = appRole === "student" || appRole === "rider" ? appRole : null;
      await fcmTokens.upsertToken({ uid, token, platform, updatedAt: now, audience });
      const reactivation =
        typeof notificationAttempts?.reactivateRecipient === 'function'
          ? await notificationAttempts.reactivateRecipient({
              recipientId: uid,
              now,
            })
          : null;
      logger?.info?.({ event: "fcm_token_registered", uid, platform: platform ?? null });
      return res.status(200).json({
        ok: true,
        reactivatedCount: Number(reactivation?.reactivatedCount ?? 0),
      });
    } catch (e) {
      logger?.error?.({ event: "fcm_token_register_failed", uid, err: String(e) });
      return res.status(500).json({ error: "Failed to register token." });
    }
  };
}

function unregisterFcmToken({ fcmTokens, logger }) {
  return async (req, res) => {
    const token = asNonEmptyString(req.body?.token);
    const uid = req.user?.uid ?? null;
    if (!token) return res.status(400).json({ error: 'Expected token.' });
    if (!uid) return res.status(401).json({ error: 'Missing auth user.' });
    try {
      await fcmTokens.deleteTokenForUid?.({ uid, token });
      logger?.info?.({ event: 'fcm_token_unregistered', uid });
      return res.status(200).json({ ok: true });
    } catch (error) {
      logger?.error?.({
        event: 'fcm_token_unregister_failed',
        uid,
        err: String(error),
      });
      return res.status(500).json({ error: 'Failed to unregister token.' });
    }
  };
}

module.exports = {
  registerFcmToken,
  unregisterFcmToken,
};

