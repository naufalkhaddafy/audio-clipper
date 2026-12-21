import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { runBinary } from './exec.js';

export interface WaveformMetadata {
  version: number;
  channels: number;
  sampleRate: number;
  samplesPerPixel: number;
  bits: number;
  length: number;
}

const DIRECT_AUDIOWAVEFORM_EXTS = new Set(['.mp3', '.wav', '.flac', '.ogg']);

/**
 * Generates pre-computed waveform peaks JSON via BBC `audiowaveform` so the
 * browser never has to decode a 200 MB audio file client-side.
 *
 * Formats not natively supported by `audiowaveform` (e.g. `.m4a`/AAC) are piped
 * through FFmpeg as mono 16 kHz PCM WAV directly into `audiowaveform`.
 */
export async function generateWaveformPeaks(params: {
  inputPath: string;
  outputJsonPath: string;
  pixelsPerSecond: number;
  bits: 8 | 16;
}): Promise<WaveformMetadata> {
  const ext = path.extname(params.inputPath).toLowerCase();

  if (DIRECT_AUDIOWAVEFORM_EXTS.has(ext)) {
    await runBinary('audiowaveform', [
      '-i', params.inputPath,
      '-o', params.outputJsonPath,
      '--pixels-per-second', String(params.pixelsPerSecond),
      '--bits', String(params.bits),
      '--quiet',
    ]);
  } else {
    await pipeFfmpegWavToAudiowaveform(params);
  }

  const raw = JSON.parse(await readFile(params.outputJsonPath, 'utf8')) as {
    version?: number;
    channels?: number;
    sample_rate?: number;
    samples_per_pixel?: number;
    bits?: number;
    length?: number;
  };

  return {
    version: raw.version ?? 2,
    channels: raw.channels ?? 1,
    sampleRate: raw.sample_rate ?? 0,
    samplesPerPixel: raw.samples_per_pixel ?? 0,
    bits: raw.bits ?? params.bits,
    length: raw.length ?? 0,
  };
}

function pipeFfmpegWavToAudiowaveform(params: {
  inputPath: string;
  outputJsonPath: string;
  pixelsPerSecond: number;
  bits: 8 | 16;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel', 'error',
        '-i', params.inputPath,
        '-vn',
        '-ac', '1',
        '-ar', '16000',
        '-f', 'wav',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );

    const awf = spawn(
      'audiowaveform',
      [
        '--input-format', 'wav',
        '--output-format', 'json',
        '-o', params.outputJsonPath,
        '--pixels-per-second', String(params.pixelsPerSecond),
        '--bits', String(params.bits),
        '--quiet',
      ],
      { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true },
    );

    let ffmpegStderr = '';
    let awfStderr = '';
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      ffmpeg.kill('SIGKILL');
      awf.kill('SIGKILL');
      reject(err);
    };

    ffmpeg.stderr.on('data', (chunk: Buffer) => {
      ffmpegStderr += chunk.toString('utf8');
    });
    awf.stderr.on('data', (chunk: Buffer) => {
      awfStderr += chunk.toString('utf8');
    });

    ffmpeg.on('error', (err) => fail(new Error(`ffmpeg spawn failed: ${err.message}`)));
    awf.on('error', (err) => fail(new Error(`audiowaveform spawn failed: ${err.message}`)));

    // Prevent EPIPE crash if audiowaveform closes early
    awf.stdin.on('error', () => {
      // Handled via close exit code
    });

    ffmpeg.stdout.pipe(awf.stdin);

    let ffmpegCode: number | null = null;
    let awfCode: number | null = null;

    const checkDone = (): void => {
      if (ffmpegCode === null || awfCode === null || settled) return;
      settled = true;

      if (ffmpegCode !== 0) {
        reject(new Error(`ffmpeg WAV pipe failed (code ${ffmpegCode}): ${ffmpegStderr.trim()}`));
        return;
      }
      if (awfCode !== 0) {
        reject(new Error(`audiowaveform failed (code ${awfCode}): ${awfStderr.trim()}`));
        return;
      }
      resolve();
    };

    ffmpeg.on('close', (code) => {
      ffmpegCode = code ?? 0;
      checkDone();
    });

    awf.on('close', (code) => {
      awfCode = code ?? 0;
      checkDone();
    });
  });
}
