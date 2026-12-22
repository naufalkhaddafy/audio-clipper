import type { WorkerConfig } from '../../config.js';
import { ExternalASRProvider, type ExternalAsrOverride } from './external.js';
import { FasterWhisperProvider, type FasterWhisperOverride } from './faster-whisper.js';
import { ASRProviderManager, type AsrSelectionConfig } from './manager.js';
import type { ASRProviderInterface } from './types.js';

export type {
  ASRProviderInterface,
  AsrAdapter,
  AsrSegmentMetadata,
  AsrTranscribeInput,
  AsrTranscribeResult,
} from './types.js';
export { ExternalASRProvider, FasterWhisperProvider, ASRProviderManager };
export type { ExternalAsrOverride, FasterWhisperOverride, AsrSelectionConfig };

export function createAsrAdapter(
  config: WorkerConfig,
  override?: ExternalAsrOverride,
): ASRProviderInterface {
  if (config.ASR_PROVIDER === 'faster-whisper' && !override) {
    return new FasterWhisperProvider(config);
  }
  return new ExternalASRProvider(config, override);
}
