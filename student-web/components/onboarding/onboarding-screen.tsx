"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { useAuth } from "@/components/auth/auth-provider";
import { RoleMismatchScreen } from "@/components/auth/role-mismatch-screen";
import { LoadingScreen } from "@/components/screens/loading-screen";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { friendlyFirebaseError } from "@/lib/firebase/errors";
import { completeStudentUserProfile } from "@/lib/firebase/user-doc";
import { normalizePhone, validateE164Phone } from "@/lib/validation/phone";

export function OnboardingScreen() {
  const router = useRouter();
  const {
    user,
    userDoc,
    claimsDebugSummary,
    isInitializing,
    isStudentReady,
    claimsSyncPending,
    roleMismatch,
    signOut,
  } = useAuth();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [awaitingStudentReady, setAwaitingStudentReady] = useState(false);

  const lockedPhone = useMemo(() => {
    const authedPhone = user?.phoneNumber?.trim();
    return authedPhone && authedPhone.length > 0 ? authedPhone : null;
  }, [user?.phoneNumber]);

  useEffect(() => {
    if (isInitializing) return;
    if (user == null) {
      router.replace("/login");
      return;
    }
    if (isStudentReady) {
      router.replace("/request");
    }
  }, [isInitializing, isStudentReady, router, user]);

  useEffect(() => {
    if (userDoc?.name && name.length === 0) {
      setName(userDoc.name);
      return;
    }
    if (name.length === 0) {
      const displayName = user?.displayName?.trim();
      if (displayName) {
        setName(displayName);
      }
    }
  }, [name.length, user?.displayName, userDoc?.name]);

  useEffect(() => {
    if (lockedPhone && phone.length === 0) {
      setPhone(lockedPhone);
      return;
    }
    if (userDoc?.phone && phone.length === 0) {
      setPhone(userDoc.phone);
    }
  }, [lockedPhone, phone.length, userDoc?.phone]);

  useEffect(() => {
    if (!awaitingStudentReady) return;
    const timeoutId = window.setTimeout(() => {
      setAwaitingStudentReady(false);
      setError(`Observed student-ready state did not arrive in time. ${claimsDebugSummary}`);
    }, 12_000);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [awaitingStudentReady, claimsDebugSummary]);

  if (isInitializing) {
    return (
      <LoadingScreen
        title="Loading onboarding"
        message="Fetching your student profile contract from Firebase."
      />
    );
  }

  if (user == null) {
    return (
      <LoadingScreen
        title="Redirecting"
        message="Sending you back to login because no active session was found."
      />
    );
  }

  if (roleMismatch) {
    return <RoleMismatchScreen onSignOut={signOut} />;
  }

  if (claimsSyncPending) {
    return (
      <LoadingScreen
        title="Finishing account setup"
        message={`Your student role is still syncing. ${claimsDebugSummary}`}
      />
    );
  }

  if (awaitingStudentReady) {
    return (
      <LoadingScreen
        title="Finishing account setup"
        message={`Waiting for observed student-ready state. ${claimsDebugSummary}`}
      />
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="page-shell max-w-3xl">
        <section className="glass-panel mesh-glow rounded-[2rem] p-8 md:p-10">
          <div className="grid gap-8 md:grid-cols-[0.95fr_1.05fr]">
            <div>
              <p className="font-mono text-xs uppercase tracking-[0.3em] text-[var(--accent)]">
                Phase 6
              </p>
              <h1 className="mt-4 text-4xl font-semibold tracking-[-0.04em] text-white">
                Finish your student profile.
              </h1>
              <p className="mt-5 max-w-md text-base leading-7 text-white/70">
                The web app completes onboarding through the same trusted Firebase-admin path
                as mobile. Role selection is removed here and forced to <code>student</code>.
              </p>
              <div className="mt-6 rounded-[1.5rem] border border-white/10 bg-white/4 p-5">
                <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
                  Fixed role
                </p>
                <p className="mt-3 text-2xl font-semibold text-white">student</p>
                <p className="mt-2 text-sm leading-6 text-white/70">
                  Riders remain on mobile. This route only persists student data.
                </p>
              </div>
            </div>

            <form
              className="space-y-5"
              onSubmit={async (event) => {
                event.preventDefault();
                setError(null);

                const normalizedName = name.trim();
                const normalizedPhone = normalizePhone(lockedPhone ?? phone);

                if (!normalizedName) {
                  setError("Enter your name before continuing.");
                  return;
                }

                if (!validateE164Phone(normalizedPhone)) {
                  setError("Use international phone format like +2348012345678.");
                  return;
                }

                setBusy(true);
                setAwaitingStudentReady(false);
                try {
                  await completeStudentUserProfile({
                    uid: user.uid,
                    name: normalizedName,
                    phone: normalizedPhone,
                  });
                  setAwaitingStudentReady(true);
                } catch (nextError) {
                  setError(friendlyFirebaseError(nextError));
                  setAwaitingStudentReady(false);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {error ? (
                <div className="rounded-2xl border border-[rgba(255,107,99,0.3)] bg-[rgba(255,107,99,0.1)] px-4 py-3 text-sm text-[var(--foreground)]">
                  {error}
                </div>
              ) : null}

              <div className="space-y-3">
                <label className="block text-sm font-medium text-white" htmlFor="name">
                  Name
                </label>
                <Input
                  id="name"
                  autoComplete="name"
                  placeholder="e.g. Aisha Musa"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>

              <div className="space-y-3">
                <label className="block text-sm font-medium text-white" htmlFor="phone">
                  Phone number
                </label>
                <Input
                  id="phone"
                  autoComplete="tel"
                  disabled={lockedPhone != null}
                  placeholder="+2348012345678"
                  value={lockedPhone ?? phone}
                  onChange={(event) => setPhone(event.target.value)}
                />
                <p className="text-sm leading-6 text-white/70">
                  {lockedPhone
                    ? "Using the verified phone number from your authentication provider."
                    : "International format is required because the mobile app expects the same phone shape."}
                </p>
              </div>

              <div className="flex flex-wrap gap-3 pt-2">
                <Button disabled={busy} type="submit">
                  {busy ? "Saving profile..." : "Continue to student dashboard"}
                </Button>
                <Button
                  disabled={busy}
                  type="button"
                  variant="ghost"
                  onClick={() => signOut()}
                >
                  Sign out
                </Button>
              </div>
            </form>
          </div>
        </section>
      </div>
    </main>
  );
}
