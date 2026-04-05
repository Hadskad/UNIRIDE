import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import {
  ADMIN_SESSION_COOKIE_NAME,
  getAdminApiBaseUrl,
  getAdminApiSecret,
  verifyAdminSessionToken,
} from "@/lib/admin/session";
import type { AdminRideBucket, AdminRideListResponse } from "@/lib/admin/types";

export const runtime = "nodejs";

const ALLOWED_BUCKETS = new Set<AdminRideBucket>(["waiting", "active", "completed"]);

export async function GET(request: Request) {
  const cookieStore = await cookies();
  const session = verifyAdminSessionToken(
    cookieStore.get(ADMIN_SESSION_COOKIE_NAME)?.value ?? null,
  );
  if (!session) {
    return NextResponse.json({ error: "Admin session required." }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const bucket = (searchParams.get("bucket") ?? "waiting").trim().toLowerCase() as AdminRideBucket;
  if (!ALLOWED_BUCKETS.has(bucket)) {
    return NextResponse.json(
      { error: "Invalid admin ride bucket." },
      { status: 400 },
    );
  }

  const limitRaw = Number(searchParams.get("limit"));
  const limit =
    Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.trunc(limitRaw), 200) : 100;

  const upstreamUrl = new URL("/admin/rides", getAdminApiBaseUrl());
  upstreamUrl.searchParams.set("bucket", bucket);
  upstreamUrl.searchParams.set("limit", `${limit}`);

  const upstreamResponse = await fetch(upstreamUrl, {
    method: "GET",
    headers: {
      "x-uniride-admin-secret": getAdminApiSecret(),
    },
    cache: "no-store",
  });

  const text = await upstreamResponse.text();
  const payload = tryParseJson(text) as AdminRideListResponse | { error?: string } | null;

  if (!upstreamResponse.ok) {
    return NextResponse.json(
      {
        error:
          (payload && "error" in payload && typeof payload.error === "string" && payload.error) ||
          "Failed to load admin rides.",
      },
      { status: upstreamResponse.status },
    );
  }

  return NextResponse.json(payload ?? { bucket, rides: [] });
}

function tryParseJson(value: string) {
  if (!value) return null;

  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}
