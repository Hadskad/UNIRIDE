const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getMessaging } = require("firebase-admin/messaging");

initializeApp({
  credential: applicationDefault(),
});

module.exports = {
  auth: () => getAuth(),
  messaging: () => getMessaging(),
};
