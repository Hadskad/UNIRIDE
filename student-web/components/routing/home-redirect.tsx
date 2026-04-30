"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { useAuth } from "@/components/auth/auth-provider";
import { LoadingScreen } from "@/components/screens/loading-screen";
import { clearCachedActiveRide, readCachedActiveRide, writeCachedActiveRide } from "@/lib/active-ride";
import { getCurrentRide } from "@/lib/api/student-api";

const ROUTE_FALLBACK_TIMEOUT_MS = 12_000;

type RouteBootstrapStage =
  | "restoring_auth"
  | "loading_profile"
  | "checking_active_ride"
  | "fallback";

function logRouteEvent(event: string, data?: Record<string, unknown>) {
  console.info("[student-web][routing]", {
    event,
    ...(data ?? {}),
  });
}

function warnRouteEvent(event: string, data?: Record<string, unknown>) {
  console.warn("[student-web][routing]", {
    event,
    ...(data ?? {}),
  });
}

export function HomeRedirect() {
  const router = useRouter();
  const {
    isAuthLoading,
    isUserDocLoading,
    isInitializing,
    user,
    isStudentReady,
    needsOnboarding,
    claimsSyncPending,
    roleMismatch,
  } = useAuth();
  const [isCheckingActiveRide, setIsCheckingActiveRide] = useState(false);
  const [isFallbackRouting, setIsFallbackRouting] = useState(false);
  const latestStateRef = useRef({
    user,
    isStudentReady,
    needsOnboarding,
    claimsSyncPending,
    roleMismatch,
  });
  const hasNavigatedRef = useRef(false);

  const navigate = useCallback(
    (path: string, reason: string, data?: Record<string, unknown>) => {
      if (hasNavigatedRef.current) return;
      hasNavigatedRef.current = true;
      logRouteEvent("route_selected", {
        path,
        reason,
        ...(data ?? {}),
      });
      router.replace(path);
    },
    [router],
  );

  useEffect(() => {
    latestStateRef.current = {
      user,
      isStudentReady,
      needsOnboarding,
      claimsSyncPending,
      roleMismatch,
    };
  }, [claimsSyncPending, isStudentReady, needsOnboarding, roleMismatch, user]);

  useEffect(() => {
    logRouteEvent("bootstrap_started");
  }, []);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      if (hasNavigatedRef.current) return;

      const latest = latestStateRef.current;
      setIsFallbackRouting(true);
      warnRouteEvent("fallback_timeout_fired", {
        hasUser: latest.user != null,
        isStudentReady: latest.isStudentReady,
        needsOnboarding: latest.needsOnboarding,
        claimsSyncPending: latest.claimsSyncPending,
        roleMismatch: latest.roleMismatch,
      });

      if (latest.user == null) {
        navigate("/login", "timeout_no_user");
        return;
      }

      if (latest.needsOnboarding || latest.claimsSyncPending || latest.roleMismatch) {
        navigate("/onboarding", "timeout_onboarding_or_role_mismatch", {
          uid: latest.user.uid,
        });
        return;
      }

      const cachedRide = readCachedActiveRide(latest.user.uid);
      if (cachedRide) {
        navigate(`/ride/${cachedRide.rideId}`, "timeout_cached_active_ride", {
          uid: latest.user.uid,
          rideId: cachedRide.rideId,
        });
        return;
      }

      navigate("/request", "timeout_safe_request_fallback", {
        uid: latest.user.uid,
      });
    }, ROUTE_FALLBACK_TIMEOUT_MS);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [navigate]);

  useEffect(() => {
    if (isInitializing) return;
    const currentUser = user;
    if (currentUser == null) {
      navigate("/login", "no_user_after_initialization");
      return;
    }
    const currentUid = currentUser.uid;
    if (isStudentReady) {
      let active = true;

      async function resumeOrRoute() {
        const cachedRide = readCachedActiveRide(currentUid);
        setIsCheckingActiveRide(true);
        logRouteEvent("active_ride_lookup_started", {
          uid: currentUid,
          hasCachedRide: cachedRide != null,
          cachedRideId: cachedRide?.rideId ?? null,
        });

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
            logRouteEvent("active_ride_lookup_succeeded", {
              uid: currentUid,
              rideId,
              status: ride.status,
            });
            navigate(`/ride/${rideId}`, "active_ride_found", {
              uid: currentUid,
              rideId,
              status: ride.status,
            });
            return;
          }

          clearCachedActiveRide(currentUid);
          logRouteEvent("active_ride_lookup_succeeded", {
            uid: currentUid,
            rideId: null,
            status: null,
          });
          navigate("/request", "no_active_ride_found", {
            uid: currentUid,
          });
        } catch (error) {
          if (!active) return;
          warnRouteEvent("active_ride_lookup_failed", {
            uid: currentUid,
            message: error instanceof Error ? error.message : "Unknown error",
            hasCachedRide: cachedRide != null,
            cachedRideId: cachedRide?.rideId ?? null,
          });

          if (cachedRide) {
            navigate(`/ride/${cachedRide.rideId}`, "active_ride_lookup_failed_using_cache", {
              uid: currentUid,
              rideId: cachedRide.rideId,
            });
            return;
          }

          navigate("/request", "active_ride_lookup_failed_request_fallback", {
            uid: currentUid,
          });
        } finally {
          if (!active) return;
          setIsCheckingActiveRide(false);
        }
      }

      void resumeOrRoute();

      return () => {
        active = false;
      };
    }
    if (needsOnboarding || claimsSyncPending || roleMismatch) {
      navigate("/onboarding", roleMismatch ? "role_mismatch" : "needs_onboarding", {
        uid: currentUid,
      });
    }
  }, [claimsSyncPending, isInitializing, isStudentReady, navigate, needsOnboarding, roleMismatch, user]);

  const stage: RouteBootstrapStage = isFallbackRouting
    ? "fallback"
    : isAuthLoading
      ? "restoring_auth"
      : user != null && isUserDocLoading
        ? "loading_profile"
        : isCheckingActiveRide
          ? "checking_active_ride"
          : "restoring_auth";

  const message = (() => {
    switch (stage) {
      case "restoring_auth":
        return "Restoring your sign-in session.";
      case "loading_profile":
        return "Loading your student profile.";
      case "checking_active_ride":
        return "Checking whether you already have an active ride before opening the dashboard.";
      case "fallback":
        return "Still working, opening the safest route soon.";
      default:
        return "Matching your authentication state to the correct student-only route.";
    }
  })();

  return (
    <LoadingScreen
      title="Routing your session"
      message={message}
    />
  );
}
