"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { useAuth } from "@/components/auth/auth-provider";
import { LoadingScreen } from "@/components/screens/loading-screen";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { friendlyFirebaseError } from "@/lib/firebase/errors";

type AuthMode = "sign-in" | "create-account";

export function LoginScreen() {
  const router = useRouter();
  const {
    user,
    isInitializing,
    isStudentReady,
    needsOnboarding,
    roleMismatch,
    signInWithGoogle,
    signInWithEmailPassword,
    createAccountWithEmailPassword,
  } = useAuth();

  const [mode, setMode] = useState<AuthMode>("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isInitializing || user == null) return;
    if (isStudentReady) {
      router.replace("/request");
      return;
    }
    if (needsOnboarding || roleMismatch) {
      router.replace("/onboarding");
    }
  }, [isInitializing, isStudentReady, needsOnboarding, roleMismatch, router, user]);

  const modeLabel = useMemo(
    () =>
      mode === "sign-in"
        ? {
            heading: "Sign in",
            submit: "Continue with Email",
            alternate: "Need an account?",
            alternateAction: "Create one",
          }
        : {
            heading: "Create account",
            submit: "Create Account",
            alternate: "Already have an account?",
            alternateAction: "Sign in",
          },
    [mode],
  );

  if (isInitializing) {
    return (
      <LoadingScreen
        title="Checking your session"
        message="Preparing student web access and routing you to the right place."
      />
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="page-shell grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
        <section className="glass-panel mesh-glow relative overflow-hidden rounded-[2rem] p-8 md:p-10">
          <div className="mb-12 max-w-2xl">
            <p className="mb-4 font-mono text-xs uppercase tracking-[0.3em] text-[var(--accent)]">
              Student-only web access
            </p>
            <h1 className="max-w-xl text-4xl font-semibold tracking-[-0.04em] text-white md:text-6xl">
              Request rides from your iPhone without waiting for the App Store.
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-white/70 md:text-lg">
              This web app is limited to student accounts. Rider operations stay on the mobile app.
              Google and email sign-in are supported from day one.
            </p>
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            <FeatureCard
              title="Student-only guardrails"
              body="No rider mode, no role switching, and onboarding is locked to the student data contract."
            />
            <FeatureCard
              title="Shared backend"
              body="The web app talks to the same Render API and Firebase identity layer as the existing app."
            />
            <FeatureCard
              title="Phase-by-phase rollout"
              body="Auth, onboarding, and protected app structure are live first. Ride request UI lands next."
            />
          </div>
        </section>

        <section className="glass-panel mesh-glow rounded-[2rem] p-6 md:p-8">
          <div className="mb-8">
            <p className="font-mono text-xs uppercase tracking-[0.28em] text-white/60">
              Uniride Student Web
            </p>
            <h2 className="mt-3 text-3xl font-semibold tracking-[-0.04em] text-white">
              {modeLabel.heading}
            </h2>
            <p className="mt-3 max-w-md text-sm leading-6 text-white/70">
              Use Google or your email address. If your profile is incomplete, you will be sent to
              onboarding automatically.
            </p>
          </div>

          {error ? (
            <div className="mb-5 rounded-2xl border border-[rgba(255,107,99,0.3)] bg-[rgba(255,107,99,0.1)] px-4 py-3 text-sm text-[var(--foreground)]">
              {error}
            </div>
          ) : null}

          <div className="space-y-4">
            <Button
              className="w-full"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await signInWithGoogle();
                } catch (nextError) {
                  setError(friendlyFirebaseError(nextError));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Please wait..." : "Continue with Google"}
            </Button>

            <div className="flex items-center gap-3 text-[11px] uppercase tracking-[0.3em] text-white/60">
              <span className="h-px flex-1 bg-white/10" />
              <span>or</span>
              <span className="h-px flex-1 bg-white/10" />
            </div>

            <div className="space-y-3">
              <label className="block text-sm font-medium text-white" htmlFor="email">
                Email
              </label>
              <Input
                id="email"
                autoComplete="email"
                inputMode="email"
                placeholder="name@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>

            <div className="space-y-3">
              <label className="block text-sm font-medium text-white" htmlFor="password">
                Password
              </label>
              <Input
                id="password"
                autoComplete={
                  mode === "sign-in" ? "current-password" : "new-password"
                }
                minLength={6}
                placeholder="Minimum 6 characters"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>

            <Button
              className="w-full"
              disabled={busy}
              variant="secondary"
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  if (mode === "sign-in") {
                    await signInWithEmailPassword(email.trim(), password);
                  } else {
                    await createAccountWithEmailPassword(email.trim(), password);
                  }
                } catch (nextError) {
                  setError(friendlyFirebaseError(nextError));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Working..." : modeLabel.submit}
            </Button>

            <div className="pt-2 text-sm text-white/70">
              {modeLabel.alternate}{" "}
              <button
                className="font-semibold text-[var(--accent)]"
                type="button"
                onClick={() =>
                  setMode((current) =>
                    current === "sign-in" ? "create-account" : "sign-in",
                  )
                }
              >
                {modeLabel.alternateAction}
              </button>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}

function FeatureCard({
  title,
  body,
}: {
  title: string;
  body: string;
}) {
  return (
    <div className="rounded-[1.5rem] border border-white/[0.08] bg-white/5 p-5">
      <h3 className="text-lg font-semibold text-white">{title}</h3>
      <p className="mt-2 text-sm leading-6 text-white/70">{body}</p>
    </div>
  );
}
