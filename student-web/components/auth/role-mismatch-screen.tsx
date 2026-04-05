"use client";

import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";

export function RoleMismatchScreen({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const router = useRouter();

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="page-shell max-w-2xl">
        <section className="glass-panel mesh-glow rounded-[2rem] p-8 md:p-10">
          <p className="font-mono text-xs uppercase tracking-[0.3em] text-[var(--accent)]">
            Student-only restriction
          </p>
          <h1 className="mt-4 text-4xl font-semibold tracking-[-0.04em] text-white">
            Rider accounts cannot use the web app.
          </h1>
          <p className="mt-5 max-w-xl text-base leading-7 text-white/70">
            This web experience is reserved for students. If you signed in with a rider account,
            keep using the mobile app instead.
          </p>

          <div className="mt-8 flex flex-wrap gap-3">
            <Button
              onClick={async () => {
                await onSignOut();
                router.replace("/login");
              }}
            >
              Sign out
            </Button>
            <Button variant="ghost" onClick={() => router.replace("/login")}>
              Back to login
            </Button>
          </div>
        </section>
      </div>
    </main>
  );
}
