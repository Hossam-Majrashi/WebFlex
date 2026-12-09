import { DenoiserHost } from './denoise/denoiserHost';
import type { AudioChannelMode, DenoiserStatus, WebFlexSettings } from './types';

export type AudioDspSettings = Pick<
  WebFlexSettings,
  | 'volume'
  | 'bass'
  | 'clarity'
  | 'sharpness'
  | 'deHarsh'
  | 'limiter'
  | 'levelerEnabled'
  | 'channelMode'
  | 'denoiseEnabled'
  | 'denoiseModel'
  | 'denoiseStrength'
>;

export interface AudioDspChain {
  update: (settings: AudioDspSettings) => void;
  getDenoiserStatus: () => DenoiserStatus;
  destroy: () => void;
}

const CHANNEL_MATRIX: Record<
  AudioChannelMode,
  { lToL: number; rToL: number; lToR: number; rToR: number }
> = {
  stereo: { lToL: 1, rToL: 0, lToR: 0, rToR: 1 },
  mono: { lToL: 0.7, rToL: 0.7, lToR: 0.7, rToR: 0.7 },
  copy_right: { lToL: 0, rToL: 1, lToR: 0, rToR: 1 },
  copy_left: { lToL: 1, rToL: 0, lToR: 1, rToR: 0 },
};

// The WaveShaper clamps any input outside [-1, 1] to the curve's end values.
// With a plain tanh curve over [-1, 1] the output was therefore hard-clipped flat at
// tanh(1) = 0.762 for every sample >= 1.0 (the limiter can overshoot at 500-1000% boost).
// Fix: scale the signal by 1/SOFT_CLIP_RANGE before the shaper, so the curve covers
// +/-SOFT_CLIP_RANGE of the real signal, and by SOFT_CLIP_RANGE after it.
// The transfer function is linear below KNEE and eases smoothly into full scale (1.0).
const SOFT_CLIP_RANGE = 4;
const SOFT_CLIP_KNEE = 0.5;

function softClipTransfer(s: number): number {
  const a = Math.abs(s);
  if (a <= SOFT_CLIP_KNEE) return s;
  const room = 1 - SOFT_CLIP_KNEE;
  const y = SOFT_CLIP_KNEE + room * Math.tanh((a - SOFT_CLIP_KNEE) / room);
  return s < 0 ? -y : y;
}

function createSoftClipCurve(samples = 16385): Float32Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(samples * Float32Array.BYTES_PER_ELEMENT);
  const curve = new Float32Array(buffer);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1; // shaper input domain [-1, 1]
    curve[i] = softClipTransfer(x * SOFT_CLIP_RANGE) / SOFT_CLIP_RANGE;
  }
  return curve;
}

const SOFT_CLIP_CURVE = createSoftClipCurve();

/**
 * Shared Web Audio DSP chain:
 * inputStereo
 *   -> High-pass 80 Hz
 *   -> [Neural Denoiser AudioWorklet with click-free bypass]
 *   -> 2x2 Channel Matrix (Stereo / Mono / Copy L / Copy R)
 *   -> Bass (lowshelf 110 Hz)
 *   -> Clarity (peaking 1500 Hz)
 *   -> Sharpness (highshelf 3500 Hz)
 *   -> De-Harsh (highshelf 5000 Hz, -6..0 dB)
 *   -> Master Gain (0..10x / 0..1000%)
 *   -> Leveler (DynamicsCompressorNode: -24 dB, knee 12, ratio 4, 5ms/250ms; optional)
 *   -> Limiter (DynamicsCompressorNode: -2 dB, knee 6, ratio 16, 2ms/150ms)
 *   -> Soft-Clip (gain 1/4 -> WaveShaperNode knee+tanh curve, oversample '4x' -> gain 4)
 *   -> Destination
 *
 * Limiter + Soft-Clip are forced ON whenever volume > 100%.
 */
export function createAudioDspChain(
  ctx: AudioContext,
  source: AudioNode,
  initialSettings: AudioDspSettings,
  onDenoiserStatus?: (status: DenoiserStatus) => void,
): AudioDspChain {
  // 1. Stereo normalizer
  const inputStereo = ctx.createGain();
  inputStereo.channelCount = 2;
  inputStereo.channelCountMode = 'explicit';
  inputStereo.channelInterpretation = 'speakers';

  // 2. High-pass 80 Hz (removes sub-bass rumble before denoiser & boost)
  const highPassFilter = ctx.createBiquadFilter();
  highPassFilter.type = 'highpass';
  highPassFilter.frequency.value = 80;
  highPassFilter.Q.value = 0.707;

  // 3. Neural denoiser bypass/active crossfade bus (prevents clicks on bypass/init)
  const workletBypassGain = ctx.createGain();
  const workletWetGain = ctx.createGain();
  const postDenoiseBus = ctx.createGain();

  let currentSettings: AudioDspSettings = { ...initialSettings };
  let workletNode: AudioWorkletNode | null = null;
  let denoiserStatus: DenoiserStatus = initialSettings.denoiseEnabled ? 'idle' : 'idle';

  const updateWorkletCrossfade = (immediate = false) => {
    const useWorklet =
      currentSettings.denoiseEnabled &&
      workletNode !== null &&
      !denoiserHost.isUnavailable() &&
      denoiserStatus !== 'bypassed' &&
      denoiserStatus !== 'unavailable';

    const bypassTarget = useWorklet ? 0 : 1;
    const wetTarget = useWorklet ? 1 : 0;

    if (immediate) {
      workletBypassGain.gain.value = bypassTarget;
      workletWetGain.gain.value = wetTarget;
    } else {
      const now = ctx.currentTime;
      workletBypassGain.gain.setTargetAtTime(bypassTarget, now, 0.015);
      workletWetGain.gain.setTargetAtTime(wetTarget, now, 0.015);
    }
  };

  const denoiserHost = new DenoiserHost({
    ctx,
    enabled: initialSettings.denoiseEnabled,
    model: initialSettings.denoiseModel,
    strength: initialSettings.denoiseStrength,
    onStatusChange: (nextStatus) => {
      denoiserStatus = nextStatus;
      updateWorkletCrossfade(false);
      onDenoiserStatus?.(nextStatus);
    },
    onWorkletReady: (node) => {
      workletNode = node;
      highPassFilter.connect(node);
      node.connect(workletWetGain);
      updateWorkletCrossfade(false);
    },
  });

  // 4. 2x2 Channel Matrix
  const splitter = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);
  const lToL = ctx.createGain();
  const rToL = ctx.createGain();
  const lToR = ctx.createGain();
  const rToR = ctx.createGain();

  // 5. EQ Filters
  const bassFilter = ctx.createBiquadFilter();
  bassFilter.type = 'lowshelf';
  bassFilter.frequency.value = 110;

  const clarityFilter = ctx.createBiquadFilter();
  clarityFilter.type = 'peaking';
  clarityFilter.frequency.value = 1500;
  clarityFilter.Q.value = 0.9;

  const sharpnessFilter = ctx.createBiquadFilter();
  sharpnessFilter.type = 'highshelf';
  sharpnessFilter.frequency.value = 3500;

  const deHarshFilter = ctx.createBiquadFilter();
  deHarshFilter.type = 'highshelf';
  deHarshFilter.frequency.value = 5000;

  // 6. Master Gain
  const gainNode = ctx.createGain();

  // 7. Optional Leveler (smooth crossfade)
  const levelerNode = ctx.createDynamicsCompressor();
  levelerNode.threshold.value = -24;
  levelerNode.knee.value = 12;
  levelerNode.ratio.value = 4;
  levelerNode.attack.value = 0.005;
  levelerNode.release.value = 0.25;

  const levelerDryGain = ctx.createGain();
  const levelerWetGain = ctx.createGain();
  const postLevelerBus = ctx.createGain();

  // 8. Limiter + Soft-Clip (smooth crossfade; forced ON when volume > 100%)
  const limiterNode = ctx.createDynamicsCompressor();
  limiterNode.threshold.value = -2;
  limiterNode.knee.value = 6;
  limiterNode.ratio.value = 16;
  limiterNode.attack.value = 0.002;
  limiterNode.release.value = 0.15;

  const softClipPre = ctx.createGain();
  softClipPre.gain.value = 1 / SOFT_CLIP_RANGE;
  const softClipNode = ctx.createWaveShaper();
  softClipNode.curve = SOFT_CLIP_CURVE;
  softClipNode.oversample = '4x';
  const softClipPost = ctx.createGain();
  softClipPost.gain.value = SOFT_CLIP_RANGE;

  const limiterDryGain = ctx.createGain();
  const limiterWetGain = ctx.createGain();

  // Wire graph
  source.connect(inputStereo);
  inputStereo.connect(highPassFilter);

  highPassFilter.connect(workletBypassGain);
  workletBypassGain.connect(postDenoiseBus);
  workletWetGain.connect(postDenoiseBus);

  postDenoiseBus.connect(splitter);
  splitter.connect(lToL, 0);
  splitter.connect(lToR, 0);
  splitter.connect(rToL, 1);
  splitter.connect(rToR, 1);

  lToL.connect(merger, 0, 0);
  rToL.connect(merger, 0, 0);
  lToR.connect(merger, 0, 1);
  rToR.connect(merger, 0, 1);

  merger.connect(bassFilter);
  bassFilter.connect(clarityFilter);
  clarityFilter.connect(sharpnessFilter);
  sharpnessFilter.connect(deHarshFilter);
  deHarshFilter.connect(gainNode);

  // Leveler stage
  gainNode.connect(levelerDryGain);
  gainNode.connect(levelerNode);
  levelerNode.connect(levelerWetGain);
  levelerDryGain.connect(postLevelerBus);
  levelerWetGain.connect(postLevelerBus);

  // Limiter + Soft-Clip stage
  postLevelerBus.connect(limiterDryGain);
  postLevelerBus.connect(limiterNode);
  limiterNode.connect(softClipPre);
  softClipPre.connect(softClipNode);
  softClipNode.connect(softClipPost);
  softClipPost.connect(limiterWetGain);
  limiterDryGain.connect(ctx.destination);
  limiterWetGain.connect(ctx.destination);

  const applyParams = (settings: AudioDspSettings) => {
    currentSettings = { ...settings };
    const now = ctx.currentTime;
    const smoothTime = 0.015;
    const matrix = CHANNEL_MATRIX[settings.channelMode] ?? CHANNEL_MATRIX.stereo;

    lToL.gain.setTargetAtTime(matrix.lToL, now, smoothTime);
    rToL.gain.setTargetAtTime(matrix.rToL, now, smoothTime);
    lToR.gain.setTargetAtTime(matrix.lToR, now, smoothTime);
    rToR.gain.setTargetAtTime(matrix.rToR, now, smoothTime);

    bassFilter.gain.setTargetAtTime(settings.bass, now, smoothTime);
    clarityFilter.gain.setTargetAtTime(settings.clarity, now, smoothTime);
    sharpnessFilter.gain.setTargetAtTime(settings.sharpness, now, smoothTime);
    deHarshFilter.gain.setTargetAtTime(settings.deHarsh, now, smoothTime);
    gainNode.gain.setTargetAtTime(Math.max(0, settings.volume / 100), now, smoothTime);

    const levelerOn = settings.levelerEnabled;
    levelerDryGain.gain.setTargetAtTime(levelerOn ? 0 : 1, now, smoothTime);
    levelerWetGain.gain.setTargetAtTime(levelerOn ? 1 : 0, now, smoothTime);

    // Force limiter + soft-clip ON whenever volume > 100%
    const protectOn = settings.limiter || settings.volume > 100;
    limiterDryGain.gain.setTargetAtTime(protectOn ? 0 : 1, now, smoothTime);
    limiterWetGain.gain.setTargetAtTime(protectOn ? 1 : 0, now, smoothTime);

    denoiserHost.update(
      settings.denoiseEnabled,
      settings.denoiseModel,
      settings.denoiseStrength,
    );
    updateWorkletCrossfade(false);
  };

  // Immediate initialization
  const initMatrix = CHANNEL_MATRIX[initialSettings.channelMode] ?? CHANNEL_MATRIX.stereo;
  lToL.gain.value = initMatrix.lToL;
  rToL.gain.value = initMatrix.rToL;
  lToR.gain.value = initMatrix.lToR;
  rToR.gain.value = initMatrix.rToR;
  bassFilter.gain.value = initialSettings.bass;
  clarityFilter.gain.value = initialSettings.clarity;
  sharpnessFilter.gain.value = initialSettings.sharpness;
  deHarshFilter.gain.value = initialSettings.deHarsh;
  gainNode.gain.value = Math.max(0, initialSettings.volume / 100);

  levelerDryGain.gain.value = initialSettings.levelerEnabled ? 0 : 1;
  levelerWetGain.gain.value = initialSettings.levelerEnabled ? 1 : 0;

  const initProtectOn = initialSettings.limiter || initialSettings.volume > 100;
  limiterDryGain.gain.value = initProtectOn ? 0 : 1;
  limiterWetGain.gain.value = initProtectOn ? 1 : 0;

  updateWorkletCrossfade(true);

  return {
    update: applyParams,
    getDenoiserStatus: () => denoiserHost.getStatus(),
    destroy: () => {
      denoiserHost.dispose();
      try {
        source.disconnect();
        inputStereo.disconnect();
        highPassFilter.disconnect();
        workletBypassGain.disconnect();
        workletWetGain.disconnect();
        postDenoiseBus.disconnect();
        splitter.disconnect();
        lToL.disconnect();
        rToL.disconnect();
        lToR.disconnect();
        rToR.disconnect();
        merger.disconnect();
        bassFilter.disconnect();
        clarityFilter.disconnect();
        sharpnessFilter.disconnect();
        deHarshFilter.disconnect();
        gainNode.disconnect();
        levelerNode.disconnect();
        levelerDryGain.disconnect();
        levelerWetGain.disconnect();
        postLevelerBus.disconnect();
        limiterNode.disconnect();
        softClipPre.disconnect();
        softClipNode.disconnect();
        softClipPost.disconnect();
        limiterDryGain.disconnect();
        limiterWetGain.disconnect();
      } catch {
        // Ignore disconnect errors on teardown
      }
    },
  };
}
