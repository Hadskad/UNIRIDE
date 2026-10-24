const test = require("node:test");
const assert = require("node:assert/strict");

const { HttpsError } = require("firebase-functions/v2/https");

const {
  handleApproveDriverAccountCreationRequest,
  handleListDriverAccountCreationRequests,
  handleSubmitDriverAccountCreationRequest,
} = require("../src/driverAccountCreationRequests");

test("legacy Driver endpoints enforce authentication and admin authorization", async () => {
  await assert.rejects(
    handleSubmitDriverAccountCreationRequest({ auth: null, data: {} }),
    (error) => error instanceof HttpsError && error.code === "unauthenticated",
  );
  await assert.rejects(
    handleListDriverAccountCreationRequests({
      auth: { uid: "user_1", token: {} },
      data: {},
    }),
    (error) => error instanceof HttpsError && error.code === "permission-denied",
  );
});

test("legacy Driver submission requires mobile 1.0.6+118", async () => {
  await assert.rejects(
    handleSubmitDriverAccountCreationRequest({
      auth: { uid: "driver_1", token: {} },
      data: {},
    }),
    (error) =>
      error instanceof HttpsError &&
      error.code === "failed-precondition" &&
      error.details.reason === "DRIVER_APP_UPDATE_REQUIRED" &&
      error.details.minimumVersion === "1.0.6+118",
  );
});

test("legacy Driver list and approval actions are retired", async () => {
  const request = {
    auth: { uid: "admin_1", token: { is_admin: true } },
    data: { requestId: "driver_1" },
  };
  for (const handler of [
    handleListDriverAccountCreationRequests,
    handleApproveDriverAccountCreationRequest,
  ]) {
    await assert.rejects(
      handler(request),
      (error) =>
        error instanceof HttpsError &&
        error.code === "failed-precondition" &&
        error.details.reason === "DRIVER_APPROVAL_RETIRED",
    );
  }
});
