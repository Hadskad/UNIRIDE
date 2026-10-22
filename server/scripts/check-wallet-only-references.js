const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..", "..");
const failures = [];

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function rejectExisting(relativePath) {
  if (fs.existsSync(path.join(root, relativePath))) {
    failures.push(`${relativePath} must not exist in the wallet-only repository.`);
  }
}

function rejectText(relativePath, expressions) {
  const absolutePath = path.join(root, relativePath);
  if (!fs.existsSync(absolutePath)) return;
  const source = read(relativePath);
  for (const expression of expressions) {
    if (expression.test(source)) {
      failures.push(`${relativePath} contains forbidden reference ${expression}.`);
    }
  }
}

for (const removedPath of [
  "student-web",
  "supabase",
  "archive",
  "lib/map",
  "lib/screens",
  "server/storage",
  "server/worker",
]) {
  rejectExisting(removedPath);
}

rejectText("pubspec.yaml", [
  /^\s*(supabase_flutter|flutter_map|flutter_map_mbtiles|latlong2|geolocator|sqflite|hive_ce|hive_ce_flutter):/m,
]);
rejectText("server/package.json", [
  /@supabase\/supabase-js/,
  /better-sqlite3/,
  /"pg"\s*:/,
  /campaign-worker/,
]);
rejectText("server/server.js", [
  /(?:app|router)\.(?:get|post|put|patch|delete)\(\s*["']\/(?:rides?|locations?|pickups?)(?:\/|["'])/,
  /billingController|rideController|pickupController|driverController/,
]);
for (const renderFile of ["render.staging.yaml", "render.production.yaml"]) {
  rejectText(renderFile, [
    /SUPABASE_/,
    /HYBRID_/,
    /uniride-(?:campaign-worker|student-web)/,
    /UNIRIDE_STORAGE/,
  ]);
}
rejectExisting(".github/workflows/student-web-ci.yml");
rejectExisting(".github/workflows/supabase-ci.yml");

if (failures.length > 0) {
  console.error("Wallet-only reference gate failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log("Wallet-only reference gate passed.");
}
