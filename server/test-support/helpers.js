function createJsonResponseCapture() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    header(name, value) {
      this.headers[name] = value;
      return this;
    },
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    sendStatus(code) {
      this.statusCode = code;
      this.body = undefined;
      return this;
    },
  };
}

async function invokeHandler(handler, { body, params, query, user, headers } = {}) {
  const req = {
    body: body ?? {},
    params: params ?? {},
    query: query ?? {},
    user: user ?? null,
    headers: headers ?? {},
    method: "POST",
    path: "/test",
    get(name) {
      return this.headers?.[name];
    },
  };
  const res = createJsonResponseCapture();
  await handler(req, res);
  return res;
}

function createTestLogger() {
  return {
    info() {},
    debug() {},
    warn() {},
    error() {},
  };
}

module.exports = {
  createTestLogger,
  invokeHandler,
};
