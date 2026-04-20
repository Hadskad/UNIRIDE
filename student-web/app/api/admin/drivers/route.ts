import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import {
  ADMIN_SESSION_COOKIE_NAME,
  getAdminApiBaseUrl,
  getAdminApiSecret,
  verifyAdminSessionToken,
} from "@/lib/admin/session";
import type { AdminDriverListResponse } from "@/lib/admin/types";

export const runtime = "nodejs";

export async function GET() {
  const cookieStore = await cookies();
  const session = verifyAdminSessionToken(
    cookieStore.get(ADMIN_SESSION_COOKIE_NAME)?.value ?? null,
  );
  if (!session) {
    return NextResponse.json({ error: "Admin session required." }, { status: 401 });
  }

  const upstreamUrl = new URL("/admin/drivers", getAdminApiBaseUrl());
  const upstreamResponse = await fetch(upstreamUrl, {
    method: "GET",
    headers: {
      "x-uniride-admin-secret": getAdminApiSecret(),
    },
    cache: "no-store",
  });

  const text = await upstreamResponse.text();
  const payload = tryParseJson(text) as AdminDriverListResponse | { error?: string } | null;

  if (!upstreamResponse.ok) {
    return NextResponse.json(
      {
        error:
          (payload && "error" in payload && typeof payload.error === "string" && payload.error) ||
          "Failed to load admin drivers.",
      },
      { status: upstreamResponse.status },
    );
  }

  return NextResponse.json(payload ?? { drivers: [] });
}

function tryParseJson(value: string) {
  if (!value) return null;

  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}
