"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";

const NAV_ITEMS = [
  { href: "/request", label: "Request" },
  { href: "/subscription", label: "Subscription" },
  { href: "/settings", label: "Settings" },
];

export function StudentShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { userDoc, signOut } = useAuth();

  return (
    <main className="px-4 py-5 md:px-6 md:py-6">
      <div className="page-shell">
        <header className="glass-panel mesh-glow rounded-[1.75rem] px-5 py-4 md:px-6">
          <div className="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.32em] text-[var(--accent)]">
                Uniride Student Web
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <h1 className="text-2xl font-semibold tracking-[-0.04em] text-white">
                  Welcome back{userDoc?.name ? `, ${userDoc.name}` : ""}.
                </h1>
                <span className="rounded-full border border-white/10 bg-white/[0.06] px-3 py-1 font-mono text-[11px] uppercase tracking-[0.2em] text-white/60">
                  student-only
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <nav className="flex flex-wrap gap-2">
                {NAV_ITEMS.map((item) => {
                  const active =
                    pathname === item.href || pathname.startsWith(`${item.href}/`);
                  return (
                    <Link
                      key={item.href}
                      className={[
                        "rounded-full px-4 py-2 text-sm font-medium transition",
                        active
                          ? "bg-[var(--accent)] text-[var(--accent-ink)]"
                          : "border border-white/10 bg-white/4 text-white hover:bg-white/10",
                      ].join(" ")}
                      href={item.href}
                    >
                      {item.label}
                    </Link>
                  );
                })}
              </nav>
              <Button variant="ghost" onClick={() => signOut()}>
                Sign out
              </Button>
            </div>
          </div>
        </header>

        <section className="pt-5 md:pt-6">{children}</section>
      </div>
    </main>
  );
}
