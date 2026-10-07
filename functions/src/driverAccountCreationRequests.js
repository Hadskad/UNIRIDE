const { randomUUID } = require("crypto");

const { getAuth } = require("firebase-admin/auth");
const {
  FieldPath,
  FieldValue,
  Timestamp,
  getFirestore,
} = require("firebase-admin/firestore");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");

const {
  WALLET_COLLECTION,
  assertValidExistingDriverWallet,
  buildDriverWalletDocument,
} = require("./driverWalletProvisioning");
const { normalizeCompleteUserProfileInput } = require("./profileInput");
const { buildUserProfileUpdate } = require("./profileUpdate");
const {
  normalizeUserProfileForClaims,
  syncClaimsForExistingProfile,
} = require("./userProfileClaims");

const COLLECTION = "driver_account_creation_requests";
const VALID_STATUSES = new Set(["pending", "approved"]);
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 50;
const APPROVAL_LEASE_MS = 2 * 60 * 1000;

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
  const uid = requireAuthenticated(request);
  if (request.auth?.token?.is_admin !== true) {
    throw new HttpsError("permission-denied", "Admin access is required.");
  }
  return {
    uid,
    email: asNonEmptyString(request.auth?.token?.email),
  };
}

function normalizeDriverRequestInput(data, authToken = {}) {
  return normalizeCompleteUserProfileInput(
    {
      ...(data && typeof data === "object" ? data : {}),
      appRole: "rider",
    },
    authToken,
  );
}

function timestampMillis(value) {
  if (value && typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return Number.isFinite(value) ? Number(value) : null;
}

function serializeRequestSnapshot(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  const lease = data.approvalLease;
  const failure = data.lastApprovalFailure;
  const approvedBy = data.approvedBy;

  return {
    requestId: snapshot.id,
    uid: asNonEmptyString(data.uid) ?? snapshot.id,
    email: asNonEmptyString(data.email),
    name: asNonEmptyString(data.name),
    phone: asNonEmptyString(data.phone),
    plateNumber: asNonEmptyString(data.plateNumber),
    status: VALID_STATUSES.has(data.status) ? data.status : "pending",
    createdAt: timestampMillis(data.createdAt),
    updatedAt: timestampMillis(data.updatedAt),
    approvedAt: timestampMillis(data.approvedAt),
    approvedBy:
      approvedBy && typeof approvedBy === "object"
        ? {
            uid: asNonEmptyString(approvedBy.uid),
            email: asNonEmptyString(approvedBy.email),
          }
        : null,
    approvalAttemptCount:
      Number.isFinite(data.approvalAttemptCount) &&
      data.approvalAttemptCount >= 0
        ? Math.trunc(data.approvalAttemptCount)
        : 0,
    approvalLease:
      lease && typeof lease === "object"
        ? {
            operationId: asNonEmptyString(lease.operationId),
            startedAt: timestampMillis(lease.startedAt),
            expiresAt: timestampMillis(lease.expiresAt),
          }
        : null,
    lastApprovalFailure:
      failure && typeof failure === "object"
        ? {
            code: asNonEmptyString(failure.code) ?? "internal",
            at: timestampMillis(failure.at),
          }
        : null,
  };
}

function isCompleteRiderProfile(uid, data) {
  if (!data || data.role !== "rider") return false;
  try {
    return normalizeUserProfileForClaims(uid, data).appRole === "rider";
  } catch (_) {
    return false;
  }
}

async function createDriverAccountCreationRequest({
  uid,
  profile,
  auth = getAuth(),
  firestore = getFirestore(),
}) {
  const authUser = await auth.getUser(uid);
  const email = asNonEmptyString(authUser.email);
  if (email == null) {
    throw new HttpsError(
      "failed-precondition",
      "An email address is required for Driver account review.",
    );
  }

  const userRef = firestore.collection("users").doc(uid);
  const requestRef = firestore.collection(COLLECTION).doc(uid);
  let idempotent = false;

  await firestore.runTransaction(async (transaction) => {
    const [userSnapshot, requestSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(requestRef),
    ]);

    if (userSnapshot.exists) {
      const userData = userSnapshot.data() ?? {};
      if (isCompleteRiderProfile(uid, userData)) {
        throw new HttpsError(
          "already-exists",
          "This Driver account is already active.",
        );
      }
      if (userData.role != null && userData.role !== "rider") {
        throw new HttpsError(
          "failed-precondition",
          "This account already has a different role.",
        );
      }
    }

    if (requestSnapshot.exists) {
      const status = requestSnapshot.data()?.status;
      if (!VALID_STATUSES.has(status)) {
        throw new HttpsError(
          "failed-precondition",
          "The existing Driver request is invalid.",
        );
      }
      idempotent = true;
      return;
    }

    const now = FieldValue.serverTimestamp();
    transaction.create(requestRef, {
      uid,
      email,
      name: profile.name,
      phone: profile.phone,
      plateNumber: profile.plateNumber,
      status: "pending",
      createdAt: now,
      updatedAt: now,
      approvalAttemptCount: 0,
    });
  });

  const snapshot = await requestRef.get();
  return {
    request: serializeRequestSnapshot(snapshot),
    idempotent,
  };
}

async function findDriverRequest({ uid, firestore = getFirestore() }) {
  return firestore.collection(COLLECTION).doc(uid).get();
}

async function assertNoDriverRequest({ uid, firestore = getFirestore() }) {
  const snapshot = await findDriverRequest({ uid, firestore });
  if (snapshot.exists && snapshot.data()?.status === "pending") {
    throw new HttpsError(
      "failed-precondition",
      "This account is reserved for Driver account review.",
    );
  }
}

function encodeCursor(snapshot, status) {
  const createdAt = timestampMillis(snapshot.data()?.createdAt);
  if (createdAt == null) return null;
  return Buffer.from(
    JSON.stringify({ version: 1, createdAt, uid: snapshot.id, status }),
  ).toString("base64url");
}

function decodeCursor(value, expectedStatus) {
  const encoded = asNonEmptyString(value);
  if (encoded == null) return null;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (
      decoded?.version !== 1 ||
      !Number.isFinite(decoded.createdAt) ||
      asNonEmptyString(decoded.uid) == null ||
      decoded.status !== expectedStatus
    ) {
      throw new Error("invalid cursor");
    }
    return {
      createdAt: Timestamp.fromMillis(decoded.createdAt),
      uid: decoded.uid,
    };
  } catch (_) {
    throw new HttpsError("invalid-argument", "The pagination cursor is invalid.");
  }
}

function normalizeListInput(data) {
  const payload = data && typeof data === "object" ? data : {};
  const status = asNonEmptyString(payload.status)?.toLowerCase() ?? "pending";
  if (status !== "all" && !VALID_STATUSES.has(status)) {
    throw new HttpsError("invalid-argument", "The request status filter is invalid.");
  }
  const rawLimit = Number(payload.limit);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_PAGE_SIZE)
    : DEFAULT_PAGE_SIZE;
  return { status, limit, cursor: decodeCursor(payload.cursor, status) };
}

async function listDriverAccountCreationRequestsCore({
  data,
  firestore = getFirestore(),
}) {
  const { status, limit, cursor } = normalizeListInput(data);
  let query = firestore.collection(COLLECTION);
  if (status !== "all") query = query.where("status", "==", status);
  query = query
    .orderBy("createdAt", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  if (cursor) query = query.startAfter(cursor.createdAt, cursor.uid);

  const snapshot = await query.limit(limit + 1).get();
  const pageDocuments = snapshot.docs.slice(0, limit);
  const hasMore = snapshot.docs.length > limit;
  const lastDocument = pageDocuments.at(-1);

  return {
    requests: pageDocuments.map(serializeRequestSnapshot),
    pageInfo: {
      hasMore,
      nextCursor:
        hasMore && lastDocument ? encodeCursor(lastDocument, status) : null,
    },
  };
}

function approvalFailureCode(error) {
  const code = asNonEmptyString(error?.code);
  if (code == null) return "internal";
  return code.replace(/^functions\//, "").slice(0, 80);
}

async function acquireApprovalLease({ requestId, admin, firestore }) {
  const requestRef = firestore.collection(COLLECTION).doc(requestId);
  const operationId = randomUUID();
  const nowMs = Date.now();
  let alreadyApproved = false;

  await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(requestRef);
    if (!snapshot.exists) {
      throw new HttpsError("not-found", "Driver account request not found.");
    }
    const data = snapshot.data() ?? {};
    if (data.status === "approved") {
      alreadyApproved = true;
      return;
    }
    if (data.status !== "pending") {
      throw new HttpsError("failed-precondition", "Driver request is not pending.");
    }

    const leaseExpiresAt = timestampMillis(data.approvalLease?.expiresAt);
    if (leaseExpiresAt != null && leaseExpiresAt > nowMs) {
      throw new HttpsError(
        "aborted",
        "Another administrator is already approving this request.",
      );
    }

    normalizeDriverRequestInput(data);
    transaction.update(requestRef, {
      approvalLease: {
        operationId,
        adminUid: admin.uid,
        startedAt: Timestamp.fromMillis(nowMs),
        expiresAt: Timestamp.fromMillis(nowMs + APPROVAL_LEASE_MS),
      },
      approvalAttemptCount:
        (Number.isFinite(data.approvalAttemptCount)
          ? Math.max(0, Math.trunc(data.approvalAttemptCount))
          : 0) + 1,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });

  return { requestRef, operationId, alreadyApproved };
}

function assertPendingApprovalLease({ requestId, data, operationId }) {
  if (data.status !== "pending") {
    throw new HttpsError("aborted", "Driver request is no longer pending.");
  }
  if (data.approvalLease?.operationId !== operationId) {
    throw new HttpsError("aborted", "The approval lease is no longer valid.");
  }
  if (data.uid !== requestId) {
    throw new HttpsError(
      "failed-precondition",
      "Driver request identity is invalid.",
    );
  }
}

async function provisionDriverProfileAndWallet({
  requestRef,
  operationId,
  firestore,
}) {
  const userRef = firestore.collection("users").doc(requestRef.id);
  const walletRef = firestore.collection(WALLET_COLLECTION).doc(requestRef.id);

  return firestore.runTransaction(async (transaction) => {
    const [requestSnapshot, userSnapshot, walletSnapshot] = await Promise.all([
      transaction.get(requestRef),
      transaction.get(userRef),
      transaction.get(walletRef),
    ]);
    if (!requestSnapshot.exists) {
      throw new HttpsError("not-found", "Driver account request not found.");
    }

    const requestData = requestSnapshot.data() ?? {};
    assertPendingApprovalLease({
      requestId: requestRef.id,
      data: requestData,
      operationId,
    });
    const profile = normalizeDriverRequestInput(requestData);
    const now = FieldValue.serverTimestamp();
    const profileUpdate = buildUserProfileUpdate({
      existing: userSnapshot.data() ?? {},
      profile,
      serverTimestamp: now,
    });

    let walletProvisioningResult = "existing";
    if (walletSnapshot.exists) {
      assertValidExistingDriverWallet({
        uid: requestRef.id,
        data: walletSnapshot.data(),
      });
    } else {
      transaction.create(
        walletRef,
        buildDriverWalletDocument({ uid: requestRef.id, timestamp: now }),
      );
      walletProvisioningResult = "created";
    }
    transaction.set(userRef, profileUpdate, { merge: true });

    return { walletProvisioningResult };
  });
}

async function finalizeApproval({ requestRef, operationId, admin, firestore }) {
  const userRef = firestore.collection("users").doc(requestRef.id);
  const walletRef = firestore.collection(WALLET_COLLECTION).doc(requestRef.id);

  await firestore.runTransaction(async (transaction) => {
    const [requestSnapshot, userSnapshot, walletSnapshot] = await Promise.all([
      transaction.get(requestRef),
      transaction.get(userRef),
      transaction.get(walletRef),
    ]);
    if (!requestSnapshot.exists) {
      throw new HttpsError("not-found", "Driver account request not found.");
    }
    const requestData = requestSnapshot.data() ?? {};
    assertPendingApprovalLease({
      requestId: requestRef.id,
      data: requestData,
      operationId,
    });
    if (!userSnapshot.exists) {
      throw new HttpsError("failed-precondition", "Driver profile is missing.");
    }
    if (
      normalizeUserProfileForClaims(requestRef.id, userSnapshot.data()).appRole !==
      "rider"
    ) {
      throw new HttpsError("failed-precondition", "Driver profile is invalid.");
    }
    if (!walletSnapshot.exists) {
      throw new HttpsError("failed-precondition", "Driver wallet is missing.");
    }
    assertValidExistingDriverWallet({
      uid: requestRef.id,
      data: walletSnapshot.data(),
    });

    transaction.update(requestRef, {
      status: "approved",
      approvedAt: FieldValue.serverTimestamp(),
      approvedBy: { uid: admin.uid, email: admin.email },
      updatedAt: FieldValue.serverTimestamp(),
      approvalLease: FieldValue.delete(),
      lastApprovalFailure: FieldValue.delete(),
    });
  });
}

async function recordApprovalFailure({
  requestRef,
  operationId,
  error,
  firestore,
}) {
  try {
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(requestRef);
      if (!snapshot.exists) return;
      const data = snapshot.data() ?? {};
      if (data.status === "approved") return;
      if (data.approvalLease?.operationId !== operationId) return;
      transaction.update(requestRef, {
        approvalLease: FieldValue.delete(),
        lastApprovalFailure: {
          code: approvalFailureCode(error),
          at: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
  } catch (recordError) {
    logger.error("driver_account_approval_failure_record_failed", {
      requestId: requestRef.id,
      operationId,
      code: approvalFailureCode(recordError),
    });
  }
}

async function approveDriverAccountCreationRequestCore({
  requestId,
  admin,
  auth = getAuth(),
  firestore = getFirestore(),
  provisionAccount = provisionDriverProfileAndWallet,
  syncClaims = syncClaimsForExistingProfile,
}) {
  const normalizedRequestId = asNonEmptyString(requestId);
  if (normalizedRequestId == null) {
    throw new HttpsError("invalid-argument", "A requestId is required.");
  }

  const lease = await acquireApprovalLease({
    requestId: normalizedRequestId,
    admin,
    firestore,
  });
  if (lease.alreadyApproved) {
    const snapshot = await lease.requestRef.get();
    return { request: serializeRequestSnapshot(snapshot), idempotent: true };
  }

  let walletProvisioningResult = null;
  try {
    const provisioning = await provisionAccount({
      requestRef: lease.requestRef,
      operationId: lease.operationId,
      firestore,
    });
    walletProvisioningResult = provisioning.walletProvisioningResult;
    await syncClaims({ uid: normalizedRequestId, auth, firestore });
    await finalizeApproval({
      requestRef: lease.requestRef,
      operationId: lease.operationId,
      admin,
      firestore,
    });
  } catch (error) {
    await recordApprovalFailure({
      requestRef: lease.requestRef,
      operationId: lease.operationId,
      error,
      firestore,
    });
    logger.error("driver_account_approval_failed", {
      requestId: normalizedRequestId,
      adminUid: admin.uid,
      operationId: lease.operationId,
      code: approvalFailureCode(error),
      approvalReason: asNonEmptyString(error?.approvalReason),
      walletProvisioningResult,
    });
    throw new HttpsError(
      "internal",
      "Could not approve the Driver account. Retry the approval.",
    );
  }

  logger.info("driver_account_approved", {
    requestId: normalizedRequestId,
    adminUid: admin.uid,
    operationId: lease.operationId,
    walletProvisioningResult,
  });
  const snapshot = await lease.requestRef.get();
  return { request: serializeRequestSnapshot(snapshot), idempotent: false };
}

async function handleSubmitDriverAccountCreationRequest(request) {
  const uid = requireAuthenticated(request);
  let profile;
  try {
    profile = normalizeDriverRequestInput(request.data, request.auth?.token ?? {});
  } catch (error) {
    throw new HttpsError("invalid-argument", error.message);
  }

  const result = await createDriverAccountCreationRequest({ uid, profile });
  logger.info("driver_account_request_submitted", {
    requestId: uid,
    idempotent: result.idempotent,
  });
  return result;
}

async function handleListDriverAccountCreationRequests(request) {
  requireAdmin(request);
  return listDriverAccountCreationRequestsCore({ data: request.data });
}

async function handleApproveDriverAccountCreationRequest(request) {
  const admin = requireAdmin(request);
  return approveDriverAccountCreationRequestCore({
    requestId: request.data?.requestId,
    admin,
  });
}

const submitDriverAccountCreationRequest = onCall(
  handleSubmitDriverAccountCreationRequest,
);
const listDriverAccountCreationRequests = onCall(
  handleListDriverAccountCreationRequests,
);
const approveDriverAccountCreationRequest = onCall(
  { timeoutSeconds: 60 },
  handleApproveDriverAccountCreationRequest,
);

module.exports = {
  APPROVAL_LEASE_MS,
  COLLECTION,
  approveDriverAccountCreationRequest,
  approveDriverAccountCreationRequestCore,
  assertPendingApprovalLease,
  assertNoDriverRequest,
  createDriverAccountCreationRequest,
  handleApproveDriverAccountCreationRequest,
  handleListDriverAccountCreationRequests,
  handleSubmitDriverAccountCreationRequest,
  isCompleteRiderProfile,
  listDriverAccountCreationRequests,
  listDriverAccountCreationRequestsCore,
  normalizeDriverRequestInput,
  provisionDriverProfileAndWallet,
  serializeRequestSnapshot,
  submitDriverAccountCreationRequest,
};
