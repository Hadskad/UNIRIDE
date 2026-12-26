import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import http from "node:http";

const CONTROL_PREFIX = "/__fault";
const PAYMENT_PATH = "/wallet/pay-driver";
const CLIENT_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const FIREBASE_UID_PATTERN = /^[A-Za-z0-9_-]{6,128}$/;
const PAYMENT_CODE_PATTERN = /^[a-z0-9]{5}$/;
const FORWARDED_REQUEST_HEADERS = new Set([
  "accept",
  "accept-language",
  "authorization",
  "content-type",
  "user-agent",
  "x-request-id",
]);
const FORWARDED_RESPONSE_HEADERS = new Set([
  "cache-control",
  "content-disposition",
  "content-language",
  "content-type",
  "etag",
  "expires",
  "last-modified",
  "location",
  "retry-after",
  "x-request-id",
]);

class HttpError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function sha256(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function identifierHash(value) {
  return sha256(value).slice(0, 16);
}

function tokenMatches(left, right) {
  const leftHash = Buffer.from(sha256(left), "hex");
  const rightHash = Buffer.from(sha256(right), "hex");
  return timingSafeEqual(leftHash, rightHash);
}

function asJsonObject(value) {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
}

function parseJson(buffer, { code = "INVALID_JSON" } = {}) {
  try {
    const parsed = JSON.parse(buffer.toString("utf8"));
    const object = asJsonObject(parsed);
    if (object == null) throw new Error("JSON object required.");
    return object;
  } catch {
    throw new HttpError(400, code, "A valid JSON object is required.");
  }
}

function safeParseJson(buffer) {
  try {
    return asJsonObject(JSON.parse(buffer.toString("utf8")));
  } catch {
    return null;
  }
}

async function readBody(request, limitBytes) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limitBytes) {
      throw new HttpError(413, "REQUEST_TOO_LARGE", "Request body is too large.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function writeJson(response, statusCode, body) {
  if (response.destroyed || response.writableEnded) return;
  const encoded = Buffer.from(JSON.stringify(body));
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    "content-length": encoded.length,
  });
  response.end(encoded);
}

function bearerToken(request) {
  const value = request.headers.authorization;
  if (typeof value !== "string" || !value.startsWith("Bearer ")) return null;
  const token = value.slice("Bearer ".length).trim();
  return token.length === 0 ? null : token;
}

function decodeFirebaseUid(token) {
  try {
    const payload = token?.split(".")[1];
    if (!payload) return null;
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const uid = decoded.user_id ?? decoded.sub;
    return typeof uid === "string" && FIREBASE_UID_PATTERN.test(uid) ? uid : null;
  } catch {
    return null;
  }
}

function validateArmRequest(body, nowMs) {
  const allowed = new Set([
    "expectedStudentUid",
    "expectedAmount",
    "expectedDriverId",
    "expectedPaymentCode",
    "ttlSeconds",
  ]);
  const unknown = Object.keys(body).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw new HttpError(400, "UNKNOWN_ARM_FIELD", `Unknown arm field: ${unknown[0]}.`);
  }

  const expectedStudentUid = String(body.expectedStudentUid ?? "").trim();
  if (!FIREBASE_UID_PATTERN.test(expectedStudentUid)) {
    throw new HttpError(400, "INVALID_STUDENT_UID", "A valid expectedStudentUid is required.");
  }

  const expectedAmount = Number(body.expectedAmount);
  if (!Number.isSafeInteger(expectedAmount) || expectedAmount < 50 || expectedAmount > 5000) {
    throw new HttpError(
      400,
      "INVALID_AMOUNT",
      "expectedAmount must be an integer from 50 to 5000 naira."
    );
  }

  const expectedDriverId =
    typeof body.expectedDriverId === "string" ? body.expectedDriverId.trim() : "";
  const expectedPaymentCode =
    typeof body.expectedPaymentCode === "string"
      ? body.expectedPaymentCode.trim().toLowerCase()
      : "";
  if ((expectedDriverId === "") === (expectedPaymentCode === "")) {
    throw new HttpError(
      400,
      "INVALID_RECIPIENT",
      "Provide exactly one of expectedDriverId or expectedPaymentCode."
    );
  }
  if (
    expectedDriverId !== "" &&
    (!FIREBASE_UID_PATTERN.test(expectedDriverId) || expectedDriverId === expectedStudentUid)
  ) {
    throw new HttpError(400, "INVALID_DRIVER_ID", "expectedDriverId is invalid.");
  }
  if (expectedPaymentCode !== "" && !PAYMENT_CODE_PATTERN.test(expectedPaymentCode)) {
    throw new HttpError(400, "INVALID_PAYMENT_CODE", "expectedPaymentCode is invalid.");
  }

  const ttlSeconds = body.ttlSeconds == null ? 300 : Number(body.ttlSeconds);
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 30 || ttlSeconds > 900) {
    throw new HttpError(400, "INVALID_TTL", "ttlSeconds must be an integer from 30 to 900.");
  }

  return {
    expectedStudentUid,
    expectedAmount,
    expectedDriverId: expectedDriverId || null,
    expectedPaymentCode: expectedPaymentCode || null,
    expiresAtMs: nowMs + ttlSeconds * 1000,
  };
}

function sanitizedFilter(filter) {
  return {
    expectedStudentUidSha256: identifierHash(filter.expectedStudentUid),
    expectedAmount: filter.expectedAmount,
    recipientType: filter.expectedDriverId ? "driverId" : "paymentCode",
    expectedRecipientSha256: identifierHash(
      filter.expectedDriverId ?? filter.expectedPaymentCode
    ),
  };
}

function sanitizedCompletedEvidenceForLog(completed) {
  const { clientRequestId, ...rest } = completed;
  return {
    ...rest,
    clientRequestIdSha256:
      typeof clientRequestId === "string" ? identifierHash(clientRequestId) : null,
  };
}

function routeForLog(pathname) {
  return pathname.startsWith("/wallet/pay-driver/status/")
    ? "/wallet/pay-driver/status/:clientRequestId"
    : pathname;
}

function paymentCandidate(request, body) {
  if (request.method !== "POST") return null;
  const url = new URL(request.url ?? "/", "http://proxy.invalid");
  if (url.pathname !== PAYMENT_PATH) return null;
  const parsed = safeParseJson(body);
  if (parsed == null) return null;
  const clientRequestId = String(parsed.clientRequestId ?? "").trim();
  const amount = Number(parsed.amount);
  const driverId = typeof parsed.driverId === "string" ? parsed.driverId.trim() : null;
  const paymentCode =
    typeof parsed.paymentCode === "string" ? parsed.paymentCode.trim().toLowerCase() : null;
  if (
    !CLIENT_REQUEST_ID_PATTERN.test(clientRequestId) ||
    !Number.isSafeInteger(amount) ||
    (driverId == null) === (paymentCode == null)
  ) {
    return null;
  }
  return {
    studentUid: decodeFirebaseUid(bearerToken(request)),
    clientRequestId,
    amount,
    driverId,
    paymentCode,
  };
}

function candidateMatches(candidate, filter) {
  return (
    candidate != null &&
    candidate.studentUid === filter.expectedStudentUid &&
    candidate.amount === filter.expectedAmount &&
    (filter.expectedDriverId
      ? candidate.driverId === filter.expectedDriverId
      : candidate.paymentCode === filter.expectedPaymentCode)
  );
}

function requestHeaders(request) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (!FORWARDED_REQUEST_HEADERS.has(name) || value == null) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

async function upstreamRequest({ request, body, config, fetchImpl }) {
  const target = new URL(request.url ?? "/", config.upstreamBaseUrl);
  const hasBody = !["GET", "HEAD"].includes(request.method ?? "GET");
  const upstream = await fetchImpl(target, {
    method: request.method,
    headers: requestHeaders(request),
    body: hasBody ? body : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(config.upstreamTimeoutMs),
  });
  return {
    status: upstream.status,
    headers: upstream.headers,
    body: await readFetchBody(upstream, config.responseBodyLimitBytes),
  };
}

async function readFetchBody(response, limitBytes) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > limitBytes) {
    throw new HttpError(
      502,
      "UPSTREAM_RESPONSE_TOO_LARGE",
      "Upstream response exceeded the proxy limit."
    );
  }
  if (response.body == null) return Buffer.alloc(0);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > limitBytes) {
      throw new HttpError(
        502,
        "UPSTREAM_RESPONSE_TOO_LARGE",
        "Upstream response exceeded the proxy limit."
      );
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, length);
}

function forwardUpstreamResponse(response, upstream) {
  if (response.destroyed || response.writableEnded) return;
  const headers = {};
  for (const [name, value] of upstream.headers.entries()) {
    if (FORWARDED_RESPONSE_HEADERS.has(name.toLowerCase())) headers[name] = value;
  }
  headers["content-length"] = upstream.body.length;
  response.writeHead(upstream.status, headers);
  response.end(upstream.body);
}

async function verifyCommittedPayment({
  candidate,
  paymentResponse,
  authorization,
  config,
  fetchImpl,
}) {
  const payment = safeParseJson(paymentResponse.body);
  const txId = typeof payment?.txId === "string" ? payment.txId.trim() : "";
  const resolvedDriverId =
    typeof payment?.driverId === "string" ? payment.driverId.trim() : "";
  if (
    paymentResponse.status !== 200 ||
    payment?.success !== true ||
    txId === "" ||
    resolvedDriverId === "" ||
    Number(payment.amount) !== candidate.amount
  ) {
    return {
      ok: false,
      code: "UPSTREAM_PAYMENT_RESPONSE_NOT_CONFIRMABLE",
      txId: txId || null,
      resolvedDriverId: resolvedDriverId || null,
    };
  }

  const statusUrl = new URL(
    `/wallet/pay-driver/status/${encodeURIComponent(candidate.clientRequestId)}`,
    config.upstreamBaseUrl
  );
  statusUrl.searchParams.set("driverId", resolvedDriverId);
  statusUrl.searchParams.set("amount", String(candidate.amount));
  try {
    const statusResponse = await fetchImpl(statusUrl, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(config.statusTimeoutMs),
    });
    const statusBody = await readFetchBody(statusResponse, config.responseBodyLimitBytes);
    const status = safeParseJson(statusBody);
    const ok =
      statusResponse.status === 200 &&
      status?.status === "successful" &&
      status?.clientRequestId === candidate.clientRequestId &&
      status?.txId === txId &&
      status?.driverId === resolvedDriverId &&
      Number(status?.amount) === candidate.amount;
    return {
      ok,
      code: ok ? "COMMIT_CONFIRMED" : "STATUS_CONFIRMATION_MISMATCH",
      statusCode: statusResponse.status,
      status: typeof status?.status === "string" ? status.status : null,
      txId,
      resolvedDriverId,
    };
  } catch {
    return {
      ok: false,
      code: "STATUS_CONFIRMATION_UNAVAILABLE",
      statusCode: null,
      status: null,
      txId,
      resolvedDriverId,
    };
  }
}

function createJsonLogger(output = process.stdout) {
  return (entry) => output.write(`${JSON.stringify(entry)}\n`);
}

export function createQrLostResponseProxy({
  config,
  fetchImpl = globalThis.fetch,
  logger = createJsonLogger(),
  now = Date.now,
} = {}) {
  if (!config?.upstreamBaseUrl || !config?.controlToken) {
    throw new Error("Proxy config with upstreamBaseUrl and controlToken is required.");
  }
  if (typeof fetchImpl !== "function") throw new Error("fetchImpl is required.");

  let active = null;
  const history = [];

  const log = (event, fields = {}) =>
    logger({
      timestamp: new Date(now()).toISOString(),
      service: "qr-lost-response-proxy",
      event,
      ...fields,
    });

  const finish = (outcome, fields = {}) => {
    if (active == null) return;
    const completed = {
      runId: active.runId,
      armedAt: active.armedAt,
      expiresAt: active.expiresAt,
      completedAt: new Date(now()).toISOString(),
      filter: active.sanitizedFilter,
      outcome,
      ...active.evidence,
      ...fields,
    };
    history.unshift(completed);
    history.splice(config.evidenceHistoryLimit ?? 20);
    active = null;
    log("fault_run_completed", {
      evidence: sanitizedCompletedEvidenceForLog(completed),
    });
  };

  const expireIfNeeded = () => {
    if (active?.phase === "armed" && now() >= active.expiresAtMs) {
      finish("expired_without_match");
    }
  };

  const authorizedControl = (request) => {
    const supplied = request.headers["x-fault-control-token"];
    return typeof supplied === "string" && tokenMatches(supplied, config.controlToken);
  };

  const state = () => {
    expireIfNeeded();
    return {
      environment: config.environment ?? "staging",
      upstream: config.upstreamBaseUrl.origin,
      active:
        active == null
          ? null
          : {
              runId: active.runId,
              phase: active.phase,
              armedAt: active.armedAt,
              expiresAt: active.expiresAt,
              filter: active.sanitizedFilter,
            },
      history: history.map((item) => ({ ...item })),
    };
  };

  const handleControl = async (request, response, pathname) => {
    if (!authorizedControl(request)) {
      writeJson(response, 401, { error: "Control authentication required.", code: "CONTROL_AUTH_REQUIRED" });
      return;
    }
    if (request.method === "GET" && pathname === `${CONTROL_PREFIX}/state`) {
      writeJson(response, 200, state());
      return;
    }
    if (request.method === "POST" && pathname === `${CONTROL_PREFIX}/arm`) {
      expireIfNeeded();
      if (active != null) {
        writeJson(response, 409, { error: "A fault run is already active.", code: "FAULT_ALREADY_ACTIVE" });
        return;
      }
      const body = parseJson(await readBody(request, 16_384), { code: "INVALID_ARM_JSON" });
      const nowMs = now();
      const filter = validateArmRequest(body, nowMs);
      active = {
        runId: randomUUID(),
        phase: "armed",
        armedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(filter.expiresAtMs).toISOString(),
        expiresAtMs: filter.expiresAtMs,
        filter,
        sanitizedFilter: sanitizedFilter(filter),
        evidence: {},
      };
      log("fault_run_armed", { runId: active.runId, filter: active.sanitizedFilter });
      writeJson(response, 201, {
        runId: active.runId,
        phase: active.phase,
        armedAt: active.armedAt,
        expiresAt: active.expiresAt,
        filter: active.sanitizedFilter,
      });
      return;
    }
    if (request.method === "POST" && pathname === `${CONTROL_PREFIX}/disarm`) {
      if (active?.phase === "intercepting") {
        writeJson(response, 409, {
          error: "The matched request is already being verified.",
          code: "FAULT_INTERCEPT_IN_PROGRESS",
        });
        return;
      }
      if (active == null) {
        writeJson(response, 200, { disarmed: false });
        return;
      }
      const runId = active.runId;
      finish("disarmed_by_operator");
      writeJson(response, 200, { disarmed: true, runId });
      return;
    }
    writeJson(response, 404, { error: "Control route not found.", code: "CONTROL_ROUTE_NOT_FOUND" });
  };

  const server = http.createServer(async (request, response) => {
    response.setHeader("server", "digicamp-staging-fault-proxy");
    const requestUrl = new URL(request.url ?? "/", "http://proxy.invalid");
    try {
      if (requestUrl.pathname === "/healthz") {
        writeJson(response, 200, {
          ok: true,
          service: "qr-lost-response-proxy",
          environment: config.environment ?? "staging",
          armed: state().active != null,
        });
        return;
      }
      if (requestUrl.pathname.startsWith(CONTROL_PREFIX)) {
        await handleControl(request, response, requestUrl.pathname);
        return;
      }

      expireIfNeeded();
      const body = ["GET", "HEAD"].includes(request.method ?? "GET")
        ? Buffer.alloc(0)
        : await readBody(request, config.requestBodyLimitBytes);
      const candidate = paymentCandidate(request, body);
      const competingMatch =
        active?.phase === "intercepting" && candidateMatches(candidate, active.filter);
      if (competingMatch) {
        log("competing_payment_request_blocked", {
          runId: active.runId,
          clientRequestIdSha256: identifierHash(candidate.clientRequestId),
        });
        writeJson(response, 409, {
          error: "The controlled payment fault is already processing a matching request.",
          code: "FAULT_MATCH_ALREADY_IN_PROGRESS",
        });
        return;
      }
      const matched =
        active?.phase === "armed" && candidateMatches(candidate, active.filter);
      if (matched) {
        active.phase = "intercepting";
        active.evidence = {
          matchedAt: new Date(now()).toISOString(),
          clientRequestId: candidate.clientRequestId,
          amount: candidate.amount,
          studentUidSha256: identifierHash(candidate.studentUid),
          requestedRecipientSha256: identifierHash(
            candidate.driverId ?? candidate.paymentCode
          ),
        };
        log("payment_request_matched", {
          runId: active.runId,
          clientRequestIdSha256: identifierHash(candidate.clientRequestId),
          amount: candidate.amount,
        });
      }

      const upstream = await upstreamRequest({ request, body, config, fetchImpl });
      if (!matched) {
        forwardUpstreamResponse(response, upstream);
        return;
      }

      active.evidence.upstreamPaymentStatus = upstream.status;
      if (upstream.status !== 200) {
        finish("matching_payment_not_successful", { upstreamPaymentStatus: upstream.status });
        forwardUpstreamResponse(response, upstream);
        return;
      }

      const confirmation = await verifyCommittedPayment({
        candidate,
        paymentResponse: upstream,
        authorization: request.headers.authorization,
        config,
        fetchImpl,
      });
      const confirmationEvidence = {
        confirmationCode: confirmation.code,
        confirmationHttpStatus: confirmation.statusCode ?? null,
        confirmedStatus: confirmation.status ?? null,
        txId: confirmation.txId ?? null,
        resolvedDriverUidSha256: confirmation.resolvedDriverId
          ? identifierHash(confirmation.resolvedDriverId)
          : null,
      };
      if (!confirmation.ok) {
        finish("commit_confirmation_failed_response_forwarded", confirmationEvidence);
        forwardUpstreamResponse(response, upstream);
        return;
      }

      if (response.destroyed || response.socket?.destroyed) {
        finish("client_disconnected_before_confirmation", {
          ...confirmationEvidence,
          commitConfirmedAt: new Date(now()).toISOString(),
        });
        return;
      }

      const droppedAt = new Date(now()).toISOString();
      finish("commit_confirmed_response_dropped", {
        ...confirmationEvidence,
        commitConfirmedAt: droppedAt,
        responseDroppedAt: droppedAt,
      });
      response.destroy();
    } catch (error) {
      if (active?.phase === "intercepting") {
        finish("proxy_error_before_confirmed_drop", {
          errorCode: error?.code ?? error?.name ?? "PROXY_ERROR",
        });
      }
      if (error instanceof HttpError) {
        writeJson(response, error.statusCode, { error: error.message, code: error.code });
        return;
      }
      log("proxy_request_failed", {
        method: request.method,
        path: routeForLog(requestUrl.pathname),
        errorCode: error?.name ?? "PROXY_ERROR",
      });
      writeJson(response, 502, { error: "Staging fault proxy request failed.", code: "PROXY_UPSTREAM_FAILED" });
    }
  });

  server.keepAliveTimeout = 5_000;
  server.headersTimeout = 30_000;
  server.requestTimeout = 35_000;

  return { server, state };
}

export { createJsonLogger, decodeFirebaseUid, identifierHash };
