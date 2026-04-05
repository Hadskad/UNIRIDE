"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { useAuth } from "@/components/auth/auth-provider";
import { LoadingScreen } from "@/components/screens/loading-screen";

export function SignedInGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { isInitializing, user } = useAuth();

  useEffect(() => {
    if (isInitializing) return;
    if (user == null) {
      router.replace("/login");
    }
  }, [isInitializing, router, user]);

  if (isInitializing || user == null) {
    return (
      <LoadingScreen
        title="Checking your account"
        message="Holding the route until your Firebase session is confirmed."
      />
    );
  }

  return <>{children}</>;
}
