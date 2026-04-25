"use client";

import {
  type User,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
} from "firebase/auth";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";

import { getFirebaseAuth } from "@/lib/firebase/client";
import { clearCachedActiveRide } from "@/lib/active-ride";
import {
  clearCachedStudentUserDoc,
  isStudentUserDocReady,
  readCachedStudentUserDoc,
  type StudentUserDoc,
  watchStudentUserDoc,
  writeCachedStudentUserDoc,
} from "@/lib/firebase/user-doc";

type AuthContextValue = {
  user: User | null;
  userDoc: StudentUserDoc | null;
  isAuthLoading: boolean;
  isUserDocLoading: boolean;
  isInitializing: boolean;
  authError: string | null;
  needsOnboarding: boolean;
  roleMismatch: boolean;
  isStudentReady: boolean;
  signInWithGoogle: () => Promise<void>;
  signInWithEmailPassword: (email: string, password: string) => Promise<void>;
  createAccountWithEmailPassword: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function logAuthEvent(event: string, data?: Record<string, unknown>) {
  console.info("[student-web][auth]", {
    event,
    ...(data ?? {}),
  });
}

function warnAuthEvent(event: string, data?: Record<string, unknown>) {
  console.warn("[student-web][auth]", {
    event,
    ...(data ?? {}),
  });
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const initialAuth = getFirebaseAuth();
  const initialUser = initialAuth.currentUser;
  const initialUserDoc = initialUser ? readCachedStudentUserDoc(initialUser.uid) : null;
  const initialBootstrapRef = useRef({
    hasInitialUser: initialUser != null,
    hasInitialCachedUserDoc: initialUserDoc != null,
  });

  const [user, setUser] = useState<User | null>(initialUser);
  const [userDoc, setUserDoc] = useState<StudentUserDoc | null>(initialUserDoc);
  const [isAuthLoading, setIsAuthLoading] = useState(initialUser == null);
  const [isUserDocLoading, setIsUserDocLoading] = useState(
    initialUser != null && initialUserDoc == null,
  );
  const [authError, setAuthError] = useState<string | null>(null);
  const unsubscribeDocRef = useRef<(() => void) | null>(null);
  const activeUidRef = useRef<string | null>(initialUser?.uid ?? null);

  useEffect(() => {
    const auth = getFirebaseAuth();
    let alive = true;

    logAuthEvent("bootstrap_started", {
      hasInitialUser: initialBootstrapRef.current.hasInitialUser,
      hasInitialCachedUserDoc: initialBootstrapRef.current.hasInitialCachedUserDoc,
    });

    const attachUserDoc = (nextUser: User | null) => {
      unsubscribeDocRef.current?.();
      unsubscribeDocRef.current = null;

      const previousUid = activeUidRef.current;
      activeUidRef.current = nextUser?.uid ?? null;

      if (nextUser == null) {
        if (previousUid) {
          clearCachedActiveRide(previousUid);
          clearCachedStudentUserDoc(previousUid);
        }
        logAuthEvent("user_doc_detached", {
          previousUid,
          reason: "signed_out",
        });
        setUser(null);
        setUserDoc(null);
        setIsUserDocLoading(false);
        return;
      }

      if (previousUid && previousUid !== nextUser.uid) {
        clearCachedActiveRide(previousUid);
        clearCachedStudentUserDoc(previousUid);
      }

      const cachedDoc = readCachedStudentUserDoc(nextUser.uid);
      let didReceiveFirstSnapshot = false;

      logAuthEvent("user_doc_listener_attached", {
        uid: nextUser.uid,
        hasCachedUserDoc: cachedDoc != null,
      });
      setUser(nextUser);
      setUserDoc(cachedDoc);
      setIsUserDocLoading(cachedDoc == null);

      unsubscribeDocRef.current = watchStudentUserDoc(
        nextUser.uid,
        (nextDoc) => {
          if (!alive) return;
          if (!didReceiveFirstSnapshot) {
            didReceiveFirstSnapshot = true;
            logAuthEvent("user_doc_loaded", {
              uid: nextUser.uid,
              hasUserDoc: nextDoc != null,
              role: nextDoc?.role ?? null,
              deleted: nextDoc?.deleted ?? false,
              ready: isStudentUserDocReady(nextDoc),
            });
          } else {
            logAuthEvent("user_doc_updated", {
              uid: nextUser.uid,
              hasUserDoc: nextDoc != null,
              role: nextDoc?.role ?? null,
              deleted: nextDoc?.deleted ?? false,
              ready: isStudentUserDocReady(nextDoc),
            });
          }
          setUserDoc(nextDoc);
          setIsUserDocLoading(false);
          setAuthError(null);

          if (nextDoc == null) {
            clearCachedStudentUserDoc(nextUser.uid);
            return;
          }

          writeCachedStudentUserDoc(nextDoc);
        },
        (error) => {
          if (!alive) return;
          warnAuthEvent("user_doc_error", {
            uid: nextUser.uid,
            code: error.code,
            message: error.message,
          });
          setIsUserDocLoading(false);
          setAuthError("We could not load your profile right now.");
        },
      );
    };

    logAuthEvent("auth_listener_attached");
    const unsubscribeAuth = onAuthStateChanged(auth, (nextUser) => {
      logAuthEvent("auth_state_changed", {
        uid: nextUser?.uid ?? null,
      });
      setAuthError(null);
      setIsAuthLoading(false);
      attachUserDoc(nextUser);
    });

    void auth.authStateReady().then(() => {
      if (!alive) return;
      logAuthEvent("auth_state_ready_completed", {
        currentUid: auth.currentUser?.uid ?? null,
      });
      setIsAuthLoading(false);
    });

    return () => {
      alive = false;
      logAuthEvent("bootstrap_disposed");
      unsubscribeAuth();
      unsubscribeDocRef.current?.();
    };
  }, []);

  const value = useMemo<AuthContextValue>(() => {
    const roleMismatch = userDoc?.role === "rider";
    const isStudentReady = user != null && isStudentUserDocReady(userDoc);
    const needsOnboarding =
      user != null && !roleMismatch && !isStudentReady && !isUserDocLoading;

    return {
      user,
      userDoc,
      isAuthLoading,
      isUserDocLoading,
      isInitializing: isAuthLoading || (user != null && isUserDocLoading),
      authError,
      needsOnboarding,
      roleMismatch,
      isStudentReady,
      signInWithGoogle: async () => {
        setAuthError(null);
        const provider = new GoogleAuthProvider();
        await signInWithPopup(getFirebaseAuth(), provider);
      },
      signInWithEmailPassword: async (email: string, password: string) => {
        setAuthError(null);
        await signInWithEmailAndPassword(getFirebaseAuth(), email, password);
      },
      createAccountWithEmailPassword: async (email: string, password: string) => {
        setAuthError(null);
        await createUserWithEmailAndPassword(getFirebaseAuth(), email, password);
      },
      signOut: async () => {
        setAuthError(null);
        const currentUid = getFirebaseAuth().currentUser?.uid;
        if (currentUid) {
          clearCachedActiveRide(currentUid);
          clearCachedStudentUserDoc(currentUid);
        }
        await firebaseSignOut(getFirebaseAuth());
      },
    };
  }, [authError, isAuthLoading, isUserDocLoading, user, userDoc]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context == null) {
    throw new Error("useAuth must be used within AppProviders.");
  }
  return context;
}
