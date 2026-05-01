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
      raw: safeJsonStringify(error) ?? null,
    };
  }

  return {
    message: String(error),
  };
}

module.exports = {
  formatError,
  formatErrorForLog,
};
