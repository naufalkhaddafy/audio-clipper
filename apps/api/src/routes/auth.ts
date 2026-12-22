import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AsrSelectionMode, SessionUserDTO, UserRole } from '@clipper/shared';
import type { DbPool } from '../db.js';
import type { AppConfig } from '../config.js';
import {
  clearSessionCookie,
  extractRawSessionToken,
  generateSessionToken,
  hashSessionToken,
  lookupSessionUser,
  setSessionCookie,
} from '../plugins/auth.js';
import { hashPassword, verifyPassword } from '../utils/crypto.js';

const registerSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(2, 'Nama minimal 2 karakter.')
    .max(80, 'Nama maksimal 80 karakter.'),
  email: z.string().trim().toLowerCase().email('Format email tidak valid.').max(160),
  password: z
    .string()
    .min(8, 'Kata sandi minimal 8 karakter.')
    .max(128, 'Kata sandi terlalu panjang.'),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Format email tidak valid.').max(160),
  password: z.string().min(1, 'Kata sandi wajib diisi.').max(128),
});

async function issueSession(
  pool: DbPool,
  config: AppConfig,
  params: {
    userId: string;
    userAgent: string | null;
    ipAddress: string;
  },
): Promise<{ rawToken: string; expiresAt: Date }> {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken, config.SESSION_SECRET);
  const expiresAt = new Date(Date.now() + config.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);

  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, user_agent, ip_address, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [params.userId, tokenHash, params.userAgent, params.ipAddress, expiresAt],
  );

  return { rawToken, expiresAt };
}

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig },
): void {
  const { pool, config } = deps;

  /**
   * POST /api/auth/register — Register a new user account (required login mode).
   */
  app.post('/api/auth/register', async (request, reply) => {
    const parsed = registerSchema.safeParse(request.body);
    if (!parsed.success) {
      const firstError = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: firstError ?? 'Data pendaftaran tidak valid.',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    const { displayName, email, password } = parsed.data;

    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`,
      [email],
    );
    if (existing.rows.length > 0) {
      return reply.code(409).send({
        error: 'EMAIL_ALREADY_EXISTS',
        message: 'Email ini sudah terdaftar. Silakan masuk atau gunakan email lain.',
      });
    }

    const passwordHash = await hashPassword(password);

    const userResult = await pool.query<{
      id: string;
      email: string;
      display_name: string;
      is_guest: boolean;
      created_at: Date;
    }>(
      `INSERT INTO users (email, display_name, password_hash, is_guest)
       VALUES ($1, $2, $3, FALSE)
       RETURNING id, email, display_name, is_guest, created_at`,
      [email, displayName, passwordHash],
    );

    const userRow = userResult.rows[0]!;
    const { rawToken, expiresAt } = await issueSession(pool, config, {
      userId: userRow.id,
      userAgent: request.headers['user-agent']?.slice(0, 500) ?? null,
      ipAddress: request.ip,
    });

    setSessionCookie(reply, rawToken, config);

    const user: SessionUserDTO = {
      id: userRow.id,
      email: userRow.email,
      displayName: userRow.display_name,
      role: 'user',
      isGuest: false,
      asrSelection: 'external',
      hasAsrKey: false,
      hasLlmKey: false,
      selfHostedAsrAvailable: true,
      aiReady: false,
      createdAt: userRow.created_at.toISOString(),
    };

    return reply.code(201).send({
      user,
      expiresAt: expiresAt.toISOString(),
    });
  });

  /**
   * POST /api/auth/login — Authenticate using email and password.
   */
  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: 'Masukkan email dan kata sandi yang valid.',
      });
    }

    const { email, password } = parsed.data;
    const result = await pool.query<{
      id: string;
      email: string;
      display_name: string | null;
      password_hash: string | null;
      role: UserRole;
      is_guest: boolean;
      asr_selection: string | null;
      has_asr_key: boolean;
      has_llm_key: boolean;
      self_hosted_asr_available: boolean;
      created_at: Date;
    }>(
      `SELECT
         u.id,
         u.email,
         u.display_name,
         u.password_hash,
         u.role,
         u.is_guest,
         a.asr_selection,
         COALESCE(a.asr_api_key_enc IS NOT NULL AND a.asr_api_key_enc <> '', FALSE) AS has_asr_key,
         COALESCE(a.llm_api_key_enc IS NOT NULL AND a.llm_api_key_enc <> '', FALSE) AS has_llm_key,
         COALESCE(sys.allow_self_hosted_asr, FALSE) AS self_hosted_asr_available,
         u.created_at
       FROM users u
       LEFT JOIN user_ai_settings a ON a.user_id = u.id
       LEFT JOIN system_ai_settings sys ON sys.id = 1
       WHERE LOWER(u.email) = $1
         AND u.is_guest = FALSE
       LIMIT 1`,
      [email],
    );

    const row = result.rows[0];
    if (!row || !row.password_hash) {
      return reply.code(401).send({
        error: 'INVALID_CREDENTIALS',
        message: 'Email atau kata sandi salah.',
      });
    }

    const valid = await verifyPassword(password, row.password_hash);
    if (!valid) {
      return reply.code(401).send({
        error: 'INVALID_CREDENTIALS',
        message: 'Email atau kata sandi salah.',
      });
    }

    const { rawToken, expiresAt } = await issueSession(pool, config, {
      userId: row.id,
      userAgent: request.headers['user-agent']?.slice(0, 500) ?? null,
      ipAddress: request.ip,
    });

    setSessionCookie(reply, rawToken, config);

    const asrSelection: AsrSelectionMode =
      row.asr_selection === 'faster-whisper' ? 'faster-whisper' : 'external';
    const asrReady =
      asrSelection === 'faster-whisper'
        ? row.self_hosted_asr_available
        : row.has_asr_key;

    const user: SessionUserDTO = {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
      isGuest: false,
      asrSelection,
      hasAsrKey: row.has_asr_key,
      hasLlmKey: row.has_llm_key,
      selfHostedAsrAvailable: row.self_hosted_asr_available,
      aiReady: row.has_llm_key && asrReady,
      createdAt: row.created_at.toISOString(),
    };

    return reply.send({
      user,
      expiresAt: expiresAt.toISOString(),
    });
  });

  /**
   * GET /api/auth/me — Return currently signed-in user + BYOK readiness.
   */
  app.get('/api/auth/me', async (request, reply) => {
    const rawToken = extractRawSessionToken(request);
    if (!rawToken) {
      return reply.code(401).send({
        error: 'UNAUTHORIZED',
        message: 'Belum masuk.',
      });
    }

    const tokenHash = hashSessionToken(rawToken, config.SESSION_SECRET);
    const user = await lookupSessionUser(pool, tokenHash);
    if (!user) {
      clearSessionCookie(reply);
      return reply.code(401).send({
        error: 'SESSION_EXPIRED',
        message: 'Sesi tidak valid atau sudah berakhir.',
      });
    }

    return reply.send({ user });
  });

  const handleLogout = async (request: FastifyRequest, reply: FastifyReply) => {
    const rawToken = extractRawSessionToken(request);
    if (rawToken) {
      const tokenHash = hashSessionToken(rawToken, config.SESSION_SECRET);
      await pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
    }
    clearSessionCookie(reply);
    return reply.code(204).send();
  };

  app.post('/api/auth/logout', handleLogout);
  app.delete('/api/auth/session', handleLogout);
}
