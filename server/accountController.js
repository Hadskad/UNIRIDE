const firebase = require("./firebase");

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

async function deleteTokensForUid(fcmTokens, uid) {
  const tokens = await fcmTokens.tokensForUid(uid);
  await Promise.all(tokens.map((token) => fcmTokens.deleteToken(token)));
}

async function softDeleteUserDoc(uid) {
  const firestore = firebase.firestore();
  const ref = firestore.collection("users").doc(uid);
  const snap = await ref.get();
  if (!snap.exists) return;

  await ref.set(
    {
      deleted: true,
      deletedAt: Date.now(),
      name: "Deleted Account",
      phone: "",
      plateNumber: null,
      fcmTokens: [],
      fcmPlatform: null,
      fcmUpdatedAt: null,
    },
    { merge: true }
  );
}

function deleteAccount({ fcmTokens, driverLocations, subscriptions, flutterwave, logger }) {
  return async (req, res) => {
    const uid = asNonEmptyString(req.user?.uid);
    if (uid == null) {
      return res.status(401).json({ error: "Authentication required." });
    }

    try {
      const subscription = await subscriptions?.getByUserId?.(uid);
      if ((subscription?.status ?? "").toString().toLowerCase() === "active") {
        if (subscription.flutterwaveSubscriptionId != null && flutterwave) {
          try {
            await flutterwave.cancelSubscription(subscription.flutterwaveSubscriptionId);
          } catch (e) {
            logger?.warn?.({ event: "account_delete_subscription_cancel_failed", uid, err: String(e) });
          }
        }
        await subscriptions.markCancelled({
          userId: uid,
          updatedAt: Date.now(),
          cancelledAt: Date.now(),
        });
      }

      await deleteTokensForUid(fcmTokens, uid);
      await driverLocations?.deleteByDriverId?.(uid);
      await softDeleteUserDoc(uid);
      await firebase.auth().deleteUser(uid);

      logger?.info?.({ event: "account_deleted", uid });
      return res.status(200).json({ ok: true });
    } catch (e) {
      logger?.error?.({ event: "account_delete_failed", uid, err: String(e) });
      return res.status(500).json({ error: "Could not delete account right now. Please try again." });
    }
  };
}

module.exports = {
  deleteAccount,
};
