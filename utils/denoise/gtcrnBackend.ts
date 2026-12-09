import type { DenoiseBackend, DenoiseBackendInitOptions } from './types';

interface GtcrnWasmExports {
  c: WebAssembly.Memory; // memory
  d: () => void; // __wasm_call_ctors
  e: () => number; // _gtcrn_create
  f: (ptr: number) => void; // _free
  g: (state: number) => void; // _gtcrn_destroy
  i: (state: number, inPtr: number, outPtr: number) => void; // _gtcrn_process (16kHz, 256)
  j: (state: number, inPtr: number, outPtr: number) => void; // _gtcrn_process_48k (48kHz, 768)
  k: (size: number) => number; // _malloc
}

interface ChannelState {
  statePtr: number;
  inPtr: number;
  outPtr: number;
}

export class GtcrnBackend implements DenoiseBackend {
  readonly id = 'gtcrn' as const;
  readonly frameSize = 768; // 16 ms @ 48 kHz (internally resampled to 16 kHz in WASM)
  readonly algorithmicDelaySamples = 890; // ~18.5 ms STFT + resampler delay @ 48 kHz
  readonly isAsync = false;

  private exports: GtcrnWasmExports | null = null;
  private heapF32: Float32Array | null = null;
  private heapU8: Uint8Array | null = null;
  private channels: ChannelState[] = [];

  private updateViews(): void {
    if (!this.exports) return;
    const buf = this.exports.c.buffer;
    this.heapU8 = new Uint8Array(buf);
    this.heapF32 = new Float32Array(buf);
  }

  private getF32(): Float32Array {
    if (!this.exports) throw new Error('GTCRN not initialized');
    if (!this.heapF32 || this.heapF32.buffer !== this.exports.c.buffer) {
      this.updateViews();
    }
    return this.heapF32!;
  }

  private readCStr(ptr: number): string {
    if (!ptr || !this.heapU8) return '';
    let end = ptr;
    while (end < this.heapU8.length && this.heapU8[end] !== 0) end++;
    let out = '';
    for (let i = ptr; i < end; i++) {
      out += String.fromCharCode(this.heapU8[i]!);
    }
    return out;
  }

  init(options: DenoiseBackendInitOptions): void {
    this.dispose();

    if (!options.wasmModule) {
      throw new Error('GTCRN requires precompiled WebAssembly.Module');
    }

    const getHeapMax = () => 2147483648;
    const alignMemory = (size: number, alignment: number) =>
      Math.ceil(size / alignment) * alignment;

    const imports = {
      a: {
        a: (condPtr: number, filePtr: number, line: number, funcPtr: number) => {
          this.updateViews();
          throw new Error(
            `GTCRN assertion failed: ${this.readCStr(condPtr)} at ${this.readCStr(filePtr)}:${line} (${this.readCStr(funcPtr)})`,
          );
        },
        b: (requestedSize: number) => {
          if (!this.exports) return 0;
          const mem = this.exports.c;
          const req = requestedSize >>> 0;
          const maxHeapSize = getHeapMax();
          if (req > maxHeapSize) return 0;
          for (let cutDown = 1; cutDown <= 4; cutDown *= 2) {
            const overGrown = mem.buffer.byteLength * (1 + 0.2 / cutDown);
            const target = Math.min(
              maxHeapSize,
              alignMemory(Math.max(req, Math.min(overGrown, req + 100663296)), 65536),
            );
            const pages = ((target - mem.buffer.byteLength + 65535) / 65536) | 0;
            if (pages <= 0) return 1;
            try {
              mem.grow(pages);
              this.updateViews();
              return 1;
            } catch {
              // Retry smaller growth
            }
          }
          return 0;
        },
      },
    };

    const instance = new WebAssembly.Instance(options.wasmModule, imports);
    const exports = instance.exports as unknown as GtcrnWasmExports;
    this.exports = exports;
    this.updateViews();
    exports.d(); // __wasm_call_ctors

    const chCount = Math.max(1, Math.min(2, options.channels));
    for (let ch = 0; ch < chCount; ch++) {
      const statePtr = exports.e();
      const inPtr = exports.k(this.frameSize * 4);
      const outPtr = exports.k(this.frameSize * 4);
      if (!statePtr || !inPtr || !outPtr) {
        this.dispose();
        throw new Error('Failed to allocate GTCRN state/buffers');
      }
      this.channels.push({ statePtr, inPtr, outPtr });
    }
  }

  process(frame: Float32Array, channelIndex = 0): Float32Array {
    if (!this.exports || this.channels.length === 0) return frame;
    const ch = this.channels[channelIndex] ?? this.channels[0]!;
    this.getF32().set(frame, ch.inPtr / 4);
    this.exports.j(ch.statePtr, ch.inPtr, ch.outPtr);
    // Re-acquire view in case WASM memory grew during inference
    return this.getF32().slice(ch.outPtr / 4, ch.outPtr / 4 + this.frameSize);
  }

  setStrength(_strength: number): void {
    // GTCRN uses worklet dry/wet latency-compensated blending for strength 0..100%
  }

  dispose(): void {
    if (this.exports) {
      for (const ch of this.channels) {
        try {
          if (ch.inPtr) this.exports.f(ch.inPtr);
          if (ch.outPtr) this.exports.f(ch.outPtr);
          if (ch.statePtr) this.exports.g(ch.statePtr);
        } catch {
          // Ignore teardown errors
        }
      }
    }
    this.channels = [];
    this.exports = null;
    this.heapF32 = null;
    this.heapU8 = null;
  }
}
