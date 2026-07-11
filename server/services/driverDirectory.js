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
