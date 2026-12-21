interface AudiowaveformJson {
  bits?: number;
  channels?: number;
  length?: number;
  data?: number[];
}

/**
 * Converts BBC `audiowaveform` JSON output (interleaved [min, max, ...] integer pairs)
 * into a normalized peak array in [-1, 1] suitable for Wavesurfer.js v7 `peaks`.
 */
export function normalizeAudiowaveformPeaks(json: AudiowaveformJson): number[] {
  const data = json.data;
  if (!Array.isArray(data) || data.length === 0) return [];

  const bits = json.bits === 16 ? 16 : 8;
  const maxAmplitude = bits === 16 ? 32768 : 128;

  // Wavesurfer v7 handles interleaved negative/positive or symmetric peaks cleanly.
  // Down-sample conservatively only if extremely long (> 60k points) for crisp 60fps canvas rendering.
  const maxPairs = 30_000;
  const pairCount = Math.floor(data.length / 2);
  const stride = pairCount > maxPairs ? Math.ceil(pairCount / maxPairs) : 1;

  const peaks: number[] = [];
  for (let i = 0; i < pairCount; i += stride) {
    let minVal = 0;
    let maxVal = 0;
    const end = Math.min(pairCount, i + stride);
    for (let j = i; j < end; j++) {
      const low = data[j * 2] ?? 0;
      const high = data[j * 2 + 1] ?? 0;
      if (low < minVal) minVal = low;
      if (high > maxVal) maxVal = high;
    }
    const peak = Math.max(Math.abs(minVal), Math.abs(maxVal)) / maxAmplitude;
    peaks.push(Number(Math.min(1, peak).toFixed(4)));
  }

  return peaks;
}
