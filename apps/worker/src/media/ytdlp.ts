import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { checkRemoteMediaUrl } from '@clipper/shared';
import { runBinary } from './exec.js';

/**
 * Downloads the best available audio stream from a public media URL using the
 * standalone `yt-dlp` binary (supports YouTube, SoundCloud, podcast feeds, and
 * any extractor yt-dlp ships with). Runs before the normal preprocessing stage;
 * the caller re-uploads the downloaded original to object storage.
 */
export async function downloadAudioFromUrl(params: {
  url: string;
  outputDir: string;
  bin: string;
  timeoutSec: number;
}): Promise<{ filePath: string }> {
  const check = checkRemoteMediaUrl(params.url);
  if (!check.ok || !check.url) {
    throw new Error(check.reason ?? 'URL media tidak valid.');
  }

  const outputTemplate = path.join(params.outputDir, 'import.%(ext)s');

  let stdout: string;
  try {
    ({ stdout } = await runBinary(
      params.bin,
      [
        '--no-playlist',
        '--no-progress',
        '--no-warnings',
        '--no-part',
        '-f',
        'bestaudio/best',
        '-o',
        outputTemplate,
        '--print',
        'after_move:filepath',
        '--',
        check.url.toString(),
      ],
      { timeoutMs: params.timeoutSec * 1000 },
    ));
  } catch (err) {
    throw new Error(
      `Gagal mengunduh audio dari URL: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const printed = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .pop();

  if (printed && path.isAbsolute(printed)) {
    return { filePath: printed };
  }

  // Fallback: locate the single downloaded file in the output directory.
  const files = (await readdir(params.outputDir)).filter((f) => f.startsWith('import.'));
  if (files.length !== 1) {
    throw new Error('yt-dlp tidak menghasilkan file audio yang dapat dibaca.');
  }
  return { filePath: path.join(params.outputDir, files[0]!) };
}

/** Maps common downloaded audio extensions to a MIME type for object storage. */
export function audioMimeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.wav':
      return 'audio/wav';
    case '.m4a':
    case '.mp4':
      return 'audio/mp4';
    case '.ogg':
    case '.opus':
      return 'audio/ogg';
    case '.flac':
      return 'audio/flac';
    default:
      return 'audio/mpeg';
  }
}
