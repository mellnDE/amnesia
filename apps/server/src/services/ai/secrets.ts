import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Encryption of stored secrets (API keys of LLM connections): AES-256-GCM.
 * The key comes from AI_SECRET_KEY (base64, 32 bytes) or from DATA_DIR/secret.key (created on first use, 0600).
 * Format: "v1:<iv>:<tag>:<ciphertext>" (base64url parts).
 */
export class Secrets {
  private key: Buffer | null = null;

  constructor(
    private dataDir: string,
    private configured: string | null,
  ) {}

  private getKey(): Buffer {
    if (this.key) return this.key;
    if (this.configured) {
      const k = Buffer.from(this.configured, 'base64');
      if (k.length !== 32) throw new Error('AI_SECRET_KEY muss 32 Byte (base64) lang sein');
      return (this.key = k);
    }
    const file = path.join(this.dataDir, 'secret.key');
    if (fs.existsSync(file)) {
      const k = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
      if (k.length === 32) return (this.key = k);
    }
    const k = crypto.randomBytes(32);
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(file, k.toString('base64') + '\n', { mode: 0o600 });
    return (this.key = k);
  }

  encrypt(plain: string): string {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.getKey(), iv);
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), data.toString('base64url')].join(':');
  }

  /** Null if the value is malformed, was tampered with or the key changed. */
  decrypt(value: string | null | undefined): string | null {
    if (!value) return null;
    const [v, iv, tag, data] = value.split(':');
    if (v !== 'v1' || !iv || !tag || data === undefined) return null;
    try {
      // Full 16-byte tag only: a shortened tag would make forgeries much cheaper.
      const authTag = Buffer.from(tag, 'base64url');
      if (authTag.length !== 16) return null;
      const d = crypto.createDecipheriv('aes-256-gcm', this.getKey(), Buffer.from(iv, 'base64url'), { authTagLength: 16 });
      d.setAuthTag(authTag);
      return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
}
