"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/ui/panel";

export function AdminLogin() {
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <main className="px-4 py-10 md:px-6">
      <div className="page-shell max-w-3xl">
        <Panel
          eyebrow="Admin"
          title="Operations access"
          description="Enter the admin passcode to view live student ride activity without using the rider app."
        >
          <form
            className="space-y-5"
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              setError(null);

              try {
                const response = await fetch("/api/admin/session", {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({ passcode }),
                });

                const payload = (await response.json().catch(() => null)) as
                  | { error?: string }
                  | null;
                if (!response.ok) {
                  throw new Error(payload?.error || "Admin login failed.");
                }

                window.location.reload();
              } catch (nextError) {
                setError(
                  nextError instanceof Error
                    ? nextError.message
                    : "Admin login failed.",
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            {error ? (
              <p className="rounded-2xl border border-[rgba(255,107,99,0.24)] bg-[rgba(255,107,99,0.08)] px-4 py-3 text-sm text-white">
                {error}
              </p>
            ) : null}

            <div className="space-y-2">
              <label className="block text-sm font-medium text-white" htmlFor="admin-passcode">
                Admin passcode
              </label>
              <Input
                id="admin-passcode"
                autoComplete="current-password"
                placeholder="Enter passcode"
                type="password"
                value={passcode}
                onChange={(event) => setPasscode(event.target.value)}
              />
            </div>

            <div className="flex flex-wrap gap-3">
              <Button disabled={busy || passcode.trim().length === 0} type="submit">
                {busy ? "Checking..." : "Open admin panel"}
              </Button>
            </div>
          </form>
        </Panel>
      </div>
    </main>
  );
}
