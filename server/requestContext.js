const { AsyncLocalStorage } = require("async_hooks");
const { randomUUID } = require("crypto");

const requestContextStorage = new AsyncLocalStorage();

function normalizeRequestId(value) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : randomUUID();
}

function runWithRequestContext(context, callback) {
  const nextContext = {
    ...context,
    requestId: normalizeRequestId(context?.requestId),
  };
  return requestContextStorage.run(nextContext, callback);
}

function getRequestContext() {
  return requestContextStorage.getStore() ?? null;
}

function getRequestId() {
  return getRequestContext()?.requestId ?? null;
}

module.exports = {
  getRequestContext,
  getRequestId,
  normalizeRequestId,
  runWithRequestContext,
};
