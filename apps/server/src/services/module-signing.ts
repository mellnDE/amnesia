import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { badRequest } from '../errors.js';

export const MODULE_SIG_FILE = 'module.sig';
const MAX_SIG_BYTES = 256 * 1024;
const SHA256_RE = /^[0-9a-f]{64}$/;

export interface ModuleSignatureFile {
  version: 1;
  algorithm: 'ed25519';
  keyId: string;
  files: Record<string, string>;
  signature: string;
}

export interface VerifyModuleResult {
  present: boolean;
  valid: boolean;
  keyId: string | null;
  keyName: string | null;
  error?: string;
}

/** Deterministic canonical JSON payload signed/verified by ed25519. */
export function canonicalPayload(keyId: string, files: Record<string, string>): Buffer {
  const sorted: Record<string, string> = {};
  for (const k of Object.keys(files).sort()) {
    sorted[k] = files[k];
  }
  return Buffer.from(JSON.stringify({ version: 1, algorithm: 'ed25519', keyId, files: sorted }), 'utf8');
}

/** Collects SHA-256 hashes of all regular files in `dir` (excluding root `module.sig`), refusing symlinks. */
async function hashDirectoryFiles(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (rel: string) => {
    const full = rel ? path.join(dir, rel) : dir;
    const entries = await fs.readdir(full, { withFileTypes: true });
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) throw new Error(`Symlinks sind in signierten Modulen nicht erlaubt: ${p}`);
      if (e.isDirectory()) {
        await walk(p);
      } else if (e.isFile()) {
        if (p === MODULE_SIG_FILE) continue;
        const data = await fs.readFile(path.join(dir, p));
        out.set(p, createHash('sha256').update(data).digest('hex'));
      } else {
        throw new Error(`Ungültiger Dateieintrag im Modul: ${p}`);
      }
    }
  };
  await walk('');
  return out;
}

/** Signs precomputed SHA-256 file hashes using an ed25519 PKCS#8 private key PEM. */
export function signFileHashes(files: Record<string, string>, keyId: string, privateKeyPem: string): ModuleSignatureFile {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') {
    throw badRequest('Nur ed25519-Schlüssel werden unterstützt');
  }
  const sorted: Record<string, string> = {};
  for (const k of Object.keys(files).sort()) sorted[k] = files[k];
  const payload = canonicalPayload(keyId, sorted);
  const signature = sign(null, payload, key).toString('base64');
  return {
    version: 1,
    algorithm: 'ed25519',
    keyId,
    files: sorted,
    signature,
  };
}

/** Hashes all files in `dir` (excluding `module.sig`) and returns the signed `module.sig` object. */
export async function signModuleDirectory(dir: string, keyId: string, privateKeyPem: string): Promise<ModuleSignatureFile> {
  const map = await hashDirectoryFiles(dir);
  const files: Record<string, string> = {};
  for (const k of [...map.keys()].sort()) files[k] = map.get(k)!;
  return signFileHashes(files, keyId, privateKeyPem);
}

/** Verifies `module.sig` inside an unpacked module directory against a trusted public key lookup. */
export async function verifyModuleDirectory(
  dir: string,
  lookupKey: (keyId: string) => { publicKeyPem: string; name: string } | null,
): Promise<VerifyModuleResult> {
  const sigPath = path.join(dir, MODULE_SIG_FILE);
  const st = await fs.lstat(sigPath).catch(() => null);
  if (!st) return { present: false, valid: false, keyId: null, keyName: null };
  if (st.isSymbolicLink() || !st.isFile()) {
    return { present: true, valid: false, keyId: null, keyName: null, error: 'module.sig ist keine reguläre Datei' };
  }
  if (st.size > MAX_SIG_BYTES) {
    return { present: true, valid: false, keyId: null, keyName: null, error: 'module.sig ist zu groß' };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(sigPath, 'utf8'));
  } catch {
    return { present: true, valid: false, keyId: null, keyName: null, error: 'module.sig ist kein gültiges JSON' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { present: true, valid: false, keyId: null, keyName: null, error: 'module.sig hat ein ungültiges Format' };
  }
  const r = raw as Record<string, unknown>;
  if (
    r.version !== 1 ||
    r.algorithm !== 'ed25519' ||
    typeof r.keyId !== 'string' ||
    !r.keyId ||
    r.keyId.length > 128 ||
    typeof r.signature !== 'string' ||
    !r.signature ||
    !r.files ||
    typeof r.files !== 'object' ||
    Array.isArray(r.files)
  ) {
    return { present: true, valid: false, keyId: typeof r.keyId === 'string' ? r.keyId : null, keyName: null, error: 'module.sig hat ein ungültiges Format' };
  }
  const sigFiles = new Map<string, string>();
  const cleanFiles: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.files as Record<string, unknown>)) {
    if (
      !k ||
      k === '__proto__' ||
      k === 'constructor' ||
      k === 'prototype' ||
      k === MODULE_SIG_FILE ||
      k.startsWith('/') ||
      k.includes('\\') ||
      k.includes('\0') ||
      typeof v !== 'string' ||
      !SHA256_RE.test(v)
    ) {
      return { present: true, valid: false, keyId: r.keyId, keyName: null, error: 'module.sig enthält ungültige Dateieinträge' };
    }
    sigFiles.set(k, v);
    cleanFiles[k] = v;
  }

  const key = lookupKey(r.keyId);
  if (!key) {
    return { present: true, valid: false, keyId: r.keyId, keyName: null, error: 'Unbekannter Signaturschlüssel' };
  }

  let diskFiles: Map<string, string>;
  try {
    diskFiles = await hashDirectoryFiles(dir);
  } catch (e) {
    return { present: true, valid: false, keyId: r.keyId, keyName: key.name, error: e instanceof Error ? e.message : 'Fehler beim Prüfen der Moduldateien' };
  }

  if (diskFiles.size !== sigFiles.size) {
    return { present: true, valid: false, keyId: r.keyId, keyName: key.name, error: 'Signierte Dateiliste stimmt nicht mit Paketinhalt überein' };
  }
  for (const [k, hash] of diskFiles) {
    const expected = sigFiles.get(k);
    if (!expected || expected !== hash) {
      return { present: true, valid: false, keyId: r.keyId, keyName: key.name, error: `Datei „${k}“ stimmt nicht mit der Signatur überein` };
    }
  }

  let ok = false;
  try {
    const pub = createPublicKey(key.publicKeyPem);
    ok = verify(null, canonicalPayload(r.keyId, cleanFiles), pub, Buffer.from(r.signature, 'base64'));
  } catch {
    ok = false;
  }
  if (!ok) {
    return { present: true, valid: false, keyId: r.keyId, keyName: key.name, error: 'ed25519-Signatur ist ungültig' };
  }
  return { present: true, valid: true, keyId: r.keyId, keyName: key.name };
}

/** Validates an ed25519 SPKI public key PEM, returning canonical PEM and SHA-256 SPKI DER fingerprint. */
export function validateEd25519PublicKey(pem: string): { publicKeyPem: string; fingerprint: string } {
  let key;
  try {
    key = createPublicKey(pem);
  } catch {
    throw badRequest('Ungültiger öffentlicher Schlüssel (PEM erwartet)');
  }
  if (key.asymmetricKeyType !== 'ed25519') {
    throw badRequest('Nur ed25519-Schlüssel werden unterstützt');
  }
  const spkiDer = key.export({ type: 'spki', format: 'der' });
  const publicKeyPem = key.export({ type: 'spki', format: 'pem' }).toString();
  const fingerprint = createHash('sha256').update(spkiDer).digest('hex');
  return { publicKeyPem, fingerprint };
}
