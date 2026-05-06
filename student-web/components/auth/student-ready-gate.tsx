"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { useAuth } from "@/components/auth/auth-provider";
import { LoadingScreen } from "@/components/screens/loading-screen";

export function StudentReadyGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { isInitializing, claimsDebugSummary, claimsSyncPending, user, isStudentReady } = useAuth();

  useEffect(() => {
    if (isInitializing) return;
    if (user == null) {
      router.replace("/login");
      return;
    }
    if (!isStudentReady) {
      router.replace("/onboarding");
    }
  }, [isInitializing, isStudentReady, router, user]);

  if (isInitializing || claimsSyncPending || user == null || !isStudentReady) {
    return (
      <LoadingScreen
        title="Preparing your student dashboard"
        message={
          claimsSyncPending
            ? `Your student role is still syncing. ${claimsDebugSummary}`
            : "Checking your onboarding status before opening the protected app shell."
        }
      />
    );
  }

  return <>{children}</>;
}
