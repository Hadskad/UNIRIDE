const { chmod, link, mkdtemp, rm } = require("node:fs/promises");
const path = require("node:path");
const { DatabaseSync, backup } = require("node:sqlite");

async function backupJournal(source, destination) {
  const output = path.resolve(destination);
  if (path.resolve(source) === output) throw new Error("Source and destination must differ.");
  const directory = await mkdtemp(path.join(path.dirname(output), ".payout-backup-"));
  try {
    const staging = path.join(directory, "journal.sqlite");
    const journal = new DatabaseSync(source, { readOnly: true });
    try {
      await backup(journal, staging);
    } finally {
      journal.close();
    }
    const restored = new DatabaseSync(staging, { readOnly: true });
    try {
      const result = restored.prepare("PRAGMA quick_check").get();
      if (result?.quick_check !== "ok") throw new Error("SQLite backup failed its integrity check.");
      restored.prepare("SELECT idempotency_key FROM payout_operations LIMIT 0").all();
    } finally {
      restored.close();
    }
    // Publish the verified backup atomically and refuse to replace an existing backup.
    await chmod(staging, 0o600);
    await link(staging, output);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const [source, destination] = process.argv.slice(2);
  if (!source || !destination || process.argv.length !== 4) {
    process.stderr.write("Usage: node backup-journal.js SOURCE DESTINATION\n");
    process.exitCode = 1;
  } else {
    backupJournal(source, destination).catch((error) => {
      process.stderr.write(error.message + "\n");
      process.exitCode = 1;
    });
  }
}

module.exports = { backupJournal };

