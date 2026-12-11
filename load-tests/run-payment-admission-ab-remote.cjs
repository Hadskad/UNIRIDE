const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { parseArgs } = require('node:util');

const { decryptEnvelope } = require('./payment-admission-ab-secret.cjs');

function readSecretLine() {
  return new Promise((resolve, reject) => {
    let value = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      value += chunk;
      if (value.length > 256) reject(new Error('Secret input is unexpectedly long.'));
    });
    process.stdin.once('end', () => resolve(value.trim()));
    process.stdin.once('error', reject);
  });
}

function runNode(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: path.resolve(__dirname, '..'),
      env,
      windowsHide: true,
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });
}

async function main() {
  const { values } = parseArgs({ options: {
    profile: { type: 'string' },
    plan: { type: 'string' },
    encrypted: { type: 'string' },
    'generator-id': { type: 'string' },
    'burst-epoch-ms': { type: 'string' },
    'clock-offset-ms': { type: 'string' },
    output: { type: 'string' },
  } });
  for (const name of ['profile', 'plan', 'encrypted', 'generator-id',
    'burst-epoch-ms', 'clock-offset-ms', 'output']) {
    if (values[name] == null) throw new Error(`--${name} is required.`);
  }
  const key = await readSecretLine();
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'uniride-ab-shard-'));
  try {
    const envelope = JSON.parse((await readFile(values.encrypted, 'utf8')).replace(/^\uFEFF/, ''));
    const plaintext = decryptEnvelope(envelope, key);
    const shard = JSON.parse(plaintext.toString('utf8').replace(/^\uFEFF/, ''));
    const plan = JSON.parse((await readFile(values.plan, 'utf8')).replace(/^\uFEFF/, ''));
    const planned = plan.shardFiles?.find((item) => item.generatorIndex === shard.generatorIndex);
    if (!planned || !/^shard-[01]\.json$/.test(planned.file)) {
      throw new Error('Decrypted shard is not assigned by the immutable cell plan.');
    }
    const shardPath = path.join(temporaryDirectory, planned.file);
    await writeFile(shardPath, plaintext, { mode: 0o600, flag: 'wx' });
    plaintext.fill(0);
    const code = await runNode([
      path.resolve(__dirname, 'run-payment-admission-ab-cell.cjs'),
      '--profile', path.resolve(values.profile),
      '--plan', path.resolve(values.plan),
      '--shard', shardPath,
      '--generator-id', values['generator-id'],
      '--burst-epoch-ms', values['burst-epoch-ms'],
      '--clock-offset-ms', values['clock-offset-ms'],
      '--output', path.resolve(values.output),
    ], process.env);
    process.exitCode = code;
  } finally {
    const resolved = path.resolve(temporaryDirectory);
    const temporaryRoot = path.resolve(os.tmpdir()) + path.sep;
    if (!resolved.startsWith(temporaryRoot)) {
      throw new Error('Refusing to clean an unexpected temporary directory.');
    }
    await rm(resolved, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { readSecretLine };
