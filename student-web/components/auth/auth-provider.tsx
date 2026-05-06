"use client";

import {
  type User,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getIdTokenResult,
  onIdTokenChanged,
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
  isClaimsLoading: boolean;
  isInitializing: boolean;
  authError: string | null;
  needsOnboarding: boolean;
  claimsSyncPending: boolean;
  claimsRole: "student" | "rider" | null;
  claimsDebugSummary: string;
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

function parseClaimsRole(claims: Record<string, unknown> | undefined): "student" | "rider" | null {
  const supabaseRole = (claims?.role ?? "").toString().trim();
  if (supabaseRole !== "authenticated") {
    return null;
  }

  const appRole = (claims?.app_role ?? "").toString().trim();
  if (appRole === "student" || appRole === "rider") {
    return appRole;
  }
  return null;
}

function asTrimmedClaimValue(value: unknown) {
  const normalized = value == null ? "" : value.toString().trim();
  return normalized.length > 0 ? normalized : null;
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
  const [isClaimsLoading, setIsClaimsLoading] = useState(initialUser != null);
  const [claimsRole, setClaimsRole] = useState<"student" | "rider" | null>(null);
  const [tokenRole, setTokenRole] = useState<string | null>(null);
  const [tokenAppRole, setTokenAppRole] = useState<string | null>(null);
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

    const loadClaims = async (nextUser: User | null) => {
      if (nextUser == null) {
        setClaimsRole(null);
        setTokenRole(null);
        setTokenAppRole(null);
        setIsClaimsLoading(false);
        return;
      }

      setIsClaimsLoading(true);
      try {
        const tokenResult = await getIdTokenResult(nextUser);
        if (!alive) return;
        const nextClaimsRole = parseClaimsRole(tokenResult.claims);
        const nextTokenRole = asTrimmedClaimValue(tokenResult.claims.role);
        const nextTokenAppRole = asTrimmedClaimValue(tokenResult.claims.app_role);
        logAuthEvent("claims_loaded", {
          uid: nextUser.uid,
          claimsRole: nextClaimsRole,
          tokenRole: nextTokenRole,
          tokenAppRole: nextTokenAppRole,
        });
        setClaimsRole(nextClaimsRole);
        setTokenRole(nextTokenRole);
        setTokenAppRole(nextTokenAppRole);
      } catch (error) {
        if (!alive) return;
        warnAuthEvent("claims_load_failed", {
          uid: nextUser.uid,
          message: error instanceof Error ? error.message : String(error),
        });
        setClaimsRole(null);
        setTokenRole(null);
        setTokenAppRole(null);
      } finally {
        if (!alive) return;
        setIsClaimsLoading(false);
      }
    };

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
        void loadClaims(null);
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
      void loadClaims(nextUser);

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
    const unsubscribeAuth = onIdTokenChanged(auth, (nextUser) => {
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

  useEffect(() => {
    const profileReady = isStudentUserDocReady(userDoc);
    if (user == null || !profileReady || isClaimsLoading) {
      return;
    }

    logAuthEvent("claims_sync_state_observed", {
      uid: user.uid,
      tokenRole,
      tokenAppRole,
      claimsRole,
      userDocRole: userDoc?.role ?? null,
      ready: claimsRole === "student",
    });
  }, [claimsRole, isClaimsLoading, tokenAppRole, tokenRole, user, userDoc]);

  const value = useMemo<AuthContextValue>(() => {
    const roleMismatch = claimsRole === "rider" || (claimsRole == null && userDoc?.role === "rider");
    const profileReady = isStudentUserDocReady(userDoc);
    const claimsSyncPending = user != null && profileReady && claimsRole !== "student";
    const isStudentReady = user != null && claimsRole === "student" && profileReady;
    const claimsDebugSummary = [
      `token.role=${tokenRole ?? "null"}`,
      `token.app_role=${tokenAppRole ?? "null"}`,
      `claimsRole=${claimsRole ?? "null"}`,
      `userDoc.role=${userDoc?.role ?? "null"}`,
    ].join(" ");
    const needsOnboarding =
      user != null &&
      !roleMismatch &&
      !claimsSyncPending &&
      !isStudentReady &&
      !isUserDocLoading &&
      !isClaimsLoading;

    return {
      user,
      userDoc,
      isAuthLoading,
      isUserDocLoading,
      isClaimsLoading,
      isInitializing: isAuthLoading || (user != null && (isUserDocLoading || isClaimsLoading)),
      authError,
      needsOnboarding,
      claimsSyncPending,
      claimsRole,
      claimsDebugSummary,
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
  }, [
    authError,
    claimsRole,
    isAuthLoading,
    isClaimsLoading,
    isUserDocLoading,
    tokenAppRole,
    tokenRole,
    user,
    userDoc,
  ]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context == null) {
    throw new Error("useAuth must be used within AppProviders.");
  }
  return context;
}
