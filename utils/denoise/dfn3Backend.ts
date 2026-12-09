import type { DenoiseBackend, DenoiseBackendInitOptions } from './types';

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8', { ignoreBOM: true, fatal: false }).decode(bytes);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function strengthToAttenLimitDb(strength: number): number {
  const clamped = Math.min(100, Math.max(0, strength));
  if (clamped <= 0) return 0;
  // Map 1..100% smoothly to 1..100 dB attenuation limit inside DeepFilterNet3
  return clamped;
}

interface DfnWasmExports {
  memory: WebAssembly.Memory;
  __wbindgen_start: () => void;
  __wbindgen_malloc_command_export: (size: number, align: number) => number;
  __wbindgen_exn_store_command_export: (idx: number) => void;
  __externref_table_alloc_command_export: () => number;
  __wbindgen_externrefs: WebAssembly.Table;
  df_create_default: (attenLim: number) => number;
  df_free: (state: number) => void;
  df_get_frame_length: (state: number) => number;
  df_process_frame: (state: number, ptr: number, len: number) => Float32Array;
  df_set_atten_lim: (state: number, limDb: number) => void;
}

export class Dfn3Backend implements DenoiseBackend {
  readonly id = 'dfn3' as const;
  readonly algorithmicDelaySamples = 1440; // 30 ms STFT+lookahead at 48 kHz
  readonly isAsync = false;

  frameSize = 480;

  private wasm: DfnWasmExports | null = null;
  private handles: number[] = [];
  private cachedF32: Float32Array | null = null;
  private cachedU8: Uint8Array | null = null;

  private getF32(): Float32Array {
    if (!this.wasm) throw new Error('DFN3 not initialized');
    if (this.cachedF32 === null || this.cachedF32.byteLength === 0) {
      this.cachedF32 = new Float32Array(this.wasm.memory.buffer);
    }
    return this.cachedF32;
  }

  private getU8(): Uint8Array {
    if (!this.wasm) throw new Error('DFN3 not initialized');
    if (this.cachedU8 === null || this.cachedU8.byteLength === 0) {
      this.cachedU8 = new Uint8Array(this.wasm.memory.buffer);
    }
    return this.cachedU8;
  }

  init(options: DenoiseBackendInitOptions): void {
    this.dispose();

    if (!options.wasmModule) {
      throw new Error('DFN3 requires precompiled WebAssembly.Module');
    }

    const imports = {
      __proto__: null,
      './df_bg.js': {
        __proto__: null,
        __wbg___wbindgen_throw_6b64449b9b9ed33c: (ptr: number, len: number) => {
          const slice = this.getU8().subarray(ptr >>> 0, (ptr >>> 0) + len);
          throw new Error(decodeUtf8(slice));
        },
        __wbg_getRandomValues_cc7f052a444bb2ce: (arg0: number, arg1: number) => {
          try {
            const view = this.getU8().subarray(arg0 >>> 0, (arg0 >>> 0) + arg1);
            if (typeof globalThis.crypto?.getRandomValues === 'function') {
              globalThis.crypto.getRandomValues(view);
            } else {
              for (let i = 0; i < view.length; i++) {
                view[i] = (Math.random() * 256) | 0;
              }
            }
          } catch (e) {
            if (this.wasm) {
              const idx = this.wasm.__externref_table_alloc_command_export();
              this.wasm.__wbindgen_externrefs.set(idx, e);
              this.wasm.__wbindgen_exn_store_command_export(idx);
            }
          }
        },
        __wbg_new_from_slice_b6858b485924da4e: (ptr: number, len: number) => {
          const p = ptr >>> 0;
          return new Float32Array(this.getF32().subarray(p / 4, p / 4 + len));
        },
        __wbindgen_init_externref_table: () => {
          if (!this.wasm) return;
          const table = this.wasm.__wbindgen_externrefs;
          const offset = table.grow(4);
          table.set(0, undefined);
          table.set(offset + 0, undefined);
          table.set(offset + 1, null);
          table.set(offset + 2, true);
          table.set(offset + 3, false);
        },
      },
    };

    const instance = new WebAssembly.Instance(
      options.wasmModule,
      imports as unknown as WebAssembly.Imports,
    );
    const exports = instance.exports as unknown as DfnWasmExports;
    this.wasm = exports;
    this.cachedF32 = null;
    this.cachedU8 = null;
    exports.__wbindgen_start();

    const attenDb = strengthToAttenLimitDb(options.strength);
    const channelCount = Math.max(1, Math.min(2, options.channels));
    for (let ch = 0; ch < channelCount; ch++) {
      const handle = exports.df_create_default(attenDb) >>> 0;
      this.handles.push(handle);
    }

    if (this.handles.length > 0) {
      this.frameSize = exports.df_get_frame_length(this.handles[0]!) >>> 0;
    }
  }

  process(frame: Float32Array, channelIndex = 0): Float32Array {
    if (!this.wasm || this.handles.length === 0) {
      return frame;
    }
    const handle = this.handles[channelIndex] ?? this.handles[0]!;
    const ptr = this.wasm.__wbindgen_malloc_command_export(frame.length * 4, 4) >>> 0;
    this.getF32().set(frame, ptr / 4);
    return this.wasm.df_process_frame(handle, ptr, frame.length);
  }

  setStrength(strength: number): void {
    if (!this.wasm) return;
    const attenDb = strengthToAttenLimitDb(strength);
    for (const handle of this.handles) {
      this.wasm.df_set_atten_lim(handle, attenDb);
    }
  }

  dispose(): void {
    if (this.wasm) {
      for (const handle of this.handles) {
        try {
          this.wasm.df_free(handle);
        } catch {
          // Ignore teardown errors
        }
      }
    }
    this.handles = [];
    this.wasm = null;
    this.cachedF32 = null;
    this.cachedU8 = null;
  }
}
