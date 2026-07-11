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
  timeoutMs?: number;
};

const DEFAULT_API_TIMEOUT_MS = 10_000;

function isStudentRole403(error: unknown) {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    error.payload?.error === "Student role required."
  );
}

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
  const controller = new AbortController();
  const timeoutMs =
    typeof init.timeoutMs === "number" && Number.isFinite(init.timeoutMs) && init.timeoutMs > 0
      ? Math.trunc(init.timeoutMs)
      : DEFAULT_API_TIMEOUT_MS;
  const timeoutId = window.setTimeout(() => {
    controller.abort(new DOMException("Request timed out.", "AbortError"));
  }, timeoutMs);

  const runRequest = async (token: string) => {
    const response = await fetch(url, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body == null ? {} : { "Content-Type": "application/json" }),
      },
      body: init.body == null ? undefined : JSON.stringify(init.body),
      cache: "no-store",
      signal: controller.signal,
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
  };

  try {
    try {
      return await runRequest(token);
    } catch (error) {
      if (!isStudentRole403(error)) {
        throw error;
      }

      const refreshedToken = await user.getIdToken(true);
      return await runRequest(refreshedToken);
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new ApiError("Backend request timed out.", 408, null);
    }
    throw error;
  } finally {
    window.clearTimeout(timeoutId);
  }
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
