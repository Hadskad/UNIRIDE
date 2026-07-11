const fs = require("fs");
const os = require("os");
const path = require("path");

const { createSqliteStores } = require("../storage/sqliteStores");

function createJsonResponseCapture() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    header(name, value) {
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

function createTestNotificationService() {
  return {
    async notifyNearbyRidersNewRequest() {},
    async sweepWaitingRideNotifications() {},
    startRideRequestNotificationSweep() {
      return () => {};
    },
    async notifyDriverAvailabilityCatchUp() {},
    async notifyStudentRideAccepted() {},
    async notifyStudentGraceWindowStarted() {},
    async notifyStudentRideStatus() {},
    async notifyStudentScheduledRideEvent() {},
  };
}

function createTempSqliteStores() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uniride-server-test-"));
  const dbPath = path.join(dir, "uniride.db");
  const previousDbPath = process.env.UNIRIDE_DB_PATH;
  process.env.UNIRIDE_DB_PATH = dbPath;
  const stores = createSqliteStores({ logger: createTestLogger() });

  return {
    stores,
    dbPath,
    dir,
    cleanup() {
      try {
        stores.close();
      } catch (_) {}
      if (previousDbPath == null) {
        delete process.env.UNIRIDE_DB_PATH;
      } else {
        process.env.UNIRIDE_DB_PATH = previousDbPath;
      }
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {}
    },
  };
}

module.exports = {
  createTempSqliteStores,
  createTestLogger,
  createTestNotificationService,
  invokeHandler,
};
