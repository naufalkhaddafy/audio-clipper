import type { AppConfig } from '../config.js';
import type { DbPool } from '../db.js';
import { hashPassword } from '../utils/crypto.js';

/**
 * Idempotently seeds an initial admin account when ADMIN_EMAIL and ADMIN_PASSWORD
 * are configured. Does not overwrite an existing user's password on restarts.
 */
export async function ensureInitialAdmin(
  pool: DbPool,
  config: AppConfig,
): Promise<void> {
  if (!config.ADMIN_EMAIL || !config.ADMIN_PASSWORD) return;

  if (
    config.NODE_ENV === 'production' &&
    config.ADMIN_PASSWORD === 'Admin12345!'
  ) {
    console.warn(
      '[seed-admin] Refusing to seed default weak ADMIN_PASSWORD in production.',
    );
    return;
  }

  const existing = await pool.query<{ id: string; role: string }>(
    `SELECT id, role FROM users WHERE LOWER(email) = $1 LIMIT 1`,
    [config.ADMIN_EMAIL],
  );

  if (existing.rows[0]) {
    if (existing.rows[0].role !== 'admin') {
      await pool.query(
        `UPDATE users SET role = 'admin', is_guest = FALSE WHERE id = $1`,
        [existing.rows[0].id],
      );
      console.log(`[seed-admin] Promoted existing user ${config.ADMIN_EMAIL} to admin.`);
    }
    return;
  }

  const passwordHash = await hashPassword(config.ADMIN_PASSWORD);
  await pool.query(
    `INSERT INTO users (email, display_name, password_hash, is_guest, role)
     VALUES ($1, $2, $3, FALSE, 'admin')`,
    [config.ADMIN_EMAIL, config.ADMIN_DISPLAY_NAME, passwordHash],
  );
  console.log(`[seed-admin] Seeded initial admin account: ${config.ADMIN_EMAIL}`);
}
