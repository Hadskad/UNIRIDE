const { HttpsError, onCall } = require("firebase-functions/v2/https");

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function requireAuthenticated(request) {
  const uid = asNonEmptyString(request.auth?.uid);
  if (uid == null) {
    throw new HttpsError("unauthenticated", "Authentication is required.");
  }
  return uid;
}

function requireAdmin(request) {
  requireAuthenticated(request);
  if (request.auth?.token?.is_admin !== true) {
    throw new HttpsError("permission-denied", "Admin access is required.");
  }
}

async function handleSubmitDriverAccountCreationRequest(request) {
  requireAuthenticated(request);
  throw new HttpsError(
    "failed-precondition",
    "Update the app to create a Driver account.",
    { reason: "DRIVER_APP_UPDATE_REQUIRED", minimumVersion: "1.0.6+118" },
  );
}

async function handleListDriverAccountCreationRequests(request) {
  requireAdmin(request);
  throw new HttpsError(
    "failed-precondition",
    "Driver approval requests have been retired. Use the registration ledger.",
    { reason: "DRIVER_APPROVAL_RETIRED" },
  );
}

async function handleApproveDriverAccountCreationRequest(request) {
  requireAdmin(request);
  throw new HttpsError(
    "failed-precondition",
    "Driver approval has been retired. Drivers now register in the mobile app.",
    { reason: "DRIVER_APPROVAL_RETIRED" },
  );
}

const submitDriverAccountCreationRequest = onCall(
  handleSubmitDriverAccountCreationRequest,
);
const listDriverAccountCreationRequests = onCall(
  handleListDriverAccountCreationRequests,
);
const approveDriverAccountCreationRequest = onCall(
  handleApproveDriverAccountCreationRequest,
);

module.exports = {
  approveDriverAccountCreationRequest,
  handleApproveDriverAccountCreationRequest,
  handleListDriverAccountCreationRequests,
  handleSubmitDriverAccountCreationRequest,
  listDriverAccountCreationRequests,
  submitDriverAccountCreationRequest,
};
