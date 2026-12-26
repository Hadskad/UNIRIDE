const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repositoryRoot = path.resolve(__dirname, "..", "..");
const windows = process.platform === "win32";
const firebaseArguments = [
  "emulators:exec",
  "--config",
  "firebase.json",
  "--project",
  "demo-uniride-funding",
  "--only",
  "firestore",
  "node --require ./server/test-support/wallet-config.cjs --test --test-concurrency=1 server/test/firestore-wallet-activity-rules.test.js server/test/funding-firestore-integration.test.js server/test/permanent-funding-firestore-integration.test.js server/test/qr-payment-firestore-integration.test.js server/test/wallet-close-firestore-integration.test.js server/test/wallet-integrity-firestore-integration.test.js",
];

function resolveFirebaseCli() {
  const candidates = [
    path.join(
      __dirname,
      "..",
      "node_modules",
      "firebase-tools",
      "lib",
      "bin",
      "firebase.js"
    ),
  ];
  if (windows && process.env.APPDATA) {
    candidates.push(
      path.join(
        process.env.APPDATA,
        "npm",
        "node_modules",
        "firebase-tools",
        "lib",
        "bin",
        "firebase.js"
      )
    );
  }
  if (!windows) {
    const npmRoot = spawnSync("npm", ["root", "--global"], {
      encoding: "utf8",
      shell: false,
    });
    if (npmRoot.status === 0) {
      candidates.push(
        path.join(
          npmRoot.stdout.trim(),
          "firebase-tools",
          "lib",
          "bin",
          "firebase.js"
        )
      );
    }
  }
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

const firebaseCli = resolveFirebaseCli();
if (firebaseCli == null) {
  process.stderr.write(
    "Firebase CLI is required. Install firebase-tools before running emulator tests.\n"
  );
  process.exit(1);
}

const result = spawnSync(process.execPath, [firebaseCli, ...firebaseArguments], {
  cwd: repositoryRoot,
  env: process.env,
  shell: false,
  stdio: "inherit",
});

if (result.error) {
  process.stderr.write(`Unable to start the Firebase CLI: ${result.error.message}\n`);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
