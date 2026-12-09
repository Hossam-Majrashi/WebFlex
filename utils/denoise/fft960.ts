/**
 * Exact 960-point Real FFT / Inverse Real FFT (960 = 4 * 4 * 4 * 3 * 5)
 * Matches numpy.fft.rfft / numpy.fft.irfft conventions:
 *   rfft(x[0..959]) -> interleaved [re0, im0, re1, im1, ..., re480, im480] (length 481 * 2 = 962)
 *   irfft(spec[0..961]) -> x[0..959] (scaled by 1/960)
 */

const N = 960;
const HALF_BINS = N / 2 + 1; // 481
const RADICES = [4, 4, 4, 3, 5] as const;

const COS3 = Math.cos((2 * Math.PI) / 3);
const SIN3 = Math.sin((2 * Math.PI) / 3);
const COS5_1 = Math.cos((2 * Math.PI) / 5);
const SIN5_1 = Math.sin((2 * Math.PI) / 5);
const COS5_2 = Math.cos((4 * Math.PI) / 5);
const SIN5_2 = Math.sin((4 * Math.PI) / 5);

// Precompute twiddle factors per stage for forward & inverse
interface StageTwiddles {
  r: number;
  q: number;
  stride: number;
  cosF: Float32Array;
  sinF: Float32Array;
  cosI: Float32Array;
  sinI: Float32Array;
}

const STAGES: StageTwiddles[] = (() => {
  const list: StageTwiddles[] = [];
  let stride = 1;
  for (const r of RADICES) {
    const q = N / (r * stride);
    const len = q * (r - 1);
    const cosF = new Float32Array(len);
    const sinF = new Float32Array(len);
    const cosI = new Float32Array(len);
    const sinI = new Float32Array(len);
    for (let k = 0; k < q; k++) {
      for (let m = 1; m < r; m++) {
        const angle = (2 * Math.PI * k * m) / (r * q);
        const idx = k * (r - 1) + (m - 1);
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        cosF[idx] = c;
        sinF[idx] = -s;
        cosI[idx] = c;
        sinI[idx] = s;
      }
    }
    list.push({ r, q, stride, cosF, sinF, cosI, sinI });
    stride *= r;
  }
  return list;
})();

function complexFft960(
  reIn: Float32Array,
  imIn: Float32Array,
  reOut: Float32Array,
  imOut: Float32Array,
  bRe: Float32Array,
  bIm: Float32Array,
  inverse: boolean,
): void {
  const sign = inverse ? 1 : -1;
  let aRe = reOut;
  let aIm = imOut;

  aRe.set(reIn);
  aIm.set(imIn);

  for (let s = 0; s < STAGES.length; s++) {
    const { r, q, stride, cosF, sinF, cosI, sinI } = STAGES[s]!;
    const twCos = inverse ? cosI : cosF;
    const twSin = inverse ? sinI : sinF;

    for (let k = 0; k < q; k++) {
      const twBase = k * (r - 1);
      for (let j = 0; j < stride; j++) {
        const outBase = j + stride * (r * k);
        if (r === 4) {
          const i0 = j + stride * k;
          const i1 = i0 + stride * q;
          const i2 = i1 + stride * q;
          const i3 = i2 + stride * q;

          const x0r = aRe[i0]!, x0i = aIm[i0]!;
          const x1r = aRe[i1]!, x1i = aIm[i1]!;
          const x2r = aRe[i2]!, x2i = aIm[i2]!;
          const x3r = aRe[i3]!, x3i = aIm[i3]!;

          const t0r = x0r + x2r, t0i = x0i + x2i;
          const t1r = x0r - x2r, t1i = x0i - x2i;
          const t2r = x1r + x3r, t2i = x1i + x3i;
          const t3r = x1r - x3r, t3i = x1i - x3i;

          const j3r = inverse ? -t3i : t3i;
          const j3i = inverse ? t3r : -t3r;

          const y0r = t0r + t2r, y0i = t0i + t2i;
          const y1r = t1r + j3r, y1i = t1i + j3i;
          const y2r = t0r - t2r, y2i = t0i - t2i;
          const y3r = t1r - j3r, y3i = t1i - j3i;

          bRe[outBase] = y0r;
          bIm[outBase] = y0i;

          const c1 = twCos[twBase]!, s1 = twSin[twBase]!;
          bRe[outBase + stride] = y1r * c1 - y1i * s1;
          bIm[outBase + stride] = y1r * s1 + y1i * c1;

          const c2 = twCos[twBase + 1]!, s2 = twSin[twBase + 1]!;
          bRe[outBase + 2 * stride] = y2r * c2 - y2i * s2;
          bIm[outBase + 2 * stride] = y2r * s2 + y2i * c2;

          const c3 = twCos[twBase + 2]!, s3 = twSin[twBase + 2]!;
          bRe[outBase + 3 * stride] = y3r * c3 - y3i * s3;
          bIm[outBase + 3 * stride] = y3r * s3 + y3i * c3;
        } else if (r === 3) {
          const i0 = j + stride * k;
          const i1 = i0 + stride * q;
          const i2 = i1 + stride * q;

          const x0r = aRe[i0]!, x0i = aIm[i0]!;
          const x1r = aRe[i1]!, x1i = aIm[i1]!;
          const x2r = aRe[i2]!, x2i = aIm[i2]!;

          const sr = x1r + x2r, si = x1i + x2i;
          const dr = x1r - x2r, di = x1i - x2i;
          const tr = x0r + COS3 * sr, ti = x0i + COS3 * si;
          const wr = sign * SIN3 * (-di);
          const wi = sign * SIN3 * dr;

          const y0r = x0r + sr, y0i = x0i + si;
          const y1r = tr + wr, y1i = ti + wi;
          const y2r = tr - wr, y2i = ti - wi;

          bRe[outBase] = y0r;
          bIm[outBase] = y0i;

          const c1 = twCos[twBase]!, s1 = twSin[twBase]!;
          bRe[outBase + stride] = y1r * c1 - y1i * s1;
          bIm[outBase + stride] = y1r * s1 + y1i * c1;

          const c2 = twCos[twBase + 1]!, s2 = twSin[twBase + 1]!;
          bRe[outBase + 2 * stride] = y2r * c2 - y2i * s2;
          bIm[outBase + 2 * stride] = y2r * s2 + y2i * c2;
        } else {
          // r === 5
          const i0 = j + stride * k;
          const i1 = i0 + stride * q;
          const i2 = i1 + stride * q;
          const i3 = i2 + stride * q;
          const i4 = i3 + stride * q;

          const x0r = aRe[i0]!, x0i = aIm[i0]!;
          const x1r = aRe[i1]!, x1i = aIm[i1]!;
          const x2r = aRe[i2]!, x2i = aIm[i2]!;
          const x3r = aRe[i3]!, x3i = aIm[i3]!;
          const x4r = aRe[i4]!, x4i = aIm[i4]!;

          const s14r = x1r + x4r, s14i = x1i + x4i;
          const d14r = x1r - x4r, d14i = x1i - x4i;
          const s23r = x2r + x3r, s23i = x2i + x3i;
          const d23r = x2r - x3r, d23i = x2i - x3i;

          const y0r = x0r + s14r + s23r;
          const y0i = x0i + s14i + s23i;

          const r1r = x0r + COS5_1 * s14r + COS5_2 * s23r;
          const r1i = x0i + COS5_1 * s14i + COS5_2 * s23i;
          const i1r = sign * (-SIN5_1 * d14i - SIN5_2 * d23i);
          const i1i = sign * (SIN5_1 * d14r + SIN5_2 * d23r);

          const r2r = x0r + COS5_2 * s14r + COS5_1 * s23r;
          const r2i = x0i + COS5_2 * s14i + COS5_1 * s23i;
          const i2r = sign * (-SIN5_2 * d14i + SIN5_1 * d23i);
          const i2i = sign * (SIN5_2 * d14r - SIN5_1 * d23r);

          const y1r = r1r + i1r, y1i = r1i + i1i;
          const y4r = r1r - i1r, y4i = r1i - i1i;
          const y2r = r2r + i2r, y2i = r2i + i2i;
          const y3r = r2r - i2r, y3i = r2i - i2i;

          bRe[outBase] = y0r;
          bIm[outBase] = y0i;

          const c1 = twCos[twBase]!, s1 = twSin[twBase]!;
          bRe[outBase + stride] = y1r * c1 - y1i * s1;
          bIm[outBase + stride] = y1r * s1 + y1i * c1;

          const c2 = twCos[twBase + 1]!, s2 = twSin[twBase + 1]!;
          bRe[outBase + 2 * stride] = y2r * c2 - y2i * s2;
          bIm[outBase + 2 * stride] = y2r * s2 + y2i * c2;

          const c3 = twCos[twBase + 2]!, s3 = twSin[twBase + 2]!;
          bRe[outBase + 3 * stride] = y3r * c3 - y3i * s3;
          bIm[outBase + 3 * stride] = y3r * s3 + y3i * c3;

          const c4 = twCos[twBase + 3]!, s4 = twSin[twBase + 3]!;
          bRe[outBase + 4 * stride] = y4r * c4 - y4i * s4;
          bIm[outBase + 4 * stride] = y4r * s4 + y4i * c4;
        }
      }
    }

    const tmpRe = aRe; aRe = bRe; bRe = tmpRe;
    const tmpIm = aIm; aIm = bIm; bIm = tmpIm;
  }

  if (aRe !== reOut) {
    reOut.set(aRe);
    imOut.set(aIm);
  }
}

export class Fft960 {
  private readonly reIn = new Float32Array(N);
  private readonly imIn = new Float32Array(N);
  private readonly reOut = new Float32Array(N);
  private readonly imOut = new Float32Array(N);
  private readonly tmpRe = new Float32Array(N);
  private readonly tmpIm = new Float32Array(N);

  /** Input: timeFrame[960] -> Output: specOut[962] ([re0, im0, ..., re480, im480]) */
  rfft(timeFrame: Float32Array, specOut: Float32Array): void {
    this.reIn.set(timeFrame);
    this.imIn.fill(0);
    complexFft960(this.reIn, this.imIn, this.reOut, this.imOut, this.tmpRe, this.tmpIm, false);
    for (let i = 0; i < HALF_BINS; i++) {
      specOut[i * 2] = this.reOut[i]!;
      specOut[i * 2 + 1] = this.imOut[i]!;
    }
  }

  /** Input: specIn[962] ([re0, im0, ..., re480, im480]) -> Output: timeOut[960] */
  irfft(specIn: Float32Array, timeOut: Float32Array): void {
    this.reIn[0] = specIn[0]!;
    this.imIn[0] = 0;
    const nyquist = HALF_BINS - 1; // 480
    this.reIn[nyquist] = specIn[nyquist * 2]!;
    this.imIn[nyquist] = 0;

    for (let i = 1; i < nyquist; i++) {
      const re = specIn[i * 2]!;
      const im = specIn[i * 2 + 1]!;
      this.reIn[i] = re;
      this.imIn[i] = im;
      this.reIn[N - i] = re;
      this.imIn[N - i] = -im;
    }

    complexFft960(this.reIn, this.imIn, this.reOut, this.imOut, this.tmpRe, this.tmpIm, true);
    const invN = 1 / N;
    for (let i = 0; i < N; i++) {
      timeOut[i] = this.reOut[i]! * invN;
    }
  }
}

export function createVorbisWindow960(): Float32Array {
  const win = new Float32Array(N);
  const half = N / 2;
  for (let i = 0; i < N; i++) {
    const s = Math.sin((0.5 * Math.PI * (i + 0.5)) / half);
    win[i] = Math.sin(0.5 * Math.PI * s * s);
  }
  return win;
}
