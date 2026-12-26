const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { enqueueWalletObservation, observationFromChange } = require("./walletIntegrityQueue");

const queueWalletIntegrityVerification = onDocumentWritten({
  document: "wallets/{walletId}",
  retry: true,
  // US multi-region Firestore triggers use the us-central1 function region.
  region: "us-central1",
}, async (event) => {
  if (!event.data) return;
  const eventAt = Timestamp.fromDate(new Date(event.time));
  // Use the trigger's database scope (the application uses the default database).
  await enqueueWalletObservation(getFirestore(), event.params.walletId, observationFromChange(event.data, eventAt));
});

module.exports = { queueWalletIntegrityVerification };
