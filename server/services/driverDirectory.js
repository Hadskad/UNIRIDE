const { FieldPath } = require("firebase-admin/firestore");

const DEFAULT_PAGE_SIZE = 500;
const MAX_PAGE_SIZE = 1000;

function normalizePageSize(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(MAX_PAGE_SIZE, Math.trunc(parsed));
}

class FirestoreDriverDirectory {
  constructor({ firestore, pageSize = DEFAULT_PAGE_SIZE }) {
    if (!firestore || typeof firestore.collection !== "function") {
      throw new TypeError("A Firestore instance is required.");
    }

    this.firestore = firestore;
    this.pageSize = normalizePageSize(pageSize);
  }

  async listRegisteredDriversPage({ limit = 50, cursor = null } = {}) {
    const safeLimit = Math.min(100, normalizePageSize(limit));
    const cleanCursor =
      typeof cursor === "string" && cursor.trim() ? cursor.trim() : null;
    let query = this.firestore
      .collection("users")
      .where("role", "==", "rider")
      .orderBy(FieldPath.documentId())
      .limit(safeLimit + 1);

    if (cleanCursor != null) {
      query = query.startAfter(cleanCursor);
    }

    const snapshot = await query.get();
    const documents = snapshot?.docs ?? [];
    const pageDocuments = documents.slice(0, safeLimit);
    const drivers = pageDocuments
      .map((document) => {
        const driverId = (document?.id ?? "").toString().trim();
        const profile = document?.data?.() ?? {};
        if (!driverId || profile.deleted === true) return null;
        return {
          driverId,
          name:
            typeof profile.name === "string" && profile.name.trim()
              ? profile.name.trim()
              : null,
          phone:
            typeof profile.phone === "string" && profile.phone.trim()
              ? profile.phone.trim()
              : null,
          plateNumber:
            typeof profile.plateNumber === "string" &&
            profile.plateNumber.trim()
              ? profile.plateNumber.trim()
              : null,
        };
      })
      .filter(Boolean);

    return {
      drivers,
      hasMore: documents.length > safeLimit,
      nextCursor:
        documents.length > safeLimit && pageDocuments.length > 0
          ? pageDocuments[pageDocuments.length - 1].id
          : null,
    };
  }

  async listRegisteredDrivers() {
    const drivers = [];
    const seenDriverIds = new Set();
    let cursor = null;

    while (true) {
      let query = this.firestore
        .collection("users")
        .where("role", "==", "rider")
        .orderBy(FieldPath.documentId())
        .limit(this.pageSize);

      if (cursor != null) {
        query = query.startAfter(cursor);
      }

      const snapshot = await query.get();
      const documents = snapshot?.docs ?? [];

      for (const document of documents) {
        const driverId = (document?.id ?? "").toString().trim();
        const profile = document?.data?.() ?? {};
        if (!driverId || profile.deleted === true || seenDriverIds.has(driverId)) {
          continue;
        }

        seenDriverIds.add(driverId);
        drivers.push({ driverId });
      }

      if (documents.length < this.pageSize) break;
      cursor = documents[documents.length - 1];
    }

    return drivers;
  }
}

function createFirestoreDriverDirectory(options) {
  return new FirestoreDriverDirectory(options);
}

module.exports = {
  DEFAULT_PAGE_SIZE,
  FirestoreDriverDirectory,
  createFirestoreDriverDirectory,
  normalizePageSize,
};
