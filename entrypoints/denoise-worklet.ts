import type { DenoiseModelId, DenoiserStatus } from '@/utils/types';
import { Dfn3Backend } from '@/utils/denoise/dfn3Backend';
import { DpdfnetBackend } from '@/utils/denoise/dpdfnetBackend';
import { GtcrnBackend } from '@/utils/denoise/gtcrnBackend';
import type { DenoiseBackend } from '@/utils/denoise/types';

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;
declare const sampleRate: number;

class FloatRingBuffer {
  private readonly buf: Float32Array;
  private r = 0;
  private w = 0;
  count = 0;

  constructor(capacity: number) {
    this.buf = new Float32Array(capacity);
  }

  clear(): void {
    this.r = 0;
    this.w = 0;
    this.count = 0;
  }

  pushZeros(n: number): void {
    const cap = this.buf.length;
    for (let i = 0; i < n; i++) {
      if (this.count >= cap) {
        this.r = (this.r + 1) % cap;
        this.count--;
      }
      this.buf[this.w] = 0;
      this.w = (this.w + 1) % cap;
      this.count++;
    }
  }

  push(sample: number): void {
    const cap = this.buf.length;
    if (this.count >= cap) {
      this.r = (this.r + 1) % cap;
      this.count--;
    }
    this.buf[this.w] = sample;
    this.w = (this.w + 1) % cap;
    this.count++;
  }

  pushArray(arr: Float32Array): void {
    for (let i = 0; i < arr.length; i++) {
      this.push(arr[i]!);
    }
  }

  pop(): number {
    if (this.count <= 0) return 0;
    const v = this.buf[this.r]!;
    this.r = (this.r + 1) % this.buf.length;
    this.count--;
    return v;
  }

  popInto(dest: Float32Array): void {
    for (let i = 0; i < dest.length; i++) {
      dest[i] = this.pop();
    }
  }
}

const TARGET_RATE = 48000;

function nowMs(): number {
  return typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now()
    : Date.now();
}

export default defineUnlistedScript(() => {
  class WebFlexDenoiseProcessor extends AudioWorkletProcessor {
    private enabled = false;
    private requestedModel: DenoiseModelId = 'dfn3';
    private activeModel: DenoiseModelId | null = null;
    private bypassed = false;
    private strength = 80; // 0..100
    private currentWetMix = 0; // smoothed 0..1

    private wasmModules: Partial<Record<'dfn3' | 'gtcrn', WebAssembly.Module>> = {};
    private dpdfnetPort: MessagePort | null = null;
    private backend: DenoiseBackend | null = null;

    private readonly inRingL = new FloatRingBuffer(16384);
    private readonly inRingR = new FloatRingBuffer(16384);
    private readonly wetRingL = new FloatRingBuffer(32768);
    private readonly wetRingR = new FloatRingBuffer(32768);
    private readonly dryRingL = new FloatRingBuffer(32768);
    private readonly dryRingR = new FloatRingBuffer(32768);

    private frameBufL = new Float32Array(480);
    private frameBufR = new Float32Array(480);

    // Budget guard tracking
    private warmupFrames = 0;
    private slowFrameStreak = 0;
    private asyncUnderrunStreak = 0;

    // Optional fallback resampler if host AudioContext is not 48 kHz
    private readonly hostSampleRate: number =
      typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : TARGET_RATE;
    private resamplerInPhase = 0;
    private resamplerOutPhase = 0;
    private resamplerPrevL = 0;
    private resamplerPrevR = 0;
    private resamplerOutSampleL = 0;
    private resamplerOutSampleR = 0;

    constructor(options?: AudioWorkletNodeOptions) {
      super();
      const opts = (options?.processorOptions ?? {}) as {
        enabled?: boolean;
        model?: DenoiseModelId;
        strength?: number;
        wasmModules?: Partial<Record<'dfn3' | 'gtcrn', WebAssembly.Module>>;
        dpdfnetPort?: MessagePort;
      };

      this.enabled = Boolean(opts.enabled);
      this.requestedModel = opts.model ?? 'dfn3';
      this.strength = typeof opts.strength === 'number' ? opts.strength : 80;
      if (opts.wasmModules) {
        this.wasmModules = opts.wasmModules;
      }
      if (opts.dpdfnetPort) {
        this.dpdfnetPort = opts.dpdfnetPort;
      }

      if (this.enabled) {
        this.activateModel(this.requestedModel);
      } else {
        this.reportStatus('idle');
      }

      this.port.onmessage = (ev: MessageEvent) => {
        const msg = ev.data as
          | {
              type: 'config';
              enabled: boolean;
              model: DenoiseModelId;
              strength: number;
            }
          | { type: 'wasmModule'; model: 'dfn3' | 'gtcrn'; module: WebAssembly.Module }
          | { type: 'dpdfnetPort'; port: MessagePort }
          | { type: 'dispose' }
          | undefined;
        if (!msg) return;

        if (msg.type === 'wasmModule') {
          this.wasmModules[msg.model] = msg.module;
          if (this.enabled && (this.bypassed || this.activeModel !== this.requestedModel)) {
            if (this.requestedModel === msg.model) {
              this.activateModel(this.requestedModel);
            }
          }
        } else if (msg.type === 'dpdfnetPort') {
          this.dpdfnetPort = msg.port;
          if (this.enabled && this.requestedModel === 'dpdfnet' && this.activeModel !== 'dpdfnet') {
            this.activateModel('dpdfnet');
          }
        } else if (msg.type === 'config') {
          const prevEnabled = this.enabled;
          const prevModel = this.requestedModel;
          this.enabled = Boolean(msg.enabled);
          this.requestedModel = msg.model;
          this.strength = Math.min(100, Math.max(0, msg.strength));

          if (!this.enabled) {
            this.bypassed = false;
            this.backend?.setStrength(0);
            this.reportStatus('idle');
          } else {
            if (!prevEnabled || prevModel !== this.requestedModel || this.bypassed || !this.backend) {
              this.bypassed = false;
              this.activateModel(this.requestedModel);
            } else {
              this.backend.setStrength(this.strength);
            }
          }
        } else if (msg.type === 'dispose') {
          this.disposeBackend();
        }
      };
    }

    private reportStatus(status: DenoiserStatus, reason?: string): void {
      this.port.postMessage({ type: 'status', status, reason });
    }

    private disposeBackend(): void {
      if (this.backend) {
        this.backend.dispose();
        this.backend = null;
      }
      this.activeModel = null;
      this.inRingL.clear();
      this.inRingR.clear();
      this.wetRingL.clear();
      this.wetRingR.clear();
      this.dryRingL.clear();
      this.dryRingR.clear();
    }

    private activateModel(model: DenoiseModelId): void {
      this.disposeBackend();
      this.warmupFrames = 8;
      this.slowFrameStreak = 0;
      this.asyncUnderrunStreak = 0;
      this.currentWetMix = 0; // Ramp smoothly up in process() to eliminate clicks

      const tryInit = (target: DenoiseModelId): boolean => {
        try {
          let candidate: DenoiseBackend | null = null;
          if (target === 'dfn3' && this.wasmModules.dfn3) {
            const b = new Dfn3Backend();
            b.init({
              sampleRate: TARGET_RATE,
              channels: 2,
              strength: this.strength,
              wasmModule: this.wasmModules.dfn3,
            });
            candidate = b;
          } else if (target === 'gtcrn' && this.wasmModules.gtcrn) {
            const b = new GtcrnBackend();
            b.init({
              sampleRate: TARGET_RATE,
              channels: 2,
              strength: this.strength,
              wasmModule: this.wasmModules.gtcrn,
            });
            candidate = b;
          } else if (target === 'dpdfnet' && this.dpdfnetPort) {
            const b = new DpdfnetBackend();
            b.init({
              sampleRate: TARGET_RATE,
              channels: 2,
              strength: this.strength,
              workerPort: this.dpdfnetPort,
              onAsyncFrame: (left, right, elapsedMs) => {
                this.wetRingL.pushArray(left);
                this.wetRingR.pushArray(right);
                this.checkBudget(elapsedMs, 10.0);
              },
              onAsyncError: () => {
                this.handleBudgetExceeded();
              },
            });
            candidate = b;
          }

          if (!candidate) return false;

          this.backend = candidate;
          this.activeModel = target;
          this.bypassed = false;

          const fSize = candidate.frameSize;
          if (this.frameBufL.length !== fSize) {
            this.frameBufL = new Float32Array(fSize);
            this.frameBufR = new Float32Array(fSize);
          }

          // Prime wet & dry rings so dry signal aligns sample-accurately with denoised wet output
          const wetPrime = candidate.isAsync ? fSize * 2 : fSize;
          this.wetRingL.pushZeros(wetPrime);
          this.wetRingR.pushZeros(wetPrime);
          this.dryRingL.pushZeros(wetPrime + candidate.algorithmicDelaySamples);
          this.dryRingR.pushZeros(wetPrime + candidate.algorithmicDelaySamples);

          this.reportStatus(target);
          return true;
        } catch {
          return false;
        }
      };

      if (tryInit(model)) return;
      if (model !== 'gtcrn' && tryInit('gtcrn')) {
        this.reportStatus('gtcrn', 'fallback_unavailable');
        return;
      }

      // Requested model not loaded yet; stay bypassed cleanly without interrupting audio
      this.bypassed = true;
      this.reportStatus('bypassed', 'not_loaded');
    }

    private handleBudgetExceeded(): void {
      if (!this.enabled || this.bypassed) return;
      if (this.activeModel === 'dfn3' || this.activeModel === 'dpdfnet') {
        if (this.wasmModules.gtcrn) {
          this.activateModel('gtcrn');
          this.reportStatus('gtcrn', 'budget_fallback');
          return;
        }
      }
      this.disposeBackend();
      this.bypassed = true;
      this.reportStatus('bypassed', 'budget_bypass');
    }

    private checkBudget(elapsedMs: number, frameDurationMs: number): void {
      if (this.warmupFrames > 0) {
        this.warmupFrames--;
        return;
      }
      if (elapsedMs > frameDurationMs * 0.9) {
        this.slowFrameStreak++;
        if (this.slowFrameStreak >= 10) {
          this.handleBudgetExceeded();
        }
      } else {
        this.slowFrameStreak = Math.max(0, this.slowFrameStreak - 1);
      }
    }

    private pushInputResampled(inL: Float32Array, inR: Float32Array): void {
      if (this.hostSampleRate === TARGET_RATE) {
        this.inRingL.pushArray(inL);
        this.inRingR.pushArray(inR);
        this.dryRingL.pushArray(inL);
        this.dryRingR.pushArray(inR);
        return;
      }

      // Linear resampler for non-48kHz host AudioContext fallback
      const step = this.hostSampleRate / TARGET_RATE;
      for (let i = 0; i < inL.length; i++) {
        const sL = inL[i]!;
        const sR = inR[i]!;
        while (this.resamplerInPhase < 1) {
          const frac = this.resamplerInPhase;
          const vL = this.resamplerPrevL + (sL - this.resamplerPrevL) * frac;
          const vR = this.resamplerPrevR + (sR - this.resamplerPrevR) * frac;
          this.inRingL.push(vL);
          this.inRingR.push(vR);
          this.dryRingL.push(vL);
          this.dryRingR.push(vR);
          this.resamplerInPhase += step;
        }
        this.resamplerInPhase -= 1;
        this.resamplerPrevL = sL;
        this.resamplerPrevR = sR;
      }
    }

    override process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      const input = inputs[0];
      const output = outputs[0];
      if (!output || output.length === 0) return true;

      const outL = output[0]!;
      const outR = output[1] ?? output[0]!;
      const inL = input?.[0];
      const inR = input?.[1] ?? inL;

      if (!inL || !inR) {
        outL.fill(0);
        if (output[1]) outR.fill(0);
        return true;
      }

      const len = outL.length;
      const targetWet = this.enabled && !this.bypassed && this.backend ? this.strength / 100 : 0;

      // Fast pure passthrough when denoiser is idle and crossfade completed
      if (!this.backend || (!this.enabled && this.currentWetMix < 0.0001)) {
        outL.set(inL);
        if (output[1]) outR.set(inR);
        this.currentWetMix = 0;
        return true;
      }

      this.pushInputResampled(inL, inR);

      const backend = this.backend;
      const fSize = backend.frameSize;
      const frameBudgetMs = (fSize / TARGET_RATE) * 1000;

      while (this.inRingL.count >= fSize && this.inRingR.count >= fSize) {
        this.inRingL.popInto(this.frameBufL);
        this.inRingR.popInto(this.frameBufR);

        if (backend.isAsync && backend.enqueueStereo) {
          backend.enqueueStereo(this.frameBufL, this.frameBufR);
        } else {
          const t0 = nowMs();
          const cleanL = backend.process(this.frameBufL, 0);
          const cleanR = backend.process(this.frameBufR, 1);
          const elapsedMs = nowMs() - t0;

          this.wetRingL.pushArray(cleanL);
          this.wetRingR.pushArray(cleanR);
          this.checkBudget(elapsedMs, frameBudgetMs);
          if (this.bypassed || !this.backend) break;
        }
      }

      // Blend latency-compensated dry signal with denoised wet signal inside the worklet
      const smoothAlpha = 0.0014; // ~15 ms ramp at 48 kHz
      const outStep = TARGET_RATE / this.hostSampleRate;

      for (let i = 0; i < len; i++) {
        this.currentWetMix += (targetWet - this.currentWetMix) * smoothAlpha;

        let dL = 0;
        let dR = 0;
        let wL = 0;
        let wR = 0;

        if (this.hostSampleRate === TARGET_RATE) {
          dL = this.dryRingL.pop();
          dR = this.dryRingR.pop();
          if (this.wetRingL.count > 0 && this.wetRingR.count > 0) {
            wL = this.wetRingL.pop();
            wR = this.wetRingR.pop();
            this.asyncUnderrunStreak = 0;
          } else {
            wL = dL;
            wR = dR;
            if (backend.isAsync && this.enabled && !this.bypassed) {
              this.asyncUnderrunStreak++;
              if (this.asyncUnderrunStreak > 4800) {
                this.handleBudgetExceeded();
              }
            }
          }
          const mix = this.currentWetMix;
          const dryMix = 1 - mix;
          outL[i] = dL * dryMix + wL * mix;
          if (output[1]) {
            outR[i] = dR * dryMix + wR * mix;
          }
        } else {
          this.resamplerOutPhase += outStep;
          while (this.resamplerOutPhase >= 1) {
            this.resamplerOutPhase -= 1;
            dL = this.dryRingL.pop();
            dR = this.dryRingR.pop();
            wL = this.wetRingL.count > 0 ? this.wetRingL.pop() : dL;
            wR = this.wetRingR.count > 0 ? this.wetRingR.pop() : dR;
            const mix = this.currentWetMix;
            const dryMix = 1 - mix;
            this.resamplerOutSampleL = dL * dryMix + wL * mix;
            this.resamplerOutSampleR = dR * dryMix + wR * mix;
          }
          outL[i] = this.resamplerOutSampleL;
          if (output[1]) {
            outR[i] = this.resamplerOutSampleR;
          }
        }
      }

      // Suppress tail ticks when disabling completely
      if (!this.enabled && this.currentWetMix < 0.0001 && this.backend) {
        this.disposeBackend();
      }

      return true;
    }
  }

  registerProcessor('webflex-denoise-processor', WebFlexDenoiseProcessor);
});
