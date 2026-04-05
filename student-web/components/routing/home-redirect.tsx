"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { useAuth } from "@/components/auth/auth-provider";
import { LoadingScreen } from "@/components/screens/loading-screen";
import { clearCachedActiveRide, readCachedActiveRide, writeCachedActiveRide } from "@/lib/active-ride";
import { getCurrentRide } from "@/lib/api/student-api";

export function HomeRedirect() {
  const router = useRouter();
  const { isInitializing, user, isStudentReady, needsOnboarding, roleMismatch } = useAuth();
  const [message, setMessage] = useState(
    "Matching your authentication state to the correct student-only route.",
  );

  useEffect(() => {
    if (isInitializing) return;
    const currentUser = user;
    if (currentUser == null) {
      router.replace("/login");
      return;
    }
    const currentUid = currentUser.uid;
    if (isStudentReady) {
      let active = true;

      async function resumeOrRoute() {
        const cachedRide = readCachedActiveRide(currentUid);
        setMessage(
          cachedRide
            ? "Checking whether your last ride is still active before opening the dashboard."
            : "Checking whether you already have an active ride before opening the dashboard.",
        );

        try {
          const response = await getCurrentRide();
          if (!active) return;

          const ride = response.ride;
          const rideId = ride?.rideId ?? ride?.id ?? null;
          if (ride && rideId) {
            writeCachedActiveRide({
              uid: currentUid,
              rideId,
              status: ride.status,
            });
            router.replace(`/ride/${rideId}`);
            return;
          }

          clearCachedActiveRide(currentUid);
          router.replace("/request");
        } catch {
          if (!active) return;

          if (cachedRide) {
            router.replace(`/ride/${cachedRide.rideId}`);
            return;
          }

          router.replace("/request");
        }
      }

      void resumeOrRoute();

      return () => {
        active = false;
      };
    }
    if (needsOnboarding || roleMismatch) {
      router.replace("/onboarding");
    }
  }, [isInitializing, isStudentReady, needsOnboarding, roleMismatch, router, user]);

  return (
    <LoadingScreen
      title="Routing your session"
      message={message}
    />
  );
}
