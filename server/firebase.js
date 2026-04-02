const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");

initializeApp({
  credential: applicationDefault(),
});

module.exports = {
  auth: () => getAuth(),
  firestore: () => getFirestore(),
  messaging: () => getMessaging(),
};
