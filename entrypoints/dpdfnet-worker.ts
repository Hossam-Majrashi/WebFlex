import * as ort from 'onnxruntime-web/wasm';
import { createVorbisWindow960, Fft960 } from '@/utils/denoise/fft960';

const WIN_LEN = 960;
const HOP_SIZE = 480;
const HALF_BINS = WIN_LEN / 2 + 1; // 481

// Parsed directly from dpdfnet2_48khz_hr.onnx metadata_props
interface DpdfnetMeta {
  stateSize: number;
  erbNormStateSize: number;
  specNormStateSize: number;
  erbNormInit: Float32Array;
  specNormInit: Float32Array;
}

function parseOnnxMetadata(onnxBytes: Uint8Array): DpdfnetMeta {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const findValue = (key: string): string => {
    const keyBytes = new TextEncoder().encode(key);
    outer: for (let i = 0; i <= onnxBytes.length - keyBytes.length - 4; i++) {
      for (let j = 0; j < keyBytes.length; j++) {
        if (onnxBytes[i + j] !== keyBytes[j]) continue outer;
      }
      let p = i + keyBytes.length;
      if (onnxBytes[p] !== 0x12) continue;
      p++;
      let len = 0;
      let shift = 0;
      while (p < onnxBytes.length) {
        const b = onnxBytes[p++]!;
        len |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
      }
      return decoder.decode(onnxBytes.subarray(p, p + len));
    }
    throw new Error(`Missing ONNX metadata key: ${key}`);
  };

  const stateSize = Number(findValue('state_size'));
  const erbNormStateSize = Number(findValue('erb_norm_state_size'));
  const specNormStateSize = Number(findValue('spec_norm_state_size'));
  const erbNormInit = new Float32Array(findValue('erb_norm_init').split(',').map(Number));
  const specNormInit = new Float32Array(findValue('spec_norm_init').split(',').map(Number));

  return { stateSize, erbNormStateSize, specNormStateSize, erbNormInit, specNormInit };
}

class DpdfnetChannelRunner {
  private readonly fft = new Fft960();
  private readonly stftBuf = new Float32Array(WIN_LEN);
  private readonly windowedFrame = new Float32Array(WIN_LEN);
  private readonly specBuf = new Float32Array(HALF_BINS * 2);
  private readonly olaBuf = new Float32Array(WIN_LEN);
  private readonly timeOutBuf = new Float32Array(WIN_LEN);
  private readonly window: Float32Array;
  private readonly initStateData: Float32Array;
  private stateTensor: ort.Tensor;

  constructor(window: Float32Array, initStateData: Float32Array) {
    this.window = window;
    this.initStateData = initStateData;
    this.stateTensor = new ort.Tensor('float32', new Float32Array(initStateData), [
      initStateData.length,
    ]);
  }

  reset(): void {
    this.stftBuf.fill(0);
    this.olaBuf.fill(0);
    this.stateTensor = new ort.Tensor('float32', new Float32Array(this.initStateData), [
      this.initStateData.length,
    ]);
  }

  async processHop(
    hop: Float32Array,
    session: ort.InferenceSession,
    inSpecName: string,
    inStateName: string,
    outSpecName: string,
    outStateName: string,
  ): Promise<Float32Array> {
    this.stftBuf.copyWithin(0, HOP_SIZE);
    this.stftBuf.set(hop, HOP_SIZE);
    for (let i = 0; i < WIN_LEN; i++) {
      this.windowedFrame[i] = this.stftBuf[i]! * this.window[i]!;
    }
    this.fft.rfft(this.windowedFrame, this.specBuf);

    const specTensor = new ort.Tensor('float32', this.specBuf, [1, 1, HALF_BINS, 2]);
    const outputs = await session.run({
      [inSpecName]: specTensor,
      [inStateName]: this.stateTensor,
    });

    const enhSpec = outputs[outSpecName]!.data as Float32Array;
    this.stateTensor = outputs[outStateName]!;

    this.fft.irfft(enhSpec, this.timeOutBuf);
    this.olaBuf.copyWithin(0, HOP_SIZE);
    this.olaBuf.fill(0, HOP_SIZE);
    for (let i = 0; i < WIN_LEN; i++) {
      this.olaBuf[i] = this.olaBuf[i]! + this.timeOutBuf[i]! * this.window[i]!;
    }

    return this.olaBuf.slice(0, HOP_SIZE);
  }
}

export default defineUnlistedScript(() => {
  let session: ort.InferenceSession | null = null;
  let chL: DpdfnetChannelRunner | null = null;
  let chR: DpdfnetChannelRunner | null = null;
  let workletPort: MessagePort | null = null;
  let processingQueue: Promise<void> = Promise.resolve();
  let queuedCount = 0;

  const initWorker = async (wasmBaseUrl: string, modelUrl: string) => {
    const wasmUrl = `${wasmBaseUrl}ort-wasm-simd-threaded.wasm`;
    const [wasmResp, modelResp] = await Promise.all([fetch(wasmUrl), fetch(modelUrl)]);
    if (!wasmResp.ok) {
      throw new Error(`Failed to fetch local ORT WASM runtime (${wasmResp.status})`);
    }
    if (!modelResp.ok) {
      throw new Error(`Failed to fetch local DPDFNet ONNX model (${modelResp.status})`);
    }
    const [wasmBytes, onnxBytes] = await Promise.all([
      wasmResp.arrayBuffer().then((buf) => new Uint8Array(buf)),
      modelResp.arrayBuffer().then((buf) => new Uint8Array(buf)),
    ]);

    ort.env.wasm.wasmBinary = wasmBytes;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;

    const meta = parseOnnxMetadata(onnxBytes);

    const initState = new Float32Array(meta.stateSize);
    initState.set(meta.erbNormInit, 0);
    initState.set(meta.specNormInit, meta.erbNormStateSize);

    session = await ort.InferenceSession.create(onnxBytes, {
      executionProviders: ['wasm'],
    });

    const win = createVorbisWindow960();
    chL = new DpdfnetChannelRunner(win, initState);
    chR = new DpdfnetChannelRunner(win, initState);
  };

  self.onmessage = (ev: MessageEvent) => {
    const msg = ev.data as
      | { type: 'init'; wasmBaseUrl: string; modelUrl: string; port: MessagePort }
      | { type: 'dispose' }
      | undefined;

    if (!msg) return;

    if (msg.type === 'init') {
      workletPort = msg.port;
      workletPort.onmessage = (portEv: MessageEvent) => {
        const pMsg = portEv.data as
          | { type: 'reset' }
          | { type: 'process'; left: Float32Array; right: Float32Array }
          | undefined;
        if (!pMsg) return;

        if (pMsg.type === 'reset') {
          chL?.reset();
          chR?.reset();
          return;
        }

        if (pMsg.type === 'process') {
          if (queuedCount > 6) {
            // Drop stale queued hops rather than building latency
            return;
          }
          queuedCount++;
          processingQueue = processingQueue
            .then(async () => {
              queuedCount--;
              if (!session || !chL || !chR || !workletPort) return;
              const t0 = performance.now();
              const inSpec = session.inputNames[0]!;
              const inState = session.inputNames[1]!;
              const outSpec = session.outputNames[0]!;
              const outState = session.outputNames[1]!;

              const outL = await chL.processHop(
                pMsg.left,
                session,
                inSpec,
                inState,
                outSpec,
                outState,
              );
              const outR = await chR.processHop(
                pMsg.right,
                session,
                inSpec,
                inState,
                outSpec,
                outState,
              );
              const elapsedMs = performance.now() - t0;
              workletPort.postMessage(
                { type: 'frame', left: outL, right: outR, elapsedMs },
                [outL.buffer, outR.buffer],
              );
            })
            .catch((err) => {
              queuedCount = Math.max(0, queuedCount - 1);
              workletPort?.postMessage({
                type: 'error',
                message: err instanceof Error ? err.message : String(err),
              });
            });
        }
      };

      initWorker(msg.wasmBaseUrl, msg.modelUrl)
        .then(() => {
          self.postMessage({ type: 'ready' });
        })
        .catch((err) => {
          self.postMessage({
            type: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        });
    } else if (msg.type === 'dispose') {
      workletPort?.close();
      workletPort = null;
      void session?.release();
      session = null;
    }
  };
});
