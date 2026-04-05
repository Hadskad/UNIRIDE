"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/ui/panel";
import {
  clearPendingBillingCheckout,
  readPendingBillingCheckout,
  validateBillingEmail,
  writePendingBillingCheckout,
} from "@/lib/billing-checkout";
import {
  cancelSubscription,
  createSubscribeSession,
  type BillingStatus,
  getBillingStatus,
  getRideEntitlement,
  refreshSubscription,
  type RideEntitlement,
} from "@/lib/api/student-api";
import { formatNaira, formatTimestamp } from "@/lib/formatters";

type NoticeTone = "info" | "success" | "warning" | "error";

type NoticeState = {
  tone: NoticeTone;
  message: string;
} | null;

type LoadMode = "initial" | "refresh";

export function SubscriptionOverview() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const [billing, setBilling] = useState<BillingStatus | null>(null);
  const [entitlement, setEntitlement] = useState<RideEntitlement | null>(null);
  const [billingEmail, setBillingEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeState>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [returnProcessing, setReturnProcessing] = useState(false);
  const handledReturnRef = useRef<string | null>(null);

  const statusPresentation = useMemo(
    () => getStatusPresentation(billing),
    [billing],
  );
  const canContinueToRequest = entitlement?.blocked === false;

  useEffect(() => {
    let active = true;

    async function load(mode: LoadMode) {
      if (mode === "initial") {
        setLoading(true);
      } else {
        setBusy(true);
      }
      setError(null);

      try {
        const [nextBilling, nextEntitlement] = await Promise.all([
          getBillingStatus(),
          getRideEntitlement(),
        ]);

        if (!active) return;

        setBilling(nextBilling);
        setEntitlement(nextEntitlement);
        setBillingEmail((current) =>
          chooseBillingEmail({
            currentValue: current,
            nextBillingEmail: nextBilling.billingEmail,
            userEmail: user?.email,
          }),
        );

        if (mode === "initial") {
          const pending = readPendingBillingCheckout();
          const reason = searchParams.get("reason");
          if (reason === "ride_limit" && nextEntitlement.blocked) {
            setNotice({
              tone: "warning",
              message:
                "Your free ride limit has been reached. Activate your subscription here to continue requesting rides.",
            });
          } else if (pending) {
            setNotice({
              tone: "info",
              message:
                "If you already completed payment on Flutterwave, use Refresh Status below to verify your access.",
            });
          }
        }
      } catch (nextError) {
        if (!active) return;
        setError(
          nextError instanceof Error
            ? nextError.message
            : "Could not load billing details right now.",
        );
      } finally {
        if (!active) return;
        if (mode === "initial") {
          setLoading(false);
        } else {
          setBusy(false);
        }
      }
    }

    void load("initial");

    return () => {
      active = false;
    };
  }, [searchParams, user?.email]);

  useEffect(() => {
    const isBillingReturn = searchParams.get("billingReturn") === "1";
    const returnKey = searchParams.toString();

    if (!isBillingReturn || handledReturnRef.current === returnKey) {
      return;
    }

    handledReturnRef.current = returnKey;

    let active = true;

    async function handleReturn() {
      setReturnProcessing(true);
      setBusy(true);
      setError(null);
      setNotice({
        tone: "info",
        message: "Verifying your Flutterwave payment and refreshing subscription access...",
      });

      try {
        const [nextBilling, nextEntitlement] = await Promise.all([
          refreshSubscription(),
          getRideEntitlement(),
        ]);

        if (!active) return;

        setBilling(nextBilling);
        setEntitlement(nextEntitlement);
        setBillingEmail((current) =>
          chooseBillingEmail({
            currentValue: current,
            nextBillingEmail: nextBilling.billingEmail,
            userEmail: user?.email,
          }),
        );
        clearPendingBillingCheckout();
        setNotice(
          noticeFromBillingReturn({
            queryStatus: searchParams.get("status"),
            billing: nextBilling,
            entitlement: nextEntitlement,
          }),
        );
      } catch (nextError) {
        if (!active) return;
        setError(
          nextError instanceof Error
            ? nextError.message
            : "Could not verify your payment return right now.",
        );
        setNotice({
          tone: "warning",
          message:
            "We could not confirm the payment automatically yet. Try Refresh Status in a moment.",
        });
      } finally {
        if (!active) return;
        setBusy(false);
        setReturnProcessing(false);
        router.replace("/subscription", { scroll: false });
      }
    }

    void handleReturn();

    return () => {
      active = false;
    };
  }, [router, searchParams, user?.email]);

  if (loading) {
    return (
      <Panel
        eyebrow="Phase 9"
        title="Subscription"
        description="Loading your billing status and ride access from the shared backend."
      >
        <p className="text-sm text-white/70">Loading billing status...</p>
      </Panel>
    );
  }

  if (error && billing == null && entitlement == null) {
    return (
      <Panel
        eyebrow="Phase 9"
        title="Subscription"
        description="The student web app uses the same Flutterwave-backed billing flow as the existing app."
      >
        <Alert tone="error">{error}</Alert>
        <div className="mt-5 flex flex-wrap gap-3">
          <Button disabled={busy} onClick={() => window.location.reload()}>
            Retry
          </Button>
          <Link
            className="inline-flex items-center justify-center rounded-full border border-white/10 bg-white/[0.08] px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/[0.12]"
            href="/request"
          >
            Back to request
          </Link>
        </div>
      </Panel>
    );
  }

  const currentBilling = billing ?? {
    status: "inactive",
    billingEmail: null,
    hasActiveSubscription: false,
    hasSubscriptionAccess: false,
    currentPeriodEnd: null,
    startedAt: null,
    cancelledAt: null,
    amountNaira: entitlement?.billingMonthlyAmountNaira ?? 1000,
  };
  const amountNaira = entitlement?.billingMonthlyAmountNaira ?? currentBilling.amountNaira;
  const primaryActionLabel = getPrimaryActionLabel(currentBilling);

  return (
    <div className="grid gap-5 xl:grid-cols-[1.08fr_0.92fr]">
      <Panel
        eyebrow="Phase 9"
        title="Billing and subscription"
        description="Checkout, refresh, and cancellation now run through the same Flutterwave-backed billing flow used by the mobile app."
      >
        {notice ? <Alert tone={notice.tone}>{notice.message}</Alert> : null}
        {error ? <Alert tone="error">{error}</Alert> : null}

        <div className="mt-6 grid gap-4 md:grid-cols-[1.05fr_0.95fr]">
          <div className="rounded-[1.6rem] border border-white/10 bg-white/[0.04] p-5">
            <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
              Uniride Pro
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <h3 className="text-3xl font-semibold tracking-[-0.04em] text-white">
                {formatNaira(amountNaira)} / month
              </h3>
              <span
                className={[
                  "rounded-full px-3 py-1 font-mono text-[11px] uppercase tracking-[0.2em]",
                  statusPresentation.badgeClassName,
                ].join(" ")}
              >
                {statusPresentation.label}
              </span>
            </div>
            <p className="mt-4 max-w-xl text-sm leading-7 text-white/70">
              {statusPresentation.description}
            </p>
            <p className="mt-4 text-sm leading-7 text-white/70">
              {entitlement?.blocked
                ? "Your request flow is currently blocked until subscription access is restored."
                : "Your ride request flow is currently open."}
            </p>
          </div>

          <div className="rounded-[1.6rem] border border-white/10 bg-white/[0.04] p-5">
            <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
              Billing email
            </p>
            <p className="mt-3 text-sm leading-6 text-white/70">
              Flutterwave requires the email address you want the subscription tied to.
            </p>
            <div className="mt-4 space-y-3">
              <Input
                autoComplete="email"
                inputMode="email"
                placeholder="name@example.com"
                value={billingEmail}
                onChange={(event) => setBillingEmail(event.target.value)}
              />
              <p className="text-sm leading-6 text-white/70">
                We reuse your saved billing email when available and update it after successful checkout refresh.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-6 rounded-[1.6rem] border border-white/10 bg-white/[0.04] p-5">
          <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
            Actions
          </p>
          <p className="mt-3 text-sm leading-7 text-white/70">
            {returnProcessing
              ? "Refreshing status after Flutterwave return."
              : statusPresentation.actionMessage}
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            {primaryActionLabel ? (
              <Button
                disabled={busy}
                onClick={async () => {
                  setError(null);

                  if (currentBilling.hasActiveSubscription) {
                    const confirmed = window.confirm(
                      "Cancel renewal? Your current paid access will remain active until the end of the paid period.",
                    );
                    if (!confirmed) return;

                    setBusy(true);
                    try {
                      const [nextBilling, nextEntitlement] = await Promise.all([
                        cancelSubscription(),
                        getRideEntitlement(),
                      ]);

                      setBilling(nextBilling);
                      setEntitlement(nextEntitlement);
                      setNotice({
                        tone: "info",
                        message:
                          "Subscription renewal cancelled. Your current paid access remains active until the end of the period.",
                      });
                    } catch (nextError) {
                      setError(
                        nextError instanceof Error
                          ? nextError.message
                          : "Could not cancel subscription right now.",
                      );
                    } finally {
                      setBusy(false);
                    }
                    return;
                  }

                  const nextBillingEmail = validateBillingEmail(billingEmail);
                  if (nextBillingEmail == null) {
                    setError("Enter a valid billing email before continuing to Flutterwave.");
                    return;
                  }

                  setBusy(true);
                  try {
                    const session = await createSubscribeSession(nextBillingEmail);
                    writePendingBillingCheckout({
                      billingEmail: nextBillingEmail,
                      startedAtMs: Date.now(),
                    });
                    window.location.assign(session.checkoutUrl);
                  } catch (nextError) {
                    setError(
                      nextError instanceof Error
                        ? nextError.message
                        : "Could not start Flutterwave checkout right now.",
                    );
                    setBusy(false);
                  }
                }}
              >
                {busy ? "Working..." : primaryActionLabel}
              </Button>
            ) : null}

            <Button
              disabled={busy}
              variant="secondary"
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const [nextBilling, nextEntitlement] = await Promise.all([
                    refreshSubscription(),
                    getRideEntitlement(),
                  ]);

                  setBilling(nextBilling);
                  setEntitlement(nextEntitlement);
                  setBillingEmail((current) =>
                    chooseBillingEmail({
                      currentValue: current,
                      nextBillingEmail: nextBilling.billingEmail,
                      userEmail: user?.email,
                    }),
                  );
                  if (nextBilling.hasSubscriptionAccess || !nextEntitlement.blocked) {
                    clearPendingBillingCheckout();
                  }
                  setNotice({
                    tone: nextBilling.hasSubscriptionAccess ? "success" : "info",
                    message: nextBilling.hasSubscriptionAccess
                      ? "Subscription access refreshed successfully."
                      : "Billing status refreshed. If your payment just completed, give Flutterwave a moment and try again.",
                  });
                } catch (nextError) {
                  setError(
                    nextError instanceof Error
                      ? nextError.message
                      : "Could not refresh subscription status right now.",
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Refreshing..." : "Refresh status"}
            </Button>

            {canContinueToRequest ? (
              <Link
                className="inline-flex items-center justify-center rounded-full border border-white/10 bg-white/[0.08] px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/[0.12]"
                href="/request"
              >
                Continue to request ride
              </Link>
            ) : null}
          </div>
        </div>
      </Panel>

      <div className="space-y-5">
        <Panel
          eyebrow="Status"
          title="Current billing details"
          description="This reflects the authenticated `/billing/status` and `/ride-entitlement` responses."
        >
          <dl className="grid gap-4 sm:grid-cols-2">
            <Metric label="Subscription status" value={currentBilling.status} />
            <Metric label="Subscription access" value={currentBilling.hasSubscriptionAccess ? "Active" : "Inactive"} />
            <Metric
              label="Billing email"
              value={currentBilling.billingEmail?.trim() || "Not set"}
            />
            <Metric label="Current plan" value={formatNaira(amountNaira)} />
            <Metric
              label="Current period end"
              value={formatTimestamp(currentBilling.currentPeriodEnd)}
            />
            <Metric
              label="Cancelled at"
              value={formatTimestamp(currentBilling.cancelledAt)}
            />
          </dl>
        </Panel>

        <Panel
          eyebrow="Entitlement"
          title="Ride access"
          description="Billing and ride entitlement are refreshed together so blocked students can resume requesting rides without signing out."
        >
          <dl className="grid gap-4 sm:grid-cols-2">
            <Metric
              label="Completed rides"
              value={`${entitlement?.completedRides ?? 0}`}
            />
            <Metric
              label="Remaining free rides"
              value={`${entitlement?.remainingFreeRides ?? 0}`}
            />
            <Metric
              label="Blocked"
              value={entitlement?.blocked ? "Yes" : "No"}
            />
            <Metric
              label="Paywall disabled"
              value={entitlement?.paywallDisabled ? "Yes" : "No"}
            />
          </dl>
        </Panel>
      </div>
    </div>
  );
}

function chooseBillingEmail({
  currentValue,
  nextBillingEmail,
  userEmail,
}: {
  currentValue: string;
  nextBillingEmail: string | null;
  userEmail: string | null | undefined;
}) {
  const current = currentValue.trim();
  if (current.length > 0) return current;

  const billingEmail = nextBillingEmail?.trim();
  if (billingEmail) return billingEmail;

  const pending = readPendingBillingCheckout();
  if (pending?.billingEmail) return pending.billingEmail;

  const authedEmail = userEmail?.trim();
  return authedEmail ?? "";
}

function getPrimaryActionLabel(billing: BillingStatus) {
  const normalized = billing.status.trim().toLowerCase();
  if (normalized === "active") return "Cancel renewal";
  if (normalized === "pending") return null;
  if (normalized === "cancelled" && billing.hasSubscriptionAccess) return null;
  if (normalized === "past_due") return "Retry subscription";
  return "Subscribe";
}

function noticeFromBillingReturn({
  queryStatus,
  billing,
  entitlement,
}: {
  queryStatus: string | null;
  billing: BillingStatus;
  entitlement: RideEntitlement;
}) {
  const normalizedQueryStatus = queryStatus?.trim().toLowerCase() ?? "";

  if (billing.hasSubscriptionAccess || !entitlement.blocked) {
    return {
      tone: "success" as const,
      message:
        "Payment verification completed. Your ride access is available again. Continue to the request screen whenever you are ready.",
    };
  }

  if (
    normalizedQueryStatus === "failed" ||
    normalizedQueryStatus === "cancelled" ||
    normalizedQueryStatus === "canceled" ||
    normalizedQueryStatus === "abandoned" ||
    normalizedQueryStatus === "expired" ||
    normalizedQueryStatus === "error"
  ) {
    return {
      tone: "error" as const,
      message:
        "Flutterwave reported that the checkout did not complete successfully. You can retry the subscription flow below.",
    };
  }

  return {
    tone: "info" as const,
    message:
      "Your payment return was received, but access is still pending verification. Use Refresh Status in a moment if it does not update automatically.",
  };
}

function getStatusPresentation(billing: BillingStatus | null) {
  const normalized = billing?.status.trim().toLowerCase() ?? "inactive";

  if (normalized === "active") {
    return {
      label: "Active",
      badgeClassName: "bg-[rgba(54,179,126,0.18)] text-[#8ff0b7]",
      description: "Your subscription is active and recurring monthly.",
      actionMessage:
        "You can cancel renewal at any time. Your current paid access remains available until the end of the active period.",
    };
  }

  if (normalized === "pending") {
    return {
      label: "Pending",
      badgeClassName: "bg-[rgba(243,195,84,0.18)] text-[var(--accent)]",
      description: "Your payment is still being verified.",
      actionMessage:
        "If you already completed Flutterwave checkout, use Refresh Status below until access becomes active.",
    };
  }

  if (normalized === "past_due") {
    return {
      label: "Past due",
      badgeClassName: "bg-[rgba(255,160,82,0.18)] text-[#ffc18f]",
      description: "Your latest renewal payment did not succeed.",
      actionMessage:
        "Retry the subscription payment to restore recurring access and remove the paywall.",
    };
  }

  if (normalized === "cancelled" && billing?.hasSubscriptionAccess) {
    return {
      label: "Cancelled",
      badgeClassName: "bg-[rgba(74,144,226,0.18)] text-[#9fcfff]",
      description:
        "Renewal is cancelled, but your current paid access remains active until the end of the current period.",
      actionMessage:
        "No further charges will occur unless you subscribe again after your current access ends.",
    };
  }

  if (normalized === "cancelled") {
    return {
      label: "Cancelled",
      badgeClassName: "bg-[rgba(191,148,255,0.18)] text-[#d7b9ff]",
      description: "Your subscription is cancelled and no longer active.",
      actionMessage:
        "Subscribe again to restore unlimited access once your free rides are exhausted.",
    };
  }

  return {
    label: "Inactive",
    badgeClassName: "bg-white/[0.08] text-white/80",
    description: "You do not have an active subscription yet.",
    actionMessage:
      "Subscribe here whenever you need to restore unlimited access after your free rides are exhausted.",
  };
}

function Alert({
  tone,
  children,
}: {
  tone: NoticeTone;
  children: React.ReactNode;
}) {
  const className =
    tone === "success"
      ? "border-[rgba(54,179,126,0.28)] bg-[rgba(54,179,126,0.12)] text-[#d8ffe7]"
      : tone === "warning"
        ? "border-[rgba(243,195,84,0.24)] bg-[rgba(243,195,84,0.12)] text-white"
        : tone === "error"
          ? "border-[rgba(255,107,99,0.24)] bg-[rgba(255,107,99,0.08)] text-white"
          : "border-white/10 bg-white/[0.06] text-white";

  return (
    <p className={`rounded-2xl border px-4 py-3 text-sm leading-6 ${className}`}>
      {children}
    </p>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[1.4rem] border border-white/10 bg-white/[0.04] p-5">
      <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-white/60">
        {label}
      </p>
      <p className="mt-3 text-base font-medium text-white">{value}</p>
    </div>
  );
}
