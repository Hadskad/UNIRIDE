"use client";

import { useAuth } from "@/components/auth/auth-provider";
import { Panel } from "@/components/ui/panel";
import { Button } from "@/components/ui/button";

export function SettingsOverview() {
  const { signOut, user, userDoc } = useAuth();

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_0.9fr]">
      <Panel
        eyebrow="Profile"
        title="Student account details"
        description="This page reflects the same remote profile document the mobile app reads."
      >
        <dl className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" value={userDoc?.name ?? "Not set"} />
          <Field label="Phone" value={userDoc?.phone ?? "Not set"} />
          <Field label="Role" value={userDoc?.role ?? "student"} />
          <Field label="Email" value={user?.email ?? "No email on file"} />
        </dl>
      </Panel>

      <Panel
        eyebrow="Session"
        title="Access controls"
        description="Only student accounts are allowed through this web shell. Use sign out to switch accounts."
      >
        <Button onClick={() => signOut()}>Sign out</Button>
      </Panel>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[1.35rem] border border-white/10 bg-white/4 p-4">
      <dt className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
        {label}
      </dt>
      <dd className="mt-2 text-lg font-medium text-white">{value}</dd>
    </div>
  );
}
