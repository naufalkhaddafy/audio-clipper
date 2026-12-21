import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);

const PASSWORD_KEY_LEN = 64;
const GCM_IV_LEN = 12;

function deriveEncryptionKey(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

/**
 * Hashes a user password using Node native `scrypt` with a 16-byte random salt.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('base64url');
  const derived = (await scrypt(password, salt, PASSWORD_KEY_LEN)) as Buffer;
  return `scrypt$${salt}$${derived.toString('base64url')}`;
}

/**
 * Verifies a password against a stored `scrypt$salt$hash` string in constant time.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;

  const salt = parts[1]!;
  const expectedBase64 = parts[2]!;
  const expected = Buffer.from(expectedBase64, 'base64url');
  const actual = (await scrypt(password, salt, expected.length)) as Buffer;

  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

/**
 * Encrypts a sensitive API key at rest using AES-256-GCM.
 * Envelope format: `v1:<iv_b64url>:<authTag_b64url>:<ciphertext_b64url>`
 */
export function encryptSecret(plaintext: string, encryptionKey: string): string {
  const key = deriveEncryptionKey(encryptionKey);
  const iv = randomBytes(GCM_IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `v1:${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

/**
 * Decrypts an AES-256-GCM envelope created by `encryptSecret`.
 */
export function decryptSecret(envelope: string, encryptionKey: string): string {
  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted secret format.');
  }

  const key = deriveEncryptionKey(encryptionKey);
  const iv = Buffer.from(parts[1]!, 'base64url');
  const authTag = Buffer.from(parts[2]!, 'base64url');
  const ciphertext = Buffer.from(parts[3]!, 'base64url');

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Produces a safe display mask for an API key without exposing the secret.
 * Example: `gsk_ab12...9f2a` -> `gsk_••••9f2a`
 */
export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) {
    return `••••${trimmed.slice(-2)}`;
  }
  const prefixLen = Math.min(4, Math.max(3, trimmed.indexOf('_') + 1 || 4));
  const prefix = trimmed.slice(0, prefixLen);
  const suffix = trimmed.slice(-4);
  return `${prefix}••••${suffix}`;
}
