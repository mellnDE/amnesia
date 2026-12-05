/**
 * 2.37: generates an ed25519 keypair for signing trusted modules.
 *
 *   npm run module:keygen -- --out keys/dev
 *     → keys/dev.priv.pem (mode 0o600)
 *     → keys/dev.pub.pem
 */
import { createHash, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface GeneratedKeypair {
  privPath: string;
  pubPath: string;
  publicKeyPem: string;
  fingerprint: string;
  keyId: string;
}

export function generateModuleKeypair(prefix: string): GeneratedKeypair {
  const resolved = path.resolve(prefix);
  const privPath = `${resolved}.priv.pem`;
  const pubPath = `${resolved}.pub.pem`;
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const fingerprint = createHash('sha256').update(spkiDer).digest('hex');
  const keyId = fingerprint.slice(0, 16);

  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(privPath, privPem, { mode: 0o600 });
  fs.chmodSync(privPath, 0o600);
  fs.writeFileSync(pubPath, pubPem, { mode: 0o644 });

  return { privPath, pubPath, publicKeyPem: pubPem, fingerprint, keyId };
}

function main(argv: string[]): number {
  const args = argv.flatMap((a) => (a.startsWith('--out=') ? ['--out', a.slice(6)] : [a]));
  const outIdx = args.indexOf('--out');
  const prefix = outIdx >= 0 ? args.splice(outIdx, 2)[1] : args[0];
  if (!prefix || (outIdx >= 0 && args.length > 0) || (outIdx < 0 && args.length > 1) || prefix.startsWith('-')) {
    console.error('Aufruf: npm run module:keygen -- --out <pfad-praefix>');
    return 2;
  }
  const res = generateModuleKeypair(prefix);
  console.log(`Privater Schlüssel:     ${res.privPath} (0600)`);
  console.log(`Öffentlicher Schlüssel: ${res.pubPath}`);
  console.log(`Key-ID:                 ${res.keyId}`);
  console.log(`Fingerprint (SHA-256):  ${res.fingerprint}`);
  return 0;
}

function isMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isMain()) process.exitCode = main(process.argv.slice(2));
