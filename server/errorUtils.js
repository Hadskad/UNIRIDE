function safeJsonStringify(value) {
  try {
    return JSON.stringify(value);
  } catch (_) {
    return null;
  }
}

function formatError(error) {
  if (!error) return "Unknown error";
  if (error instanceof Error) {
    return error.stack || error.message || error.name || "Unknown error";
  }
  if (typeof error === "string") {
    return error;
  }
  if (typeof error === "object") {
    const parts = [
      error.message,
      error.code,
      error.details,
      error.hint,
    ].filter((part) => typeof part === "string" && part.trim().length > 0);

    if (parts.length > 0) {
      return parts.join(" | ");
    }

    return safeJsonStringify(error) ?? Object.prototype.toString.call(error);
  }
  return String(error);
}

function formatErrorForLog(error) {
  if (!error) {
    return { message: "Unknown error" };
  }

  if (error instanceof Error) {
    return {
      name: error.name ?? null,
      message: error.message ?? "Unknown error",
      stack: error.stack ?? null,
      code: error.code ?? null,
      details: error.details ?? null,
      hint: error.hint ?? null,
      status: error.status ?? error.statusCode ?? null,
      provider: error.provider ?? null,
      providerType: error.providerErrorType ?? null,
      operation: error.providerOperation ?? null,
    };
  }

  if (typeof error === "string") {
    return { message: error };
  }

  if (typeof error === "object") {
    return {
      name: error.name ?? null,
      message: error.message ?? formatError(error),
      code: error.code ?? null,
      details: error.details ?? null,
      hint: error.hint ?? null,
      status: error.status ?? error.statusCode ?? null,
      provider: error.provider ?? null,
      providerType: error.providerErrorType ?? null,
      operation: error.providerOperation ?? null,
      raw: safeJsonStringify(error) ?? null,
    };
  }

  return {
    message: String(error),
  };
}

function toErrorLogFields(error, prefix = "error") {
  const normalized = formatErrorForLog(error);
  const capitalizedPrefix = prefix.charAt(0).toUpperCase() + prefix.slice(1);

  return {
    [`${prefix}Message`]: normalized.message ?? null,
    [`${prefix}Code`]: normalized.code ?? null,
    [`${prefix}Details`]: normalized.details ?? null,
    [`${prefix}Hint`]: normalized.hint ?? null,
    [`${prefix}Status`]: normalized.status ?? null,
    [`${prefix}Provider`]: normalized.provider ?? null,
    [`${prefix}ProviderType`]: normalized.providerType ?? null,
    [`${prefix}Operation`]: normalized.operation ?? null,
    [`${prefix}Name`]: normalized.name ?? null,
    [`${prefix}Stack`]: normalized.stack ?? null,
    [`${prefix}Raw`]: normalized.raw ?? null,
    [`formatted${capitalizedPrefix}`]: formatError(error),
  };
}

module.exports = {
  formatError,
  formatErrorForLog,
  toErrorLogFields,
};
