import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { VIDEO_EXPORT_DEFAULTS, type TranscriptWord } from '@clipper/shared';
import { runBinary } from './exec.js';

export interface AssOptions {
  clipStartSec: number;
  clipEndSec: number;
  fontName?: string;
  maxWords?: number;
  maxSec?: number;
}

interface CaptionLine {
  start: number;
  end: number;
  text: string;
}

function assTime(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.round((clamped - Math.floor(clamped)) * 100);
  const cc = cs === 100 ? 99 : cs;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cc).padStart(2, '0')}`;
}

/** Strips ASS control characters so ASR text can never inject override blocks. */
function escapeAssText(text: string): string {
  return text.replace(/[{}]/g, '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Groups word-level timestamps into caption lines bounded by max words, max
 * duration, and natural pauses. Pure + deterministic so it is unit-checkable.
 */
export function buildCaptionLines(
  words: TranscriptWord[],
  opts: AssOptions,
): CaptionLine[] {
  const maxWords = opts.maxWords ?? VIDEO_EXPORT_DEFAULTS.MAX_CAPTION_WORDS;
  const maxSec = opts.maxSec ?? VIDEO_EXPORT_DEFAULTS.MAX_CAPTION_SEC;
  const inWindow = words.filter(
    (w) => w.end > opts.clipStartSec && w.start < opts.clipEndSec && w.word.trim(),
  );

  const lines: CaptionLine[] = [];
  let current: TranscriptWord[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const text = escapeAssText(current.map((w) => w.word.trim()).join(' '));
    if (text) {
      lines.push({
        start: Math.max(0, current[0]!.start - opts.clipStartSec),
        end: Math.max(0, current[current.length - 1]!.end - opts.clipStartSec),
        text,
      });
    }
    current = [];
  };

  for (const word of inWindow) {
    const prev = current[current.length - 1];
    const gap = prev ? word.start - prev.end : 0;
    const span = prev ? word.end - current[0]!.start : 0;

    if (current.length > 0 && (gap > 0.7 || current.length >= maxWords || span > maxSec)) {
      flush();
    }
    current.push(word);
  }
  flush();

  // Drop empty/zero-length and clamp ends to the clip duration.
  const clipDur = Math.max(0.1, opts.clipEndSec - opts.clipStartSec);
  return lines
    .map((line) => ({
      ...line,
      end: Math.min(clipDur, Math.max(line.start + 0.3, line.end)),
    }))
    .filter((line) => line.text.length > 0 && line.end > line.start);
}

export function buildAssSubtitles(words: TranscriptWord[], opts: AssOptions): string {
  const fontName = opts.fontName ?? VIDEO_EXPORT_DEFAULTS.FONT_NAME;
  const lines = buildCaptionLines(words, opts);

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${VIDEO_EXPORT_DEFAULTS.WIDTH}`,
    `PlayResY: ${VIDEO_EXPORT_DEFAULTS.HEIGHT}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,${fontName},64,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,4,3,2,70,70,520,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events = lines.map(
    (line) =>
      `Dialogue: 0,${assTime(line.start)},${assTime(line.end)},Caption,,0,0,0,,${line.text}`,
  );

  return `${[...header, ...events].join('\n')}\n`;
}

export interface VerticalVideoParams {
  /** Already-mastered mono/stereo clip (MP3/WAV) produced by exportMasteredClip. */
  audioPath: string;
  outputPath: string;
  words: TranscriptWord[];
  clipStartSec: number;
  clipEndSec: number;
  jobTempDir: string;
  fontName?: string;
}

/**
 * Renders a broadcast-audio clip into a vertical 1080x1920 MP4 with an animated
 * waveform and burned word-synced captions. The audio track is copied from the
 * already normalized/mastered clip so loudness + fades match the MP3 export.
 */
export async function exportVerticalVideoClip(params: VerticalVideoParams): Promise<void> {
  const subsPath = path.join(params.jobTempDir, 'subs.ass');
  await writeFile(
    subsPath,
    buildAssSubtitles(params.words, {
      clipStartSec: params.clipStartSec,
      clipEndSec: params.clipEndSec,
      fontName: params.fontName,
    }),
    'utf8',
  );

  const { WIDTH, HEIGHT, FPS, WAVE_HEIGHT, BG_COLOR, WAVE_COLOR } = VIDEO_EXPORT_DEFAULTS;

  // Waveform sits above the lower-third captions; color canvas fills the rest.
  const waveY = 560;
  const filterComplex = [
    `color=c=${BG_COLOR}:s=${WIDTH}x${HEIGHT}:r=${FPS}[bg]`,
    `[0:a]showwaves=s=${WIDTH}x${WAVE_HEIGHT}:mode=cline:rate=${FPS}:scale=sqrt:colors=${WAVE_COLOR}[wv]`,
    `[bg][wv]overlay=(W-w)/2:${waveY}[v0]`,
    `[v0]ass=subs.ass[v]`,
  ].join(';');

  await runBinary(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      params.audioPath,
      '-filter_complex',
      filterComplex,
      '-map',
      '[v]',
      '-map',
      '0:a',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(FPS),
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-shortest',
      params.outputPath,
    ],
    // Relative `ass=subs.ass` resolves against the job temp dir (see runBinary cwd).
    { cwd: params.jobTempDir, timeoutMs: 15 * 60 * 1000 },
  );
}
