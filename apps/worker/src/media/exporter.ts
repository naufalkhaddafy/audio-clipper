import { createWriteStream } from 'node:fs';
import archiver from 'archiver';
import { runBinary } from './exec.js';

export interface LoudnormStats {
  inputI: string;
  inputTp: string;
  inputLra: string;
  inputThresh: string;
  offset: string;
}

export interface ExportFilterParams {
  durationSec: number;
  fadeMs: number;
  targetLufs: number;
  truePeakDb: number;
  lra: number;
  measured?: LoudnormStats | null;
}

export interface ClipExportParams {
  inputPath: string;
  outputPath: string;
  startSec: number;
  endSec: number;
  format: 'mp3' | 'wav';
  targetLufs: number;
  truePeakDb: number;
  lra: number;
  fadeMs: number;
}

export interface ZipEntry {
  filePath: string;
  archiveName: string;
}

/**
 * Pure helper computing FFmpeg audio filter chain with:
 *  - EBU R128 / -14 LUFS loudness normalization (two-pass linear when stats available)
 *  - Symmetric fade-in & fade-out (default 150 ms) clamped safely for short clips
 */
export function buildExportFilterChain(params: ExportFilterParams): string {
  const safeDuration = Math.max(0.2, params.durationSec);
  const fadeSec = Math.min(params.fadeMs / 1000, safeDuration * 0.25);
  const fadeOutStart = Math.max(0, safeDuration - fadeSec);

  const loudnorm = params.measured
    ? `loudnorm=I=${params.targetLufs}:TP=${params.truePeakDb}:LRA=${params.lra}:measured_I=${params.measured.inputI}:measured_TP=${params.measured.inputTp}:measured_LRA=${params.measured.inputLra}:measured_thresh=${params.measured.inputThresh}:offset=${params.measured.offset}:linear=true`
    : `loudnorm=I=${params.targetLufs}:TP=${params.truePeakDb}:LRA=${params.lra}`;

  if (fadeSec <= 0) {
    return loudnorm;
  }

  return `${loudnorm},afade=t=in:st=0:d=${fadeSec.toFixed(3)},afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeSec.toFixed(3)}`;
}

/**
 * Parses the JSON loudness summary printed by FFmpeg `loudnorm=print_format=json`.
 */
export function parseLoudnormStats(stderr: string): LoudnormStats | null {
  const match = /\{[\s\S]*"input_i"[\s\S]*\}/.exec(stderr);
  if (!match) return null;

  try {
    const parsed = JSON.parse(match[0]) as Record<string, unknown>;
    const inputI = String(parsed.input_i ?? '');
    const inputTp = String(parsed.input_tp ?? '');
    const inputLra = String(parsed.input_lra ?? '');
    const inputThresh = String(parsed.input_thresh ?? '');
    const offset = String(parsed.target_offset ?? '');

    // Reject -inf / NaN measurements (e.g. totally silent clips)
    if (
      ![inputI, inputTp, inputLra, inputThresh, offset].every((v) =>
        Number.isFinite(Number(v)),
      )
    ) {
      return null;
    }

    return { inputI, inputTp, inputLra, inputThresh, offset };
  } catch {
    return null;
  }
}

/**
 * Builds hybrid seek arguments: fast coarse pre-seek before `-i` followed by
 * sample-accurate fine seek after `-i` (prevents multi-minute decoding on 2h files).
 */
function buildSeekArgs(startSec: number, durationSec: number): {
  beforeInput: string[];
  afterInput: string[];
} {
  const preRoll = 2;
  if (startSec > preRoll) {
    return {
      beforeInput: ['-ss', (startSec - preRoll).toFixed(3)],
      afterInput: ['-ss', preRoll.toFixed(3), '-t', durationSec.toFixed(3)],
    };
  }
  return {
    beforeInput: [],
    afterInput: ['-ss', Math.max(0, startSec).toFixed(3), '-t', durationSec.toFixed(3)],
  };
}

/**
 * Cuts a clip strictly from the ORIGINAL audio source, applying two-pass -14 LUFS
 * loudness normalization (with single-pass fallback) and 150 ms fade-in/out.
 */
export async function exportMasteredClip(params: ClipExportParams): Promise<void> {
  const durationSec = Math.max(0.5, params.endSec - params.startSec);
  const seek = buildSeekArgs(params.startSec, durationSec);

  // Pass 1: measure clip loudness (fast null render).
  let measured: LoudnormStats | null = null;
  try {
    const pass1Filter = `loudnorm=I=${params.targetLufs}:TP=${params.truePeakDb}:LRA=${params.lra}:print_format=json`;
    const { stderr } = await runBinary('ffmpeg', [
      '-hide_banner',
      '-nostats',
      ...seek.beforeInput,
      '-i', params.inputPath,
      ...seek.afterInput,
      '-vn',
      '-af', pass1Filter,
      '-f', 'null',
      '-',
    ]);
    measured = parseLoudnormStats(stderr);
  } catch {
    measured = null;
  }

  // Pass 2: master clip with normalized loudness + fade-in/fade-out.
  const filterChain = buildExportFilterChain({
    durationSec,
    fadeMs: params.fadeMs,
    targetLufs: params.targetLufs,
    truePeakDb: params.truePeakDb,
    lra: params.lra,
    measured,
  });

  const codecArgs =
    params.format === 'wav'
      ? ['-c:a', 'pcm_s16le', '-ar', '48000']
      : ['-c:a', 'libmp3lame', '-b:a', '192k', '-ar', '44100'];

  await runBinary('ffmpeg', [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    ...seek.beforeInput,
    '-i', params.inputPath,
    ...seek.afterInput,
    '-vn',
    '-af', filterChain,
    ...codecArgs,
    params.outputPath,
  ]);
}

export function sanitizeArchiveFilename(rank: number, title: string, format: 'mp3' | 'wav'): string {
  const slug =
    title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 56) || 'highlight';
  return `${String(rank).padStart(2, '0')}_${slug}.${format}`;
}

export function createZipArchive(entries: ZipEntry[], outputZipPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const output = createWriteStream(outputZipPath);
    const archive = archiver('zip', { zlib: { level: 6 } });

    output.on('close', () => resolve());
    output.on('error', (err) => reject(err));
    archive.on('error', (err) => reject(err));

    archive.pipe(output);

    for (const entry of entries) {
      archive.file(entry.filePath, { name: entry.archiveName });
    }

    void archive.finalize();
  });
}
