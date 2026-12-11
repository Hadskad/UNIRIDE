const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const { readFile, writeFile } = require('node:fs/promises');
const { parseArgs } = require('node:util');

const ALGORITHM = 'aes-256-gcm';
const AAD = Buffer.from('uniride-payment-admission-ab-shard-v1', 'utf8');

function decodeKey(value) {
  const text = String(value ?? '').trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) {
    throw new Error('LOAD_TEST_AB_SHARD_KEY_B64 must be 32 random bytes in base64url.');
  }
  const key = Buffer.from(text, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== text) {
    throw new Error('LOAD_TEST_AB_SHARD_KEY_B64 encoding is invalid.');
  }
  return key;
}

function encryptBuffer(plaintext, keyValue, random = randomBytes) {
  const key = decodeKey(keyValue);
  const iv = random(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  key.fill(0);
  return {
    schemaVersion: 1,
    envelopeType: 'payment-admission-ab-secret-shard',
    algorithm: ALGORITHM,
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  };
}

function decryptEnvelope(envelope, keyValue) {
  if (envelope?.schemaVersion !== 1 ||
      envelope.envelopeType !== 'payment-admission-ab-secret-shard' ||
      envelope.algorithm !== ALGORITHM) {
    throw new Error('Encrypted shard envelope is invalid.');
  }
  const key = decodeKey(keyValue);
  try {
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(envelope.iv, 'base64url'));
    decipher.setAAD(AAD);
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64url')),
      decipher.final(),
    ]);
  } finally {
    key.fill(0);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    encrypt: { type: 'string' },
    decrypt: { type: 'string' },
    output: { type: 'string' },
  } });
  if ((!values.encrypt && !values.decrypt) || (values.encrypt && values.decrypt) || !values.output) {
    throw new Error('Use exactly one of --encrypt or --decrypt, plus --output.');
  }
  const keyValue = process.env.LOAD_TEST_AB_SHARD_KEY_B64;
  if (values.encrypt) {
    const plaintext = await readFile(values.encrypt);
    const envelope = encryptBuffer(plaintext, keyValue);
    await writeFile(values.output, `${JSON.stringify(envelope)}\n`, {
      encoding: 'utf8', mode: 0o600, flag: 'wx',
    });
    return;
  }
  const envelope = JSON.parse((await readFile(values.decrypt, 'utf8')).replace(/^\uFEFF/, ''));
  const plaintext = decryptEnvelope(envelope, keyValue);
  await writeFile(values.output, plaintext, { mode: 0o600, flag: 'wx' });
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { decodeKey, decryptEnvelope, encryptBuffer };
