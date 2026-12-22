import { createHash, randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AsrSelectionMode, SessionUserDTO, UserRole } from '@clipper/shared';
import type { DbPool } from '../db.js';
import type { AppConfig } from '../config.js';

export const SESSION_COOKIE_NAME = 'clipper_session';

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: SessionUserDTO;
    sessionTokenHash?: string;
  }
}

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string, secret: string): string {
  return createHash('sha256').update(`${secret}:${token}`).digest('hex');
}

export function extractRawSessionToken(request: FastifyRequest): string | null {
  const authHeader = request.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer.length > 0) return bearer;
  }

  const cookieToken = request.cookies[SESSION_COOKIE_NAME];
  if (cookieToken && cookieToken.length > 0) {
    return cookieToken;
  }

  return null;
}

export function setSessionCookie(
  reply: FastifyReply,
  token: string,
  config: AppConfig,
): void {
  reply.setCookie(SESSION_COOKIE_NAME, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production',
    maxAge: config.SESSION_TTL_DAYS * 24 * 60 * 60,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
}

interface SessionRow {
  user_id: string;
  email: string | null;
  display_name: string | null;
  role: UserRole;
  is_guest: boolean;
  asr_selection: string | null;
  has_asr_key: boolean;
  has_llm_key: boolean;
  self_hosted_asr_available: boolean;
  user_created_at: Date;
}

export async function lookupSessionUser(
  pool: DbPool,
  tokenHash: string,
): Promise<SessionUserDTO | null> {
  const result = await pool.query<SessionRow>(
    `SELECT
       u.id AS user_id,
       u.email,
       u.display_name,
       u.role,
       u.is_guest,
       a.asr_selection,
       COALESCE(a.asr_api_key_enc IS NOT NULL AND a.asr_api_key_enc <> '', FALSE) AS has_asr_key,
       COALESCE(a.llm_api_key_enc IS NOT NULL AND a.llm_api_key_enc <> '', FALSE) AS has_llm_key,
       COALESCE(sys.allow_self_hosted_asr, FALSE) AS self_hosted_asr_available,
       u.created_at AS user_created_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     LEFT JOIN user_ai_settings a ON a.user_id = u.id
     LEFT JOIN system_ai_settings sys ON sys.id = 1
     WHERE s.token_hash = $1
       AND s.expires_at > NOW()
       AND u.is_guest = FALSE
     LIMIT 1`,
    [tokenHash],
  );

  const row = result.rows[0];
  if (!row) return null;

  const asrSelection: AsrSelectionMode =
    row.asr_selection === 'faster-whisper' ? 'faster-whisper' : 'external';
  const asrReady =
    asrSelection === 'faster-whisper'
      ? row.self_hosted_asr_available
      : row.has_asr_key;

  return {
    id: row.user_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    isGuest: row.is_guest,
    asrSelection,
    hasAsrKey: row.has_asr_key,
    hasLlmKey: row.has_llm_key,
    selfHostedAsrAvailable: row.self_hosted_asr_available,
    aiReady: row.has_llm_key && asrReady,
    createdAt: row.user_created_at.toISOString(),
  };
}

export function createRequireAuth(pool: DbPool, config: AppConfig) {
  return async function requireAuth(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const rawToken = extractRawSessionToken(request);
    if (!rawToken) {
      return reply.code(401).send({
        error: 'UNAUTHORIZED',
        message: 'Silakan masuk terlebih dahulu untuk mengakses fitur ini.',
      });
    }

    const tokenHash = hashSessionToken(rawToken, config.SESSION_SECRET);
    const user = await lookupSessionUser(pool, tokenHash);

    if (!user) {
      clearSessionCookie(reply);
      return reply.code(401).send({
        error: 'SESSION_EXPIRED',
        message: 'Sesi Anda telah berakhir. Silakan masuk kembali.',
      });
    }

    request.authUser = user;
    request.sessionTokenHash = tokenHash;
  };
}

export function createRequireAdmin(pool: DbPool, config: AppConfig) {
  const requireAuth = createRequireAuth(pool, config);
  return async function requireAdmin(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    await requireAuth(request, reply);
    if (reply.sent) return;

    if (request.authUser?.role !== 'admin') {
      return reply.code(403).send({
        error: 'FORBIDDEN',
        message: 'Akses khusus administrator.',
      });
    }
  };
}
