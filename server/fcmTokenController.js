function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function registerFcmToken({ fcmTokens, logger }) {
  return async (req, res) => {
    const body = req.body ?? {};
    const token = asNonEmptyString(body.token);
    const previousToken = asNonEmptyString(body.previousToken);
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
      const result = await fcmTokens.upsertToken({
        uid,
        token,
        previousToken,
        platform,
        updatedAt: now,
        audience,
      });
      logger?.info?.({ event: "fcm_token_registered", uid, platform: platform ?? null });
      return res.status(200).json({
        ok: true,
        replacedPreviousToken: result?.replacedPreviousToken === true,
      });
    } catch (e) {
      if (e?.code === "INVALID_FCM_TOKEN_INPUT") {
        return res.status(400).json({ error: "Invalid notification token data." });
      }
      if (e?.code === "ACCOUNT_DELETION_PENDING") {
        return res.status(409).json({
          error: "Account deletion is in progress.",
          code: "ACCOUNT_DELETION_PENDING",
        });
      }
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
      if (error?.code === "INVALID_FCM_TOKEN_INPUT") {
        return res.status(400).json({ error: "Invalid notification token data." });
      }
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

