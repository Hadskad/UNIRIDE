import { getFirebaseAuth } from "@/lib/firebase/client";
import { getPublicEnv } from "@/lib/env";

type JsonRecord = Record<string, unknown>;

export class ApiError extends Error {
  status: number;
  payload: JsonRecord | null;

  constructor(message: string, status: number, payload: JsonRecord | null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

type ApiRequestInit = {
  method?: "GET" | "POST";
  body?: unknown;
};

export async function apiRequest<TResponse>(
  path: string,
  init: ApiRequestInit = {},
) {
  const auth = getFirebaseAuth();
  const user = auth.currentUser;
  if (user == null) {
    throw new ApiError("You must be signed in to call the backend.", 401, null);
  }

  const token = await user.getIdToken();
  const url = `${getPublicEnv().apiBaseUrl}${path.startsWith("/") ? path : `/${path}`}`;

  const response = await fetch(url, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body == null ? {} : { "Content-Type": "application/json" }),
    },
    body: init.body == null ? undefined : JSON.stringify(init.body),
    cache: "no-store",
  });

  const text = await response.text();
  const payload = text.length > 0 ? tryParseJson(text) : null;

  if (!response.ok) {
    const message =
      (payload && typeof payload.error === "string" && payload.error) ||
      `Backend request failed with status ${response.status}.`;
    throw new ApiError(message, response.status, payload);
  }

  if (!text.length) {
    return null as TResponse;
  }

  return (payload as TResponse) ?? (text as TResponse);
}

function tryParseJson(value: string): JsonRecord | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (typeof parsed === "object" && parsed != null) {
      return parsed as JsonRecord;
    }
    return null;
  } catch {
    return null;
  }
}
