import { NextResponse } from "next/server";

import {
  ADMIN_SESSION_COOKIE_NAME,
  createAdminSessionToken,
  getAdminSessionMaxAgeSeconds,
  verifyAdminPasscode,
} from "@/lib/admin/session";

export const runtime = "nodejs";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const attemptsByIp = new Map<string, { count: number; resetAt: number }>();

function getClientIp(request: Request) {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    return forwardedFor.split(",")[0]?.trim() || "unknown";
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

function pruneAttempts(nowMs: number) {
  for (const [ip, value] of attemptsByIp.entries()) {
    if (value.resetAt <= nowMs) {
      attemptsByIp.delete(ip);
    }
  }
}

function getAttemptState(ip: string, nowMs: number) {
  pruneAttempts(nowMs);
  const existing = attemptsByIp.get(ip);
  if (existing && existing.resetAt > nowMs) {
    return existing;
  }
  const next = { count: 0, resetAt: nowMs + WINDOW_MS };
  attemptsByIp.set(ip, next);
  return next;
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const nowMs = Date.now();
  const attemptState = getAttemptState(ip, nowMs);

  if (attemptState.count >= MAX_ATTEMPTS) {
    return NextResponse.json(
      {
        error: "Too many admin login attempts. Try again later.",
      },
      { status: 429 },
    );
  }

  const body = (await request.json().catch(() => null)) as { passcode?: string } | null;
  const passcode = body?.passcode?.trim() ?? "";
  if (!passcode || !verifyAdminPasscode(passcode)) {
    attemptState.count += 1;
    return NextResponse.json(
      { error: "Invalid admin passcode." },
      { status: 401 },
    );
  }

  attemptsByIp.delete(ip);

  const response = NextResponse.json({ ok: true });
  response.cookies.set(ADMIN_SESSION_COOKIE_NAME, createAdminSessionToken(nowMs), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: getAdminSessionMaxAgeSeconds(),
  });
  return response;
}

export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set(ADMIN_SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return response;
}
