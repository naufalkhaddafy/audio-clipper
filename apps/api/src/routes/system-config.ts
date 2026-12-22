import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DEFAULT_SYSTEM_CONFIG,
  type AppTheme,
  type SiteIconName,
  type SiteIconType,
  type SystemConfigDTO,
} from '@clipper/shared';
import type { DbPool } from '../db.js';
import type { AppConfig } from '../config.js';
import { createRequireAdmin } from '../plugins/auth.js';

interface SystemConfigRow {
  site_title: string;
  site_tagline: string;
  site_description: string;
  site_icon_type: SiteIconType;
  site_icon_name: SiteIconName;
  site_icon_data_url: string | null;
  default_theme: AppTheme;
  updated_at: Date;
}

const MAX_ICON_DATA_URL_LENGTH = 360_000; // ~256 KB binary image encoded as base64
const SAFE_DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|jpg|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;

function isSafeIconSource(value: string): boolean {
  if (value.length > MAX_ICON_DATA_URL_LENGTH) {
    return false;
  }
  if (SAFE_DATA_IMAGE_RE.test(value)) {
    return true;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const updateSystemConfigSchema = z
  .object({
    siteTitle: z.string().trim().min(2, 'Judul aplikasi minimal 2 karakter.').max(60),
    siteTagline: z.string().trim().max(80).default(''),
    siteDescription: z
      .string()
      .trim()
      .min(10, 'Deskripsi aplikasi minimal 10 karakter.')
      .max(300),
    siteIconType: z.enum(['preset', 'custom']).default('preset'),
    siteIconName: z
      .enum(['audio-lines', 'mic', 'radio', 'scissors', 'waves', 'headphones'])
      .default('audio-lines'),
    siteIconDataUrl: z.string().trim().nullable().optional(),
    defaultTheme: z.enum(['dark', 'light']).default('dark'),
  })
  .superRefine((data, ctx) => {
    if (data.siteIconType === 'custom') {
      if (!data.siteIconDataUrl || data.siteIconDataUrl.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['siteIconDataUrl'],
          message: 'Unggah gambar ikon atau masukkan URL gambar http/https.',
        });
      } else if (!isSafeIconSource(data.siteIconDataUrl)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['siteIconDataUrl'],
          message:
            'Format ikon tidak valid atau melebihi 256 KB. Gunakan PNG/JPG/WEBP/ICO atau URL http/https.',
        });
      }
    }
  });

function mapRow(row: SystemConfigRow | undefined): SystemConfigDTO {
  if (!row) {
    return {
      ...DEFAULT_SYSTEM_CONFIG,
      updatedAt: new Date(0).toISOString(),
    };
  }
  return {
    siteTitle: row.site_title,
    siteTagline: row.site_tagline,
    siteDescription: row.site_description,
    siteIconType: row.site_icon_type,
    siteIconName: row.site_icon_name,
    siteIconDataUrl: row.site_icon_data_url,
    defaultTheme: row.default_theme,
    updatedAt: row.updated_at.toISOString(),
  };
}

export function registerSystemConfigRoutes(
  app: FastifyInstance,
  deps: {
    pool: DbPool;
    config: AppConfig;
  },
): void {
  const { pool, config } = deps;
  const requireAdmin = createRequireAdmin(pool, config);

  /**
   * GET /api/system-config — Public non-secret branding & default theme settings.
   */
  app.get('/api/system-config', async (_request, reply) => {
    const result = await pool.query<SystemConfigRow>(
      `SELECT
         site_title,
         site_tagline,
         site_description,
         site_icon_type,
         site_icon_name,
         site_icon_data_url,
         default_theme,
         updated_at
       FROM system_config
       WHERE id = 1
       LIMIT 1`,
    );

    return reply.send({ config: mapRow(result.rows[0]) });
  });

  /**
   * PUT /api/admin/system-config — Update global title, tagline, description, icon, and theme.
   */
  app.put(
    '/api/admin/system-config',
    { preHandler: requireAdmin },
    async (request, reply) => {
      const parsed = updateSystemConfigSchema.safeParse(request.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        return reply.code(400).send({
          error: 'VALIDATION_ERROR',
          message: firstIssue?.message ?? 'Data konfigurasi sistem tidak valid.',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const data = parsed.data;
      const storedDataUrl =
        data.siteIconType === 'custom' ? data.siteIconDataUrl ?? null : null;

      const result = await pool.query<SystemConfigRow>(
        `INSERT INTO system_config (
           id,
           site_title,
           site_tagline,
           site_description,
           site_icon_type,
           site_icon_name,
           site_icon_data_url,
           default_theme
         )
         VALUES (1, $1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE SET
           site_title = EXCLUDED.site_title,
           site_tagline = EXCLUDED.site_tagline,
           site_description = EXCLUDED.site_description,
           site_icon_type = EXCLUDED.site_icon_type,
           site_icon_name = EXCLUDED.site_icon_name,
           site_icon_data_url = COALESCE(EXCLUDED.site_icon_data_url, system_config.site_icon_data_url),
           default_theme = EXCLUDED.default_theme
         RETURNING
           site_title,
           site_tagline,
           site_description,
           site_icon_type,
           site_icon_name,
           site_icon_data_url,
           default_theme,
           updated_at`,
        [
          data.siteTitle,
          data.siteTagline,
          data.siteDescription,
          data.siteIconType,
          data.siteIconName,
          storedDataUrl,
          data.defaultTheme,
        ],
      );

      return reply.send({ config: mapRow(result.rows[0]) });
    },
  );

  /**
   * DELETE /api/admin/system-config/icon — Clear custom icon and revert to built-in icon.
   */
  app.delete(
    '/api/admin/system-config/icon',
    { preHandler: requireAdmin },
    async (_request, reply) => {
      const result = await pool.query<SystemConfigRow>(
        `UPDATE system_config
         SET site_icon_type = 'preset',
             site_icon_data_url = NULL
         WHERE id = 1
         RETURNING
           site_title,
           site_tagline,
           site_description,
           site_icon_type,
           site_icon_name,
           site_icon_data_url,
           default_theme,
           updated_at`,
      );

      return reply.send({ config: mapRow(result.rows[0]) });
    },
  );
}
