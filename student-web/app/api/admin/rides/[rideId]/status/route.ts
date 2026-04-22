import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import {
  ADMIN_SESSION_COOKIE_NAME,
  getAdminApiBaseUrl,
  getAdminApiSecret,
  verifyAdminSessionToken,
} from "@/lib/admin/session";
import type { AdminRide } from "@/lib/admin/types";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{
    rideId: string;
  }>;
};

export async function POST(request: Request, context: RouteContext) {
  const cookieStore = await cookies();
  const session = verifyAdminSessionToken(
    cookieStore.get(ADMIN_SESSION_COOKIE_NAME)?.value ?? null,
  );
  if (!session) {
    return NextResponse.json({ error: "Admin session required." }, { status: 401 });
  }

  const { rideId } = await context.params;
  const normalizedRideId = rideId.trim();
  if (!normalizedRideId) {
    return NextResponse.json({ error: "Ride ID is required." }, { status: 400 });
  }

  const body = (await request.json().catch(() => null)) as { status?: string } | null;
  const status = body?.status?.trim().toLowerCase();
  if (status !== "cancelled" && status !== "completed") {
    return NextResponse.json(
      { error: "Invalid admin ride status." },
      { status: 400 },
    );
  }

  const upstreamUrl = new URL(
    `/admin/rides/${encodeURIComponent(normalizedRideId)}/status`,
    getAdminApiBaseUrl(),
  );
  const upstreamResponse = await fetch(upstreamUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-uniride-admin-secret": getAdminApiSecret(),
    },
    body: JSON.stringify({ status }),
    cache: "no-store",
  });

  const text = await upstreamResponse.text();
  const payload = tryParseJson(text) as
    | { ok: boolean; ride: AdminRide | null }
    | { error?: string }
    | null;

  if (!upstreamResponse.ok) {
    return NextResponse.json(
      {
        error:
          (payload && "error" in payload && typeof payload.error === "string" && payload.error) ||
          "Failed to update admin ride status.",
      },
      { status: upstreamResponse.status },
    );
  }

  return NextResponse.json(payload ?? { ok: true, ride: null });
}

function tryParseJson(value: string) {
  if (!value) return null;

  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}
