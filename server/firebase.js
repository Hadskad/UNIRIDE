const { initializeApp, applicationDefault, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { resolveFirebaseAdminCredential } = require("./firebaseAdminCredential");

initializeApp({
  credential: resolveFirebaseAdminCredential({
    env: process.env,
    applicationDefault,
    cert,
  }),
});

module.exports = {
  auth: () => getAuth(),
  firestore: () => getFirestore(),
  messaging: () => getMessaging(),
};
