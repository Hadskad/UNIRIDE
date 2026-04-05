export type PendingBillingCheckout = {
  billingEmail: string | null;
  startedAtMs: number;
};

const PENDING_BILLING_CHECKOUT_KEY = "uniride:student-web:billing:pending:v1";
const PENDING_BILLING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value != null;
}

export function validateBillingEmail(value: string) {
  const email = value.trim().toLowerCase();
  if (!email) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export function readPendingBillingCheckout(): PendingBillingCheckout | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(PENDING_BILLING_CHECKOUT_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return null;

    const startedAtMs =
      typeof parsed.startedAtMs === "number" && Number.isFinite(parsed.startedAtMs)
        ? parsed.startedAtMs
        : null;
    if (startedAtMs == null) return null;

    if (Date.now() - startedAtMs > PENDING_BILLING_MAX_AGE_MS) {
      clearPendingBillingCheckout();
      return null;
    }

    const billingEmail =
      typeof parsed.billingEmail === "string" && parsed.billingEmail.trim().length > 0
        ? parsed.billingEmail.trim().toLowerCase()
        : null;

    return {
      billingEmail,
      startedAtMs,
    };
  } catch {
    return null;
  }
}

export function writePendingBillingCheckout(value: PendingBillingCheckout) {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.setItem(PENDING_BILLING_CHECKOUT_KEY, JSON.stringify(value));
  } catch {}
}

export function clearPendingBillingCheckout() {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.removeItem(PENDING_BILLING_CHECKOUT_KEY);
  } catch {}
}
