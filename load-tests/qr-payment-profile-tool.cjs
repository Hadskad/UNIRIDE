const path = require('node:path');
const { parseArgs } = require('node:util');
const {
  expectedPaymentCount,
  phaseDefinitions,
  readProfile,
} = require('../server/loadTest/qrPaymentLoad');

async function main() {
  const { values } = parseArgs({ options: {
    profile: { type: 'string', default: path.resolve(__dirname, 'qr-payment-profile.json') },
  } });
  const { profile, sha256 } = await readProfile(values.profile);
  process.stdout.write(JSON.stringify({
    profilePath: path.resolve(values.profile),
    profileSha256: sha256,
    mode: profile.mode,
    expectedPaymentCount: expectedPaymentCount(profile),
    phases: phaseDefinitions(profile).map(({ name, count, measured }) => ({ name, count, measured })),
    minimumStudents: profile.minimumStudents,
    driverCount: profile.driverCount,
  }, null, 2) + '\n');
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
