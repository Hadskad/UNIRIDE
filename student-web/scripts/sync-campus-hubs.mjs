import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(scriptDir, "..");
const sourcePath = path.resolve(appRoot, "..", "data", "pickup_hubs.json");
const outputPath = path.resolve(appRoot, "lib", "data", "campus-hubs.generated.json");

function fail(message) {
  throw new Error(`sync-campus-hubs: ${message}`);
}

function asTrimmedString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function asFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeHub(raw, index) {
  if (typeof raw !== "object" || raw == null) {
    fail(`Entry at index ${index} must be an object.`);
  }

  const id = asTrimmedString(raw.id);
  const name = asTrimmedString(raw.name);
  const lat = asFiniteNumber(raw.lat);
  const lng = asFiniteNumber(raw.lng);
  const enabled = typeof raw.enabled === "boolean" ? raw.enabled : true;
  const pickupEnabled = typeof raw.pickupEnabled === "boolean" ? raw.pickupEnabled : true;
  const destinationEnabled =
    typeof raw.destinationEnabled === "boolean" ? raw.destinationEnabled : true;
  const sortOrder = Number.isInteger(raw.sortOrder) ? raw.sortOrder : 0;

  if (!id) fail(`Entry at index ${index} is missing a valid id.`);
  if (!name) fail(`Entry at index ${index} is missing a valid name.`);
  if (lat == null || lat < -90 || lat > 90) {
    fail(`Entry "${id}" has an invalid latitude.`);
  }
  if (lng == null || lng < -180 || lng > 180) {
    fail(`Entry "${id}" has an invalid longitude.`);
  }

  return {
    id,
    name,
    lat,
    lng,
    enabled,
    pickupEnabled,
    destinationEnabled,
    sortOrder,
  };
}

async function main() {
  const raw = await readFile(sourcePath, "utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    fail("pickup_hubs.json must contain an array.");
  }

  const normalized = parsed.map(normalizeHub).sort((left, right) => {
    if (left.sortOrder !== right.sortOrder) {
      return left.sortOrder - right.sortOrder;
    }
    return left.name.localeCompare(right.name, "en", { sensitivity: "base" });
  });

  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
}

await main();
