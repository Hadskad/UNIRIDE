'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  Auth,
  User,
  onIdTokenChanged,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import { getFirebaseAuth } from '@/lib/firebase-client';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  error: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function requireAdminClaim(user: User) {
  const token = await user.getIdTokenResult(true);
  if (token.claims.is_admin !== true) {
    throw new Error('This account does not have UniRide admin access.');
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let auth: Auth;
    try {
      auth = getFirebaseAuth();
    } catch (configurationError) {
      queueMicrotask(() => {
        setError(
          configurationError instanceof Error
            ? configurationError.message
            : 'Firebase authentication is not configured.'
        );
        setLoading(false);
      });
      return;
    }

    return onIdTokenChanged(auth, async (nextUser) => {
      setLoading(true);
      setError(null);
      if (!nextUser) {
        setUser(null);
        setLoading(false);
        return;
      }

      try {
        await requireAdminClaim(nextUser);
        setUser(nextUser);
      } catch (claimError) {
        await firebaseSignOut(auth);
        setUser(null);
        setError(
          claimError instanceof Error
            ? claimError.message
            : 'Admin access could not be verified.'
        );
      } finally {
        setLoading(false);
      }
    });
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    setError(null);
    const auth = getFirebaseAuth();
    const credential = await signInWithEmailAndPassword(
      auth,
      email.trim(),
      password
    );
    try {
      await requireAdminClaim(credential.user);
    } catch (claimError) {
      await firebaseSignOut(auth);
      throw claimError;
    }
  }, []);

  const signOut = useCallback(async () => {
    await firebaseSignOut(getFirebaseAuth());
  }, []);

  const value = useMemo(
    () => ({ user, loading, error, signIn, signOut }),
    [user, loading, error, signIn, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }
  return context;
}
