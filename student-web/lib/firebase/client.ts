import { getApp, getApps, initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFunctions, type Functions } from "firebase/functions";
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from "firebase/firestore";

import { getPublicEnv } from "@/lib/env";

let firestoreInstance: Firestore | null = null;
let functionsInstance: Functions | null = null;

export function getFirebaseApp() {
  const config = getPublicEnv();

  if (getApps().length > 0) {
    return getApp();
  }

  return initializeApp({
    apiKey: config.firebaseApiKey,
    authDomain: config.firebaseAuthDomain,
    projectId: config.firebaseProjectId,
    storageBucket: config.firebaseStorageBucket,
    messagingSenderId: config.firebaseMessagingSenderId,
    appId: config.firebaseAppId,
    measurementId: config.firebaseMeasurementId,
  });
}

export function getFirebaseAuth() {
  return getAuth(getFirebaseApp());
}

export function getFirebaseFunctions() {
  if (functionsInstance != null) {
    return functionsInstance;
  }

  functionsInstance = getFunctions(getFirebaseApp());
  return functionsInstance;
}

export function getFirebaseFirestore() {
  if (firestoreInstance != null) {
    return firestoreInstance;
  }

  const app = getFirebaseApp();

  if (typeof window === "undefined") {
    firestoreInstance = getFirestore(app);
    return firestoreInstance;
  }

  try {
    firestoreInstance = initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    });
  } catch {
    firestoreInstance = getFirestore(app);
  }

  return firestoreInstance;
}
