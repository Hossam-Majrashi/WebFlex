import { createAudioDspChain, type AudioDspChain, type AudioDspSettings } from './audioDsp';
import { isAudioProcessingNeeded, type DenoiserStatus, type WebFlexSettings } from './types';

let audioCtx: AudioContext | null = null;
const attachedChains = new WeakMap<HTMLMediaElement, AudioDspChain>();
const trackedElements = new Set<HTMLMediaElement>();

function ensureAudioContext(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null;
  if (!audioCtx) {
    try {
      audioCtx = new AudioContext({ sampleRate: 48000 });
    } catch {
      audioCtx = new AudioContext();
    }
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function isSafeForMediaElementSource(el: HTMLMediaElement): boolean {
  const src = el.currentSrc || el.getAttribute('src') || '';
  if (!src) return true;
  if (src.startsWith('blob:') || src.startsWith('data:')) return true;
  if (el.crossOrigin === 'anonymous' || el.crossOrigin === 'use-credentials') return true;
  try {
    const resolved = new URL(src, window.location.href);
    return resolved.origin === window.location.origin;
  } catch {
    return false;
  }
}

export function applyContentAudioFallback(
  mediaElements: HTMLMediaElement[],
  settings: WebFlexSettings,
  enabled: boolean,
  onDenoiserStatus?: (status: DenoiserStatus) => void,
) {
  const needsProcessing = enabled && isAudioProcessingNeeded(settings);

  if (!needsProcessing && trackedElements.size === 0) {
    return;
  }

  const effectiveSettings: AudioDspSettings = needsProcessing
    ? settings
    : {
        volume: 100,
        bass: 0,
        clarity: 0,
        sharpness: 0,
        deHarsh: 0,
        limiter: false,
        levelerEnabled: false,
        channelMode: 'stereo',
        denoiseEnabled: false,
        denoiseModel: settings.denoiseModel,
        denoiseStrength: settings.denoiseStrength,
      };

  for (const el of mediaElements) {
    let chain = attachedChains.get(el);
    if (!chain && needsProcessing) {
      if (!isSafeForMediaElementSource(el)) continue;
      const ctx = ensureAudioContext();
      if (!ctx) continue;
      try {
        const source = ctx.createMediaElementSource(el);
        chain = createAudioDspChain(ctx, source, effectiveSettings, onDenoiserStatus);
        attachedChains.set(el, chain);
        trackedElements.add(el);
      } catch {
        // Element may already be attached elsewhere or blocked
      }
    } else if (chain) {
      chain.update(effectiveSettings);
    }
  }
}
