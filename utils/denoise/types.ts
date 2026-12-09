import type { DenoiseModelId } from '../types';

export interface DenoiseBackendInitOptions {
  sampleRate: number;
  channels: number;
  strength: number; // 0..100
  wasmModule?: WebAssembly.Module;
  workerPort?: MessagePort;
  onAsyncFrame?: (left: Float32Array, right: Float32Array, elapsedMs: number) => void;
  onAsyncError?: (reason: string) => void;
}

export interface DenoiseBackend {
  readonly id: DenoiseModelId;
  readonly frameSize: number;
  readonly algorithmicDelaySamples: number;
  readonly isAsync: boolean;

  init(options: DenoiseBackendInitOptions): void;
  /** Synchronous processing for in-worklet WASM backends (dfn3, gtcrn). */
  process(frame: Float32Array, channelIndex?: number): Float32Array;
  /** Async dispatch for worker-backed models (dpdfnet). */
  enqueueStereo?(left: Float32Array, right: Float32Array): void;
  setStrength(strength: number): void;
  dispose(): void;
}
