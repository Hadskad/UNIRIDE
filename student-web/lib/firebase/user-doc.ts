import {
  type DocumentData,
  type FirestoreError,
  type Timestamp,
  doc,
  onSnapshot,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";

import { getFirebaseAuth, getFirebaseFirestore, getFirebaseFunctions } from "@/lib/firebase/client";

export type AppRole = "student" | "rider";

export type StudentUserDoc = {
  uid: string;
  name: string;
  phone: string;
  role: AppRole;
  createdAt: Date | null;
  plateNumber: string | null;
  deleted: boolean;
};

const USER_DOC_CACHE_KEY_PREFIX = "uniride:student-web:user-doc:v1:";
const USER_DOC_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function parseTimestamp(value: unknown) {
  if (typeof value !== "object" || value == null) return null;
  if ("toDate" in value && typeof (value as Timestamp).toDate === "function") {
    return (value as Timestamp).toDate();
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value != null;
}

function parseUserDoc(uid: string, data: DocumentData | undefined): StudentUserDoc | null {
  if (data == null) return null;

  const role = (data.role ?? "").toString().trim();
  if (role !== "student" && role !== "rider") {
    return null;
  }

  const plateNumber = (data.plateNumber ?? "").toString().trim();

  return {
    uid,
    name: (data.name ?? "").toString(),
    phone: (data.phone ?? "").toString(),
    role,
    createdAt: parseTimestamp(data.createdAt),
    plateNumber: plateNumber.length > 0 ? plateNumber : null,
    deleted: data.deleted === true,
  };
}

export function isStudentUserDocReady(docValue: StudentUserDoc | null) {
  if (docValue == null) return false;
  return (
    docValue.role === "student" &&
    docValue.name.trim().length > 0 &&
    docValue.phone.trim().length > 0 &&
    !docValue.deleted
  );
}

function buildUserDocCacheKey(uid: string) {
  return `${USER_DOC_CACHE_KEY_PREFIX}${uid}`;
}

export function readCachedStudentUserDoc(uid: string): StudentUserDoc | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(buildUserDocCacheKey(uid));
    if (!raw) return null;

    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return null;

    const updatedAtMs =
      typeof parsed.updatedAtMs === "number" && Number.isFinite(parsed.updatedAtMs)
        ? parsed.updatedAtMs
        : null;
    if (updatedAtMs == null || Date.now() - updatedAtMs > USER_DOC_CACHE_MAX_AGE_MS) {
      window.localStorage.removeItem(buildUserDocCacheKey(uid));
      return null;
    }

    const payload = parsed.payload;
    if (!isRecord(payload)) return null;
    if ((payload.uid ?? "").toString() !== uid) return null;

    const role = (payload.role ?? "").toString().trim();
    if (role !== "student" && role !== "rider") return null;

    const createdAtMs =
      typeof payload.createdAtMs === "number" && Number.isFinite(payload.createdAtMs)
        ? payload.createdAtMs
        : null;
    const plateNumber = (payload.plateNumber ?? "").toString().trim();

    return {
      uid,
      name: (payload.name ?? "").toString(),
      phone: (payload.phone ?? "").toString(),
      role,
      createdAt: createdAtMs == null ? null : new Date(createdAtMs),
      plateNumber: plateNumber.length > 0 ? plateNumber : null,
      deleted: payload.deleted === true,
    };
  } catch {
    return null;
  }
}

export function writeCachedStudentUserDoc(value: StudentUserDoc) {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.setItem(
      buildUserDocCacheKey(value.uid),
      JSON.stringify({
        version: 1,
        updatedAtMs: Date.now(),
        payload: {
          uid: value.uid,
          name: value.name,
          phone: value.phone,
          role: value.role,
          createdAtMs: value.createdAt?.getTime() ?? null,
          plateNumber: value.plateNumber,
          deleted: value.deleted,
        },
      }),
    );
  } catch {}
}

export function clearCachedStudentUserDoc(uid: string) {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.removeItem(buildUserDocCacheKey(uid));
  } catch {}
}

export function watchStudentUserDoc(
  uid: string,
  onNext: (value: StudentUserDoc | null) => void,
  onError: (error: FirestoreError) => void,
) {
  const reference = doc(getFirebaseFirestore(), "users", uid);
  return onSnapshot(
    reference,
    (snapshot) => {
      onNext(parseUserDoc(uid, snapshot.data()));
    },
    onError,
  );
}

export async function completeStudentUserProfile({
  uid,
  name,
  phone,
}: {
  uid: string;
  name: string;
  phone: string;
}) {
  const callable = httpsCallable<
    {
      name: string;
      phone: string;
      appRole: "student";
      plateNumber: null;
    },
    {
      ok: boolean;
      appRole: AppRole;
      claimsUpdated: boolean;
    }
  >(getFirebaseFunctions(), "completeUserProfile");

  await callable({
    name: name.trim(),
    phone: phone.trim(),
    appRole: "student",
    plateNumber: null,
  });
  await refreshClaimsUntilStudentRole();

  const cachedExisting = readCachedStudentUserDoc(uid);
  writeCachedStudentUserDoc({
    uid,
    name: name.trim(),
    phone: phone.trim(),
    role: "student",
    createdAt: cachedExisting?.createdAt ?? null,
    plateNumber: null,
    deleted: false,
  });
}

async function refreshClaimsUntilStudentRole() {
  const user = getFirebaseAuth().currentUser;
  if (user == null) {
    throw new Error("No authenticated Firebase user is available.");
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const tokenResult = await user.getIdTokenResult(true);
    if (
      tokenResult.claims.app_role === "student" &&
      tokenResult.claims.role === "authenticated"
    ) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
  }

  throw new Error("Your student role was saved, but claim refresh did not complete.");
}
