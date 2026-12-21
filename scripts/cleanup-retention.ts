/**
 * Automatic retention cleanup script (default: 7 days).
 *
 * Deletes expired objects from S3/MinIO/Cloudflare R2 in batches of 1,000,
 * marks expired `projects` and `exports` rows as `EXPIRED` (clearing storage
 * keys), and purges expired `sessions`.
 *
 * Usage:
 *   npm run cleanup:retention -- --dry-run
 *   npm run cleanup:retention
 */
import pg from 'pg';
import { DeleteObjectsCommand, S3Client } from '@aws-sdk/client-s3';

const { Pool } = pg;

const isDryRun = process.argv.includes('--dry-run');
const retentionDays = Number(process.env.RETENTION_DAYS ?? 7);

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

async function deleteS3KeysInBatches(
  s3: S3Client,
  bucket: string,
  keys: string[],
): Promise<number> {
  const unique = Array.from(new Set(keys.filter(Boolean)));
  if (unique.length === 0) return 0;

  if (isDryRun) {
    console.log(`[cleanup-retention] [DRY_RUN] Would delete ${unique.length} S3 object(s).`);
    return unique.length;
  }

  for (let i = 0; i < unique.length; i += 1000) {
    const batch = unique.slice(i, i + 1000);
    await s3.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: {
          Objects: batch.map((Key) => ({ Key })),
          Quiet: true,
        },
      }),
    );
  }

  return unique.length;
}

async function main(): Promise<void> {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    throw new Error(`Invalid RETENTION_DAYS: ${process.env.RETENTION_DAYS}`);
  }

  const databaseUrl = requireEnv('DATABASE_URL');
  const s3Bucket = requireEnv('S3_BUCKET');
  const s3Endpoint = requireEnv('S3_ENDPOINT');
  const s3AccessKeyId = requireEnv('S3_ACCESS_KEY_ID');
  const s3SecretAccessKey = requireEnv('S3_SECRET_ACCESS_KEY');
  const s3Region = process.env.S3_REGION ?? 'us-east-1';
  const s3ForcePathStyle = (process.env.S3_FORCE_PATH_STYLE ?? 'true').toLowerCase() === 'true';

  console.log(
    `[cleanup-retention] Mode=${isDryRun ? 'DRY_RUN' : 'LIVE'} | Retention=${retentionDays}d`,
  );

  const pool = new Pool({ connectionString: databaseUrl });
  const s3 = new S3Client({
    region: s3Region,
    endpoint: s3Endpoint,
    forcePathStyle: s3ForcePathStyle,
    credentials: {
      accessKeyId: s3AccessKeyId,
      secretAccessKey: s3SecretAccessKey,
    },
  });

  try {
    // 1. Collect expired projects and all their linked S3 keys
    const expiredProjects = await pool.query<{
      id: string;
      source_storage_key: string | null;
      asr_storage_key: string | null;
      peaks_storage_key: string | null;
    }>(
      `SELECT id, source_storage_key, asr_storage_key, peaks_storage_key
       FROM projects
       WHERE expires_at <= NOW()
         AND status <> 'EXPIRED'`,
    );

    const expiredExports = await pool.query<{
      id: string;
      storage_key: string | null;
    }>(
      `SELECT id, storage_key
       FROM exports
       WHERE (expires_at <= NOW() OR project_id = ANY($1::uuid[]))
         AND status <> 'EXPIRED'`,
      [expiredProjects.rows.map((p) => p.id)],
    );

    const keysToDelete: string[] = [];
    for (const project of expiredProjects.rows) {
      if (project.source_storage_key) keysToDelete.push(project.source_storage_key);
      if (project.asr_storage_key) keysToDelete.push(project.asr_storage_key);
      if (project.peaks_storage_key) keysToDelete.push(project.peaks_storage_key);
    }
    for (const exp of expiredExports.rows) {
      if (exp.storage_key) keysToDelete.push(exp.storage_key);
    }

    const deletedObjects = await deleteS3KeysInBatches(s3, s3Bucket, keysToDelete);

    if (isDryRun) {
      const expiredSessions = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM sessions WHERE expires_at <= NOW()`,
      );
      console.log(
        `[cleanup-retention] [DRY_RUN] Projects=${expiredProjects.rows.length} | Exports=${expiredExports.rows.length} | Sessions=${expiredSessions.rows[0]?.count ?? '0'}`,
      );
      return;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (expiredExports.rows.length > 0) {
        await client.query(
          `UPDATE exports
           SET status = 'EXPIRED',
               storage_key = NULL
           WHERE id = ANY($1::uuid[])`,
          [expiredExports.rows.map((e) => e.id)],
        );
      }

      if (expiredProjects.rows.length > 0) {
        await client.query(
          `UPDATE projects
           SET status = 'EXPIRED',
               asr_storage_key = NULL,
               peaks_storage_key = NULL,
               status_message = 'File telah dihapus otomatis sesuai kebijakan retensi.'
           WHERE id = ANY($1::uuid[])`,
          [expiredProjects.rows.map((p) => p.id)],
        );
      }

      const sessionDelete = await client.query(
        `DELETE FROM sessions WHERE expires_at <= NOW()`,
      );

      await client.query('COMMIT');

      console.log(
        `[cleanup-retention] Done. DeletedObjects=${deletedObjects} | ExpiredProjects=${expiredProjects.rows.length} | ExpiredExports=${expiredExports.rows.length} | PurgedSessions=${sessionDelete.rowCount ?? 0}`,
      );
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[cleanup-retention] Failed:', err);
  process.exit(1);
});
