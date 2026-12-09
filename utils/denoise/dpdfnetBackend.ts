import type { DenoiseBackend, DenoiseBackendInitOptions } from './types';

export class DpdfnetBackend implements DenoiseBackend {
  readonly id = 'dpdfnet' as const;
  readonly frameSize = 480; // 10 ms hop @ 48 kHz
  // 480 samples STFT/ISTFT synthesis overlap + 480 samples worker pipeline jitter = 960 samples (20 ms)
  readonly algorithmicDelaySamples = 960;
  readonly isAsync = true;

  private workerPort: MessagePort | null = null;
  private onAsyncFrame: ((left: Float32Array, right: Float32Array, elapsedMs: number) => void) | null =
    null;
  private onAsyncError: ((reason: string) => void) | null = null;

  init(options: DenoiseBackendInitOptions): void {
    this.dispose();
    if (!options.workerPort) {
      throw new Error('DPDFNet requires worker MessagePort');
    }
    this.workerPort = options.workerPort;
    this.onAsyncFrame = options.onAsyncFrame ?? null;
    this.onAsyncError = options.onAsyncError ?? null;

    this.workerPort.onmessage = (ev: MessageEvent) => {
      const data = ev.data as
        | { type: 'frame'; left: Float32Array; right: Float32Array; elapsedMs: number }
        | { type: 'error'; message: string }
        | undefined;
      if (!data) return;
      if (data.type === 'frame' && this.onAsyncFrame) {
        this.onAsyncFrame(data.left, data.right, data.elapsedMs);
      } else if (data.type === 'error' && this.onAsyncError) {
        this.onAsyncError(data.message);
      }
    };
    this.workerPort.postMessage({ type: 'reset' });
  }

  process(frame: Float32Array): Float32Array {
    // Async worker-backed model uses enqueueStereo; fallback returns frame if called directly
    return frame;
  }

  enqueueStereo(left: Float32Array, right: Float32Array): void {
    if (!this.workerPort) return;
    const lCopy = new Float32Array(left);
    const rCopy = new Float32Array(right);
    this.workerPort.postMessage(
      { type: 'process', left: lCopy, right: rCopy },
      [lCopy.buffer, rCopy.buffer],
    );
  }

  setStrength(_strength: number): void {
    // Strength 0..100% is handled via latency-compensated dry/wet blend inside the worklet
  }

  dispose(): void {
    if (this.workerPort) {
      try {
        this.workerPort.onmessage = null;
        this.workerPort.postMessage({ type: 'reset' });
      } catch {
        // Ignore closed port
      }
    }
    this.workerPort = null;
    this.onAsyncFrame = null;
    this.onAsyncError = null;
  }
}
