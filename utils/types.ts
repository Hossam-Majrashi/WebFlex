export type AudioChannelMode = 'stereo' | 'mono' | 'copy_right' | 'copy_left';
export type DenoiseModelId = 'dfn3' | 'dpdfnet' | 'gtcrn';
export type DenoiserStatus = 'idle' | 'dfn3' | 'dpdfnet' | 'gtcrn' | 'bypassed' | 'unavailable';

export interface WebFlexSettings {
  // Feature 1: Video speed control
  speed: number;
  preservePitch: boolean;

  // Features 2 & 3: Volume booster (0% - 1000%) + EQ + Neural Denoiser + Clean Loudness
  volume: number;
  bass: number; // -15 to +15 dB (lowshelf 110 Hz)
  clarity: number; // -12 to +12 dB (peaking 1500 Hz)
  sharpness: number; // -15 to +15 dB (highshelf 3500 Hz) - حدة الصوت
  deHarsh: number; // -6 to 0 dB extra high-shelf cut at 5000 Hz
  limiter: boolean; // Soft compressor/limiter to prevent harsh clipping at 1000%
  levelerEnabled: boolean; // DynamicsCompressorNode (-24 dB, knee 12, ratio 4, 5ms/250ms)
  channelMode: AudioChannelMode; // Fix one-sided audio (mono mix / copy L / copy R)

  // Neural Denoiser
  denoiseEnabled: boolean;
  denoiseModel: DenoiseModelId;
  denoiseStrength: number; // 0 to 100 (%)

  // Feature 4: Right-click & video context menu unlocker
  unlockRightClick: boolean;
}

export const DEFAULT_SETTINGS: WebFlexSettings = {
  speed: 1.0,
  preservePitch: true,
  volume: 100,
  bass: 0,
  clarity: 0,
  sharpness: 0,
  deHarsh: 0,
  limiter: true,
  levelerEnabled: false,
  channelMode: 'stereo',
  denoiseEnabled: false,
  denoiseModel: 'dfn3',
  denoiseStrength: 80,
  unlockRightClick: false,
};

export interface TabStatusResponse {
  settings: WebFlexSettings;
  videoCount: number;
  audioActive: boolean;
  offscreenAudioActive: boolean;
  denoiserStatus: DenoiserStatus;
  globalEnabled: boolean;
  hostname: string;
  rememberedRightClick: boolean;
  supportedPage: boolean;
}

export interface GlobalConfig {
  enabled: boolean;
  settings: WebFlexSettings;
}

export type AudioPresetId =
  | 'flat'
  | 'deep_bass'
  | 'voice_clarity'
  | 'soft_boost'
  | 'clean_boost';

export interface AudioPreset {
  id: AudioPresetId;
  label: string;
  bass: number;
  clarity: number;
  sharpness: number;
  deHarsh?: number;
  denoiseEnabled?: boolean;
  denoiseStrength?: number;
  levelerEnabled?: boolean;
}

export const AUDIO_PRESETS: AudioPreset[] = [
  { id: 'flat', label: 'افتراضي', bass: 0, clarity: 0, sharpness: 0 },
  { id: 'deep_bass', label: 'بيز عميق', bass: 9, clarity: 1, sharpness: 2 },
  { id: 'voice_clarity', label: 'وضوح الكلام', bass: -2, clarity: 6, sharpness: 4 },
  { id: 'soft_boost', label: 'تخفيف الحدة', bass: 2, clarity: 1, sharpness: -7 },
  {
    id: 'clean_boost',
    label: 'رفع نظيف',
    bass: 0,
    clarity: 3,
    sharpness: -3,
    deHarsh: -3,
    denoiseEnabled: true,
    denoiseStrength: 100,
    levelerEnabled: true,
  },
];

export interface ChannelModeOption {
  id: AudioChannelMode;
  label: string;
}

export const CHANNEL_MODE_OPTIONS: ChannelModeOption[] = [
  { id: 'stereo', label: 'ستيريو عادي' },
  { id: 'mono', label: 'دمج معاً (Mono)' },
  { id: 'copy_right', label: 'اليمين للجهتين' },
  { id: 'copy_left', label: 'اليسار للجهتين' },
];

export interface DenoiseModelOption {
  id: DenoiseModelId;
  label: string;
}

export const DENOISE_MODEL_OPTIONS: DenoiseModelOption[] = [
  { id: 'dfn3', label: 'DeepFilterNet3' },
  { id: 'dpdfnet', label: 'DPDFNet 48k' },
  { id: 'gtcrn', label: 'GTCRN Fast' },
];

export const REMEMBERED_HOSTS_KEY = 'webflex_remembered_right_click_hosts';
export const GLOBAL_CONFIG_KEY = 'webflex_global_config';

const VALID_CHANNEL_MODES = new Set<AudioChannelMode>([
  'stereo',
  'mono',
  'copy_right',
  'copy_left',
]);

const VALID_DENOISE_MODELS = new Set<DenoiseModelId>(['dfn3', 'dpdfnet', 'gtcrn']);

export function isAudioProcessingNeeded(
  settings: Pick<
    WebFlexSettings,
    | 'volume'
    | 'bass'
    | 'clarity'
    | 'sharpness'
    | 'deHarsh'
    | 'channelMode'
    | 'denoiseEnabled'
    | 'levelerEnabled'
  >,
): boolean {
  return (
    settings.volume !== 100 ||
    settings.bass !== 0 ||
    settings.clarity !== 0 ||
    settings.sharpness !== 0 ||
    settings.deHarsh !== 0 ||
    settings.channelMode !== 'stereo' ||
    settings.denoiseEnabled ||
    settings.levelerEnabled
  );
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function sanitizeSettings(input: Partial<WebFlexSettings> | null | undefined): WebFlexSettings {
  const src = input && typeof input === 'object' ? input : {};
  const rawMode = src.channelMode ?? DEFAULT_SETTINGS.channelMode;
  const rawModel = src.denoiseModel ?? DEFAULT_SETTINGS.denoiseModel;

  const num = (val: unknown, fallback: number): number => {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  };

  return {
    speed: clamp(num(src.speed, DEFAULT_SETTINGS.speed) || 1, 0.25, 16),
    preservePitch:
      typeof src.preservePitch === 'boolean' ? src.preservePitch : DEFAULT_SETTINGS.preservePitch,
    volume: clamp(Math.round(num(src.volume, DEFAULT_SETTINGS.volume)), 0, 1000),
    bass: clamp(num(src.bass, DEFAULT_SETTINGS.bass), -15, 15),
    clarity: clamp(num(src.clarity, DEFAULT_SETTINGS.clarity), -12, 12),
    sharpness: clamp(num(src.sharpness, DEFAULT_SETTINGS.sharpness), -15, 15),
    deHarsh: clamp(num(src.deHarsh, DEFAULT_SETTINGS.deHarsh), -6, 0),
    limiter: typeof src.limiter === 'boolean' ? src.limiter : DEFAULT_SETTINGS.limiter,
    levelerEnabled:
      typeof src.levelerEnabled === 'boolean'
        ? src.levelerEnabled
        : DEFAULT_SETTINGS.levelerEnabled,
    channelMode: VALID_CHANNEL_MODES.has(rawMode) ? rawMode : DEFAULT_SETTINGS.channelMode,
    denoiseEnabled:
      typeof src.denoiseEnabled === 'boolean'
        ? src.denoiseEnabled
        : DEFAULT_SETTINGS.denoiseEnabled,
    denoiseModel: VALID_DENOISE_MODELS.has(rawModel) ? rawModel : DEFAULT_SETTINGS.denoiseModel,
    denoiseStrength: clamp(
      Math.round(num(src.denoiseStrength, DEFAULT_SETTINGS.denoiseStrength)),
      0,
      100,
    ),
    unlockRightClick: Boolean(src.unlockRightClick ?? DEFAULT_SETTINGS.unlockRightClick),
  };
}
