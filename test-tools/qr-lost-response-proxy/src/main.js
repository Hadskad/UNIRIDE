import { loadConfig } from "./config.js";
import { createQrLostResponseProxy } from "./proxy.js";

const config = loadConfig();
const { server } = createQrLostResponseProxy({ config });

server.listen(config.port, "0.0.0.0", () => {
  process.stdout.write(
    `${JSON.stringify({
      timestamp: new Date().toISOString(),
      service: "qr-lost-response-proxy",
      event: "proxy_started",
      environment: config.environment,
      port: config.port,
      upstream: config.upstreamBaseUrl.origin,
    })}\n`
  );
});

function shutdown(signal) {
  process.stdout.write(
    `${JSON.stringify({
      timestamp: new Date().toISOString(),
      service: "qr-lost-response-proxy",
      event: "proxy_stopping",
      signal,
    })}\n`
  );
  server.close((error) => {
    process.exitCode = error ? 1 : 0;
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
