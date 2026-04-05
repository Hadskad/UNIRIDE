import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const ADMIN_SESSION_COOKIE_NAME = "uniride_admin_session";
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

type AdminSessionPayload = {
  scope: "admin";
  issuedAtMs: number;
  expiresAtMs: number;
};

function requiredServerEnv(name: string, value: string | undefined) {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return trimmed;
}

function getAdminPasscode() {
  return requiredServerEnv("ADMIN_PANEL_PASSCODE", process.env.ADMIN_PANEL_PASSCODE);
}

function getAdminSessionSecret() {
  return requiredServerEnv("ADMIN_SESSION_SECRET", process.env.ADMIN_SESSION_SECRET);
}

export function getAdminApiSecret() {
  return requiredServerEnv("UNIRIDE_ADMIN_API_SECRET", process.env.UNIRIDE_ADMIN_API_SECRET);
}

export function getAdminApiBaseUrl() {
  return requiredServerEnv("NEXT_PUBLIC_API_BASE_URL", process.env.NEXT_PUBLIC_API_BASE_URL);
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest();
}

function safeCompare(expected: string, received: string) {
  const expectedHash = sha256(expected);
  const receivedHash = sha256(received);
  return (
    expectedHash.length === receivedHash.length &&
    timingSafeEqual(expectedHash, receivedHash)
  );
}

function base64UrlEncode(value: string) {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  return Buffer.from(padded, "base64").toString("utf8");
}

function signPayload(payload: string) {
  return createHmac("sha256", getAdminSessionSecret()).update(payload).digest("base64url");
}

export function verifyAdminPasscode(passcode: string) {
  const provided = passcode.trim();
  if (!provided) return false;
  return safeCompare(getAdminPasscode(), provided);
}

export function createAdminSessionToken(nowMs = Date.now()) {
  const payload: AdminSessionPayload = {
    scope: "admin",
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + ADMIN_SESSION_TTL_MS,
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = signPayload(encodedPayload);
  return `${encodedPayload}.${signature}`;
}

export function verifyAdminSessionToken(token: string | undefined | null) {
  if (!token) return null;

  const [encodedPayload, providedSignature] = token.split(".");
  if (!encodedPayload || !providedSignature) return null;

  const expectedSignature = signPayload(encodedPayload);
  const expectedBuffer = Buffer.from(expectedSignature, "utf8");
  const providedBuffer = Buffer.from(providedSignature, "utf8");
  if (
    expectedBuffer.length !== providedBuffer.length ||
    !timingSafeEqual(expectedBuffer, providedBuffer)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(encodedPayload)) as Partial<AdminSessionPayload>;
    if (
      parsed.scope !== "admin" ||
      typeof parsed.issuedAtMs !== "number" ||
      typeof parsed.expiresAtMs !== "number" ||
      parsed.expiresAtMs <= Date.now()
    ) {
      return null;
    }

    return parsed as AdminSessionPayload;
  } catch {
    return null;
  }
}

export function getAdminSessionMaxAgeSeconds() {
  return Math.floor(ADMIN_SESSION_TTL_MS / 1000);
}
