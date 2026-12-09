import { browser } from 'wxt/browser';
import type { DenoiseModelId, DenoiserStatus } from '../types';

export interface DenoiserHostOptions {
  ctx: AudioContext;
  enabled: boolean;
  model: DenoiseModelId;
  strength: number;
  onStatusChange?: (status: DenoiserStatus) => void;
  onWorkletReady?: (node: AudioWorkletNode) => void;
}

const compiledModules = new Map<'dfn3' | 'gtcrn', WebAssembly.Module>();
const compilingModules = new Map<'dfn3' | 'gtcrn', Promise<WebAssembly.Module | null>>();

export class DenoiserHost {
  private readonly ctx: AudioContext;
  private readonly onStatusChange?: (status: DenoiserStatus) => void;
  private readonly onWorkletReady?: (node: AudioWorkletNode) => void;

  private node: AudioWorkletNode | null = null;
  private initPromise: Promise<AudioWorkletNode | null> | null = null;
  private unavailable = false;
  private disposed = false;

  private dpdfnetWorker: Worker | null = null;
  private dpdfnetInitPromise: Promise<void> | null = null;
  private dpdfnetReady = false;

  private latestConfig: { enabled: boolean; model: DenoiseModelId; strength: number };
  private status: DenoiserStatus = 'idle';

  constructor(options: DenoiserHostOptions) {
    this.ctx = options.ctx;
    this.onStatusChange = options.onStatusChange;
    this.onWorkletReady = options.onWorkletReady;
    this.latestConfig = {
      enabled: options.enabled,
      model: options.model,
      strength: options.strength,
    };

    if (this.latestConfig.enabled) {
      void this.ensureInitialized();
    }
  }

  getNode(): AudioWorkletNode | null {
    return this.node;
  }

  getStatus(): DenoiserStatus {
    return this.status;
  }

  isUnavailable(): boolean {
    return this.unavailable;
  }

  private setStatus(next: DenoiserStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.onStatusChange?.(next);
  }

  private async loadWasmModule(model: 'dfn3' | 'gtcrn'): Promise<WebAssembly.Module | null> {
    const cached = compiledModules.get(model);
    if (cached) return cached;
    const inflight = compilingModules.get(model);
    if (inflight) return inflight;

    const path = model === 'dfn3' ? '/denoise/df_bg.wasm' : '/denoise/gtcrn.wasm';
    const promise = (async () => {
      try {
        const url = browser.runtime.getURL(path as '/denoise/df_bg.wasm');
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const bytes = await resp.arrayBuffer();
        const mod = await WebAssembly.compile(bytes);
        compiledModules.set(model, mod);
        if (!this.disposed) {
          this.node?.port.postMessage({ type: 'wasmModule', model, module: mod });
        }
        return mod;
      } catch {
        return null;
      } finally {
        compilingModules.delete(model);
      }
    })();

    compilingModules.set(model, promise);
    return promise;
  }

  private async ensureDpdfnetWorker(): Promise<void> {
    if (this.dpdfnetReady || this.disposed) return;
    if (this.dpdfnetInitPromise) return this.dpdfnetInitPromise;

    this.dpdfnetInitPromise = (async () => {
      try {
        const workerUrl = browser.runtime.getURL('/dpdfnet-worker.js' as '/offscreen.html');
        const worker = new Worker(workerUrl, { type: 'module' });
        this.dpdfnetWorker = worker;

        const channel = new MessageChannel();
        const wasmBaseUrl = browser.runtime.getURL('/denoise/' as '/offscreen.html');
        const modelUrl = browser.runtime.getURL(
          '/denoise/dpdfnet2_48khz_hr.onnx' as '/offscreen.html',
        );

        await new Promise<void>((resolve, reject) => {
          const onMsg = (ev: MessageEvent) => {
            const data = ev.data as { type?: string; message?: string } | undefined;
            if (data?.type === 'ready') {
              worker.removeEventListener('message', onMsg);
              resolve();
            } else if (data?.type === 'error') {
              worker.removeEventListener('message', onMsg);
              reject(new Error(data.message || 'DPDFNet worker init failed'));
            }
          };
          worker.addEventListener('message', onMsg);
          worker.addEventListener('error', (err) => {
            reject(new Error(err.message || 'DPDFNet worker crashed'));
          });
          worker.postMessage(
            {
              type: 'init',
              wasmBaseUrl,
              modelUrl,
              port: channel.port1,
            },
            [channel.port1],
          );
        });

        if (this.disposed) {
          channel.port2.close();
          worker.terminate();
          return;
        }

        this.dpdfnetReady = true;
        this.node?.port.postMessage({ type: 'dpdfnetPort', port: channel.port2 }, [channel.port2]);
      } catch {
        this.dpdfnetWorker?.terminate();
        this.dpdfnetWorker = null;
        this.dpdfnetReady = false;
      } finally {
        this.dpdfnetInitPromise = null;
      }
    })();

    return this.dpdfnetInitPromise;
  }

  private async prepareModelAssets(model: DenoiseModelId): Promise<void> {
    if (model === 'dfn3') {
      await Promise.all([this.loadWasmModule('dfn3'), this.loadWasmModule('gtcrn')]);
    } else if (model === 'gtcrn') {
      await this.loadWasmModule('gtcrn');
    } else if (model === 'dpdfnet') {
      await Promise.all([this.ensureDpdfnetWorker(), this.loadWasmModule('gtcrn')]);
    }
  }

  async ensureInitialized(): Promise<AudioWorkletNode | null> {
    if (this.disposed || this.unavailable) return null;
    if (this.node) return this.node;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        if (!this.ctx.audioWorklet) {
          throw new Error('AudioWorklet unsupported');
        }

        const workletUrl = browser.runtime.getURL('/denoise-worklet.js' as '/offscreen.html');
        await this.ctx.audioWorklet.addModule(workletUrl);

        if (this.disposed) return null;

        await this.prepareModelAssets(this.latestConfig.model);

        if (this.disposed) return null;

        const workletNode = new AudioWorkletNode(this.ctx, 'webflex-denoise-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCount: 2,
          channelCountMode: 'explicit',
          processorOptions: {
            enabled: this.latestConfig.enabled,
            model: this.latestConfig.model,
            strength: this.latestConfig.strength,
            wasmModules: {
              ...(compiledModules.has('dfn3') ? { dfn3: compiledModules.get('dfn3') } : {}),
              ...(compiledModules.has('gtcrn') ? { gtcrn: compiledModules.get('gtcrn') } : {}),
            },
          },
        });

        workletNode.port.onmessage = (ev: MessageEvent) => {
          const msg = ev.data as { type?: string; status?: DenoiserStatus } | undefined;
          if (msg?.type === 'status' && msg.status) {
            this.setStatus(msg.status);
          }
        };

        this.node = workletNode;
        this.onWorkletReady?.(workletNode);
        // Send latest config in case settings changed while assets compiled
        workletNode.port.postMessage({
          type: 'config',
          enabled: this.latestConfig.enabled,
          model: this.latestConfig.model,
          strength: this.latestConfig.strength,
        });

        return workletNode;
      } catch {
        this.unavailable = true;
        this.setStatus('unavailable');
        return null;
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  update(enabled: boolean, model: DenoiseModelId, strength: number): void {
    this.latestConfig = { enabled, model, strength };

    if (!enabled) {
      if (!this.unavailable) {
        this.setStatus('idle');
      }
      this.node?.port.postMessage({ type: 'config', enabled: false, model, strength });
      return;
    }

    if (this.unavailable) {
      this.setStatus('unavailable');
      return;
    }

    if (!this.node) {
      void this.ensureInitialized();
      return;
    }

    void this.prepareModelAssets(model).then(() => {
      if (!this.disposed && this.node) {
        this.node.port.postMessage({
          type: 'config',
          enabled: this.latestConfig.enabled,
          model: this.latestConfig.model,
          strength: this.latestConfig.strength,
        });
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    if (this.node) {
      try {
        this.node.port.postMessage({ type: 'dispose' });
        this.node.disconnect();
      } catch {
        // Ignore teardown errors
      }
      this.node = null;
    }
    if (this.dpdfnetWorker) {
      try {
        this.dpdfnetWorker.postMessage({ type: 'dispose' });
        this.dpdfnetWorker.terminate();
      } catch {
        // Ignore
      }
      this.dpdfnetWorker = null;
      this.dpdfnetReady = false;
    }
  }
}
