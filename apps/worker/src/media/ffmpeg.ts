import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { SilenceInterval } from '@clipper/shared';
import { runBinary } from './exec.js';

export interface AudioMetadata {
  durationSeconds: number;
  formatName: string;
  codecName: string;
  sampleRate: number;
  channels: number;
  bitRate: number | null;
}

export interface AudioChunk {
  filePath: string;
  offsetSeconds: number;
  durationSeconds: number;
}

interface FfprobeJson {
  streams?: Array<{
    codec_type?: string;
    codec_name?: string;
    sample_rate?: string;
    channels?: number;
    duration?: string;
    bit_rate?: string;
  }>;
  format?: {
    format_name?: string;
    duration?: string;
    bit_rate?: string;
  };
}

export async function probeAudioMetadata(filePath: string): Promise<AudioMetadata> {
  const { stdout } = await runBinary(
    'ffprobe',
    [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    { timeoutMs: 60_000 },
  );

  const parsed = JSON.parse(stdout) as FfprobeJson;
  const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');
  if (!audioStream) {
    throw new Error('File does not contain a valid audio stream.');
  }

  const rawDuration = audioStream.duration ?? parsed.format?.duration;
  const durationSeconds = rawDuration ? Number(rawDuration) : NaN;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error('Unable to determine valid audio duration.');
  }

  return {
    durationSeconds: Number(durationSeconds.toFixed(3)),
    formatName: parsed.format?.format_name ?? 'unknown',
    codecName: audioStream.codec_name ?? 'unknown',
    sampleRate: audioStream.sample_rate ? Number(audioStream.sample_rate) : 0,
    channels: audioStream.channels ?? 0,
    bitRate: audioStream.bit_rate
      ? Number(audioStream.bit_rate)
      : parsed.format?.bit_rate
        ? Number(parsed.format.bit_rate)
        : null,
  };
}

/**
 * Generates a lightweight mono copy optimized for ASR API upload
 * (default: 16 kHz, mono, 64 kbps MP3/OGG).
 */
export async function transcodeForAsr(params: {
  inputPath: string;
  outputPath: string;
  format: 'mp3' | 'ogg';
  sampleRate: number;
  channels: number;
  bitrate: string;
}): Promise<void> {
  const codecArgs =
    params.format === 'ogg'
      ? ['-c:a', 'libopus', '-application', 'voip', '-b:a', params.bitrate]
      : ['-c:a', 'libmp3lame', '-b:a', params.bitrate];

  await runBinary('ffmpeg', [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-i', params.inputPath,
    '-vn',
    '-ac', String(params.channels),
    '-ar', String(params.sampleRate),
    ...codecArgs,
    params.outputPath,
  ]);
}

/**
 * Runs FFmpeg `silencedetect` and parses silence intervals sorted chronologically.
 */
export async function detectSilenceIntervals(params: {
  inputPath: string;
  noiseDb: number;
  minDurationSec: number;
  totalDurationSec: number;
}): Promise<SilenceInterval[]> {
  const filter = `silencedetect=noise=${params.noiseDb}dB:d=${params.minDurationSec}`;

  const { stderr } = await runBinary('ffmpeg', [
    '-hide_banner',
    '-nostats',
    '-i', params.inputPath,
    '-vn',
    '-af', filter,
    '-f', 'null',
    '-',
  ]);

  return parseSilenceDetectOutput(stderr, params.totalDurationSec);
}

export function parseSilenceDetectOutput(
  stderr: string,
  totalDurationSec: number,
): SilenceInterval[] {
  const intervals: SilenceInterval[] = [];
  let pendingStart: number | null = null;

  const startRegex = /silence_start:\s*([0-9]+(?:\.[0-9]+)?)/;
  const endRegex = /silence_end:\s*([0-9]+(?:\.[0-9]+)?)\s*\|\s*silence_duration:\s*([0-9]+(?:\.[0-9]+)?)/;

  for (const line of stderr.split(/\r?\n/)) {
    const startMatch = startRegex.exec(line);
    if (startMatch) {
      pendingStart = Number(startMatch[1]);
      continue;
    }

    const endMatch = endRegex.exec(line);
    if (endMatch) {
      const end = Number(endMatch[1]);
      const duration = Number(endMatch[2]);
      const start = pendingStart !== null ? pendingStart : Math.max(0, end - duration);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        intervals.push({
          start: Number(start.toFixed(3)),
          end: Number(end.toFixed(3)),
          duration: Number((end - start).toFixed(3)),
        });
      }
      pendingStart = null;
    }
  }

  // Trailing silence extending to EOF
  if (pendingStart !== null && totalDurationSec > pendingStart) {
    intervals.push({
      start: Number(pendingStart.toFixed(3)),
      end: Number(totalDurationSec.toFixed(3)),
      duration: Number((totalDurationSec - pendingStart).toFixed(3)),
    });
  }

  return intervals;
}

/**
 * Splits a large ASR audio file into sequential chunks (stream-copied so splitting
 * is near-instant) and computes each chunk's authoritative cumulative offset.
 */
export async function splitAudioIntoChunks(params: {
  inputPath: string;
  outputDir: string;
  format: 'mp3' | 'ogg';
  chunkDurationSeconds: number;
}): Promise<AudioChunk[]> {
  await mkdir(params.outputDir, { recursive: true });
  const pattern = path.join(params.outputDir, `chunk_%03d.${params.format}`);

  await runBinary('ffmpeg', [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-i', params.inputPath,
    '-f', 'segment',
    '-segment_time', String(params.chunkDurationSeconds),
    '-c', 'copy',
    '-reset_timestamps', '1',
    pattern,
  ]);

  const files = (await readdir(params.outputDir))
    .filter((f) => f.startsWith('chunk_') && f.endsWith(`.${params.format}`))
    .sort();

  const chunks: AudioChunk[] = [];
  let cumulativeOffset = 0;

  for (const file of files) {
    const filePath = path.join(params.outputDir, file);
    const meta = await probeAudioMetadata(filePath);
    chunks.push({
      filePath,
      offsetSeconds: Number(cumulativeOffset.toFixed(3)),
      durationSeconds: meta.durationSeconds,
    });
    cumulativeOffset += meta.durationSeconds;
  }

  return chunks;
}
