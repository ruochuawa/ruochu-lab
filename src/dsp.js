// 通信与数字信号处理核心算法（无外部依赖，浏览器与 Node 测试共用）

export const TWO_PI = Math.PI * 2;

/** 互补误差函数 erfc(x)，最大绝对误差 < 1.5e-7 */
export function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(
    -z * z - 1.26551223 +
    t * (1.00002368 +
    t * (0.37409196 +
    t * (0.09678418 +
    t * (-0.18628806 +
    t * (0.27886807 +
    t * (-1.13520398 +
    t * (1.48851587 +
    t * (-0.82215223 +
    t * 0.17087277))))))))
  );
  return x >= 0 ? r : 2 - r;
}

/** 原地基 2 快速傅里叶变换（长度须为 2 的幂） */
export function fftInPlace(re, im, inverse = false) {
  const n = re.length;
  if ((n & (n - 1)) !== 0) throw new Error('FFT 长度必须是 2 的幂');

  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (sign * TWO_PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/** 可复现随机数与标准正态分布发生器 */
export function createRng(seed = 20261226) {
  let s = seed >>> 0;
  let spare = null;
  function uniform() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function gaussian() {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = 0;
    let v = 0;
    while (u <= 1e-12) u = uniform();
    v = uniform();
    const mag = Math.sqrt(-2 * Math.log(u));
    spare = mag * Math.sin(TWO_PI * v);
    return mag * Math.cos(TWO_PI * v);
  }
  return { uniform, gaussian };
}

/** 一维格雷码映射表：输入二进制整数 -> PAM 电平下标 */
const PAM2_LEVELS = [-1, 1];
const PAM4_GRAY_TO_LEVEL = [-3, -1, 3, 1]; // 00->-3, 01->-1, 10->+3, 11->+1（相邻电平只差 1 比特）
const PAM8_GRAY_TO_LEVEL = [-7, -5, -1, -3, 7, 5, 1, 3]; // 000..-7, 001..-5, 011..-3, 010..-1, 110..+1, 111..+3, 101..+5, 100..+7
const GRAY3_ORDER = [0, 1, 3, 2, 6, 7, 5, 4]; // 8PSK 角度序号 -> 3 比特格雷码

export const MOD_SCHEMES = {
  BPSK: { id: 'BPSK', name: 'BPSK（二相相移键控）', bitsPerSymbol: 1 },
  QPSK: { id: 'QPSK', name: 'QPSK（四相相移键控）', bitsPerSymbol: 2 },
  '8PSK': { id: '8PSK', name: '8PSK（八相相移键控）', bitsPerSymbol: 3 },
  '16QAM': { id: '16QAM', name: '16-QAM（十六进制正交调幅）', bitsPerSymbol: 4 },
  '64QAM': { id: '64QAM', name: '64-QAM（六十四进制正交调幅）', bitsPerSymbol: 6 },
};

const CONSTELLATION_CACHE = new Map();

/** 生成归一化平均功率 E[|s|^2] = 1 的格雷码星座表 */
export function getConstellation(scheme) {
  if (CONSTELLATION_CACHE.has(scheme)) return CONSTELLATION_CACHE.get(scheme);
  const info = MOD_SCHEMES[scheme];
  if (!info) throw new Error(`未知调制方式: ${scheme}`);
  const k = info.bitsPerSymbol;
  const M = 1 << k;
  const points = new Array(M);

  if (scheme === 'BPSK') {
    for (let b = 0; b < 2; b++) {
      points[b] = { index: b, bits: [b], i: PAM2_LEVELS[b], q: 0 };
    }
  } else if (scheme === 'QPSK') {
    const scale = 1 / Math.SQRT2;
    for (let idx = 0; idx < 4; idx++) {
      const b0 = (idx >> 1) & 1;
      const b1 = idx & 1;
      points[idx] = {
        index: idx,
        bits: [b0, b1],
        i: PAM2_LEVELS[b0] * scale,
        q: PAM2_LEVELS[b1] * scale,
      };
    }
  } else if (scheme === '8PSK') {
    for (let pos = 0; pos < 8; pos++) {
      const grayVal = GRAY3_ORDER[pos];
      const angle = (pos * Math.PI) / 4;
      points[grayVal] = {
        index: grayVal,
        bits: [(grayVal >> 2) & 1, (grayVal >> 1) & 1, grayVal & 1],
        i: Math.cos(angle),
        q: Math.sin(angle),
      };
    }
  } else if (scheme === '16QAM') {
    const scale = 1 / Math.sqrt(10);
    for (let idx = 0; idx < 16; idx++) {
      const gi = (idx >> 2) & 3;
      const gq = idx & 3;
      points[idx] = {
        index: idx,
        bits: [(idx >> 3) & 1, (idx >> 2) & 1, (idx >> 1) & 1, idx & 1],
        i: PAM4_GRAY_TO_LEVEL[gi] * scale,
        q: PAM4_GRAY_TO_LEVEL[gq] * scale,
      };
    }
  } else if (scheme === '64QAM') {
    const scale = 1 / Math.sqrt(42);
    for (let idx = 0; idx < 64; idx++) {
      const gi = (idx >> 3) & 7;
      const gq = idx & 7;
      points[idx] = {
        index: idx,
        bits: [
          (idx >> 5) & 1, (idx >> 4) & 1, (idx >> 3) & 1,
          (idx >> 2) & 1, (idx >> 1) & 1, idx & 1,
        ],
        i: PAM8_GRAY_TO_LEVEL[gi] * scale,
        q: PAM8_GRAY_TO_LEVEL[gq] * scale,
      };
    }
  }

  CONSTELLATION_CACHE.set(scheme, points);
  return points;
}

/** 比特数组映射为复数符号序列 */
export function modulateBits(bits, scheme) {
  const table = getConstellation(scheme);
  const k = MOD_SCHEMES[scheme].bitsPerSymbol;
  const nSym = Math.floor(bits.length / k);
  const symI = new Float64Array(nSym);
  const symQ = new Float64Array(nSym);
  const indices = new Uint8Array(nSym);

  for (let s = 0; s < nSym; s++) {
    let val = 0;
    const base = s * k;
    for (let b = 0; b < k; b++) val = (val << 1) | (bits[base + b] & 1);
    const pt = table[val];
    symI[s] = pt.i;
    symQ[s] = pt.q;
    indices[s] = val;
  }
  return { symI, symQ, indices };
}

/** 最小欧氏距离硬判决解调 */
export function demodulateSymbols(rxI, rxQ, scheme) {
  const table = getConstellation(scheme);
  const k = MOD_SCHEMES[scheme].bitsPerSymbol;
  const M = table.length;
  const nSym = rxI.length;
  const outBits = new Uint8Array(nSym * k);
  const decidedI = new Float64Array(nSym);
  const decidedQ = new Float64Array(nSym);

  for (let s = 0; s < nSym; s++) {
    const x = rxI[s];
    const y = rxQ[s];
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let m = 0; m < M; m++) {
      const dx = x - table[m].i;
      const dy = y - table[m].q;
      const d = dx * dx + dy * dy;
      if (d < bestDist) {
        bestDist = d;
        bestIdx = m;
      }
    }
    const pt = table[bestIdx];
    decidedI[s] = pt.i;
    decidedQ[s] = pt.q;
    const base = s * k;
    for (let b = 0; b < k; b++) outBits[base + b] = pt.bits[b];
  }
  return { bits: outBits, decidedI, decidedQ };
}

/** 高斯白噪声信道下格雷映射理论误比特率（BER） */
export function theoreticalBer(scheme, ebN0Db) {
  const ebN0 = Math.pow(10, ebN0Db / 10);
  if (scheme === 'BPSK' || scheme === 'QPSK') {
    return 0.5 * erfc(Math.sqrt(ebN0));
  }
  if (scheme === '8PSK') {
    const esN0 = 3 * ebN0;
    return Math.min(0.5, (1 / 3) * erfc(Math.sqrt(esN0) * Math.sin(Math.PI / 8)));
  }
  if (scheme === '16QAM') {
    // 方形 M-QAM 精确前两阶格雷误比特公式 (M=16, k=4)
    const arg = Math.sqrt((2 / 5) * ebN0);
    const p1 = 0.375 * erfc(arg);
    const p2 = 0.25 * erfc(3 * arg);
    return Math.max(0, Math.min(0.5, p1 + p2 - 0.125 * erfc(5 * arg)));
  }
  if (scheme === '64QAM') {
    // M=64, k=6 格雷编码方形 QAM 高精度理论近似
    const arg = Math.sqrt((1 / 7) * ebN0);
    return Math.max(0, Math.min(0.5, (7 / 12) * erfc(arg) + (1 / 2) * erfc(3 * arg) - (1 / 12) * erfc(5 * arg)));
  }
  return 0.5;
}

/** 设计单位能量归一化的根升余弦脉冲成形滤波器（SRRC） */
export function designSrrc(sps = 8, spanSymbols = 8, alpha = 0.35) {
  const N = sps * spanSymbols;
  const taps = new Float64Array(N + 1);
  const half = N / 2;
  const a = Math.max(0.01, Math.min(1, alpha));

  for (let n = 0; n <= N; n++) {
    const t = (n - half) / sps; // 以符号周期 T 为单位
    if (Math.abs(t) < 1e-10) {
      taps[n] = 1 - a + (4 * a) / Math.PI;
    } else if (Math.abs(Math.abs(4 * a * t) - 1) < 1e-7) {
      taps[n] = (a / Math.SQRT2) * (
        (1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * a)) +
        (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * a))
      );
    } else {
      const num = Math.sin(Math.PI * t * (1 - a)) + 4 * a * t * Math.cos(Math.PI * t * (1 + a));
      const den = Math.PI * t * (1 - Math.pow(4 * a * t, 2));
      taps[n] = num / den;
    }
  }

  let energy = 0;
  for (let i = 0; i < taps.length; i++) energy += taps[i] * taps[i];
  const norm = Math.sqrt(energy);
  for (let i = 0; i < taps.length; i++) taps[i] /= norm;
  return taps;
}

/** 实系数 FIR 卷积（线性卷积，返回完整长度） */
export function convolveReal(signal, taps) {
  const n = signal.length;
  const m = taps.length;
  const out = new Float64Array(n + m - 1);
  for (let i = 0; i < n; i++) {
    const x = signal[i];
    if (x === 0) continue;
    for (let j = 0; j < m; j++) {
      out[i + j] += x * taps[j];
    }
  }
  return out;
}

/** 线性插值采样（支持亚采样周期定时偏移） */
function sampleAt(arr, pos) {
  const idx = Math.floor(pos);
  const frac = pos - idx;
  const i0 = Math.max(0, Math.min(arr.length - 1, idx));
  const i1 = Math.max(0, Math.min(arr.length - 1, idx + 1));
  return arr[i0] * (1 - frac) + arr[i1] * frac;
}

/**
 * 完整基带链路仿真：
 * 比特流 -> 格雷映射 -> 过采样脉冲成形(SRRC) -> 多径回波 + 载波相偏/频偏 + AWGN -> 匹配滤波(SRRC) -> 抽样判决
 */
export function simulateModemFrame({
  bits,
  scheme = '16QAM',
  ebN0Db = 14,
  alpha = 0.35,
  phaseDeg = 0,
  freqDriftDegPer100Sym = 0,
  echoAmp = 0,
  echoDelaySymbols = 1.25,
  timingOffset = 0, // -0.45 ~ +0.45 符号周期
  autoCarrierRecovery = false,
  sps = 8,
  spanSymbols = 8,
  rng = createRng(),
}) {
  const k = MOD_SCHEMES[scheme].bitsPerSymbol;
  const { symI, symQ } = modulateBits(bits, scheme);
  const nSym = symI.length;
  const srrc = designSrrc(sps, spanSymbols, alpha);

  // 1. 过采样冲激串 + 发射根升余弦成形
  const upLen = nSym * sps;
  const upI = new Float64Array(upLen);
  const upQ = new Float64Array(upLen);
  for (let s = 0; s < nSym; s++) {
    upI[s * sps] = symI[s];
    upQ[s * sps] = symQ[s];
  }
  const txI = convolveReal(upI, srrc);
  const txQ = convolveReal(upQ, srrc);
  const len = txI.length;

  // 2. 多径反射 + 载波相位偏移与慢频偏 + 高斯白噪声
  // 因为 srrc 满足 sum(h^2)=1，发射冲激能量 E_s=1，接收匹配滤波后噪声方差 = sigma_sample^2 * sum(h^2) = sigma_sample^2
  // 从而符号抽样点单路噪声方差恰为 N0/2 = 1 / (2 * k * Eb/N0)
  const ebN0 = Math.pow(10, ebN0Db / 10);
  const noiseStd = Math.sqrt(1 / (2 * k * ebN0));
  const echoDelaySamples = echoDelaySymbols * sps;
  const baseRad = (phaseDeg * Math.PI) / 180;
  const driftPerSample = ((freqDriftDegPer100Sym * Math.PI) / 180) / (100 * sps);

  const chI = new Float64Array(len);
  const chQ = new Float64Array(len);
  const centerDelay = (srrc.length - 1) / 2;

  for (let n = 0; n < len; n++) {
    let xi = txI[n];
    let xq = txQ[n];
    if (echoAmp > 0 && n >= echoDelaySamples) {
      // 两径信道：反射径带 35° 固定反射相移，模拟真实墙面/多径串扰
      const ei = sampleAt(txI, n - echoDelaySamples);
      const eq = sampleAt(txQ, n - echoDelaySamples);
      const c = 0.819152;
      const s = 0.573576;
      xi += echoAmp * (ei * c - eq * s);
      xq += echoAmp * (ei * s + eq * c);
    }
    const theta = baseRad + driftPerSample * Math.max(0, n - centerDelay);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const rotI = xi * cosT - xq * sinT;
    const rotQ = xi * sinT + xq * cosT;

    chI[n] = rotI + noiseStd * rng.gaussian();
    chQ[n] = rotQ + noiseStd * rng.gaussian();
  }

  // 3. 接收端根升余弦匹配滤波
  const mfI = convolveReal(chI, srrc);
  const mfQ = convolveReal(chQ, srrc);
  const totalDelay = srrc.length - 1; // 发射 + 接收滤波器总群时延

  // 4. 符号同步抽样（包含用户设定的定时偏差）
  const rxSymI = new Float64Array(nSym);
  const rxSymQ = new Float64Array(nSym);
  const timingSamples = timingOffset * sps;

  for (let s = 0; s < nSym; s++) {
    const pos = totalDelay + s * sps + timingSamples;
    rxSymI[s] = sampleAt(mfI, pos);
    rxSymQ[s] = sampleAt(mfQ, pos);
  }

  // 5. 可选导频/判决引导载波相位跟踪补偿
  if (autoCarrierRecovery) {
    let errAngle = 0;
    const alphaLoop = 0.08;
    for (let s = 0; s < nSym; s++) {
      // 先用当前估计角旋回
      const c = Math.cos(-errAngle);
      const sn = Math.sin(-errAngle);
      const corrI = rxSymI[s] * c - rxSymQ[s] * sn;
      const corrQ = rxSymI[s] * sn + rxSymQ[s] * c;
      // 与理想发射符号（导频辅助）或最近点比较相位误差
      const refI = symI[s];
      const refQ = symQ[s];
      const cross = refI * corrQ - refQ * corrI;
      const dot = refI * corrI + refQ * corrQ;
      const dPhi = Math.atan2(cross, Math.max(1e-6, dot));
      errAngle += alphaLoop * dPhi;
      const c2 = Math.cos(-errAngle);
      const s2 = Math.sin(-errAngle);
      rxSymI[s] = rxSymI[s] * c2 - rxSymQ[s] * s2;
      rxSymQ[s] = rxSymI[s] * 0 + (corrI * Math.cos(-alphaLoop * dPhi) - corrQ * Math.sin(-alphaLoop * dPhi));
      rxSymQ[s] = corrI * Math.sin(-alphaLoop * dPhi) + corrQ * Math.cos(-alphaLoop * dPhi);
      rxSymI[s] = corrI * Math.cos(-alphaLoop * dPhi) - corrQ * Math.sin(-alphaLoop * dPhi);
    }
  }

  // 6. 解调、统计误比特数与 EVM（误差矢量幅度）
  const { bits: rxBits } = demodulateSymbols(rxSymI, rxSymQ, scheme);
  const usedBitLen = nSym * k;
  // 跳过首尾各 4 个符号的滤波器瞬态边缘（多径和定时偏移下更真实反映稳态）
  const guardSym = Math.min(4, Math.floor(nSym / 8));
  let bitErrors = 0;
  let countedBits = 0;
  let errPow = 0;
  let refPow = 0;

  for (let s = guardSym; s < nSym - guardSym; s++) {
    const di = rxSymI[s] - symI[s];
    const dq = rxSymQ[s] - symQ[s];
    errPow += di * di + dq * dq;
    refPow += symI[s] * symI[s] + symQ[s] * symQ[s];
    const base = s * k;
    for (let b = 0; b < k; b++) {
      if (rxBits[base + b] !== (bits[base + b] & 1)) bitErrors++;
      countedBits++;
    }
  }

  const evmRms = refPow > 0 ? Math.sqrt(errPow / refPow) : 0;

  return {
    txSymI: symI,
    txSymQ: symQ,
    rxSymI,
    rxSymQ,
    rxBits,
    usedBitLen,
    mfI,
    mfQ,
    chI,
    chQ,
    totalDelay,
    sps,
    bitErrors,
    countedBits,
    ber: countedBits > 0 ? bitErrors / countedBits : 0,
    evmPercent: evmRms * 100,
    evmDb: evmRms > 1e-9 ? 20 * Math.log10(evmRms) : -120,
  };
}

/** 计算复基带信号的 Welch 平均功率谱密度（返回双边频率 [-0.5, 0.5) 与 dB 数组） */
export function computeWelchPsd(sigI, sigQ, fftSize = 256) {
  const hop = fftSize >> 1;
  const psd = new Float64Array(fftSize);
  const win = new Float64Array(fftSize);
  let winPow = 0;
  for (let i = 0; i < fftSize; i++) {
    win[i] = 0.5 * (1 - Math.cos((TWO_PI * i) / (fftSize - 1)));
    winPow += win[i] * win[i];
  }

  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  let segments = 0;

  for (let start = 0; start + fftSize <= sigI.length; start += hop) {
    for (let i = 0; i < fftSize; i++) {
      re[i] = sigI[start + i] * win[i];
      im[i] = (sigQ ? sigQ[start + i] : 0) * win[i];
    }
    fftInPlace(re, im, false);
    for (let k = 0; k < fftSize; k++) {
      psd[k] += (re[k] * re[k] + im[k] * im[k]) / winPow;
    }
    segments++;
  }

  if (segments === 0) {
    for (let i = 0; i < fftSize; i++) {
      const idx = i < sigI.length ? i : 0;
      re[i] = (sigI[idx] || 0) * win[i];
      im[i] = (sigQ ? sigQ[idx] || 0 : 0) * win[i];
    }
    fftInPlace(re, im, false);
    for (let k = 0; k < fftSize; k++) {
      psd[k] = (re[k] * re[k] + im[k] * im[k]) / winPow;
    }
    segments = 1;
  }

  // FFT 移频：把零频移到中心
  const db = new Float64Array(fftSize);
  let maxDb = -200;
  for (let k = 0; k < fftSize; k++) {
    const src = (k + (fftSize >> 1)) % fftSize;
    const val = Math.max(1e-12, psd[src] / segments);
    db[k] = 10 * Math.log10(val);
    if (db[k] > maxDb) maxDb = db[k];
  }
  for (let k = 0; k < fftSize; k++) db[k] -= maxDb; // 归一化峰值 0 dB
  return db;
}

/** ================= 数字滤波器设计（FIR 窗函数法 + IIR 巴特沃斯双二阶级联 + FPGA 定点量化） ================= */

function windowValue(type, n, N) {
  if (N <= 1) return 1;
  const x = (TWO_PI * n) / (N - 1);
  if (type === 'rect') return 1;
  if (type === 'hann') return 0.5 - 0.5 * Math.cos(x);
  if (type === 'blackman') return 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x);
  // 默认海明窗 hamming
  return 0.54 - 0.46 * Math.cos(x);
}

function lowpassSinc(fcNorm, m) {
  // fcNorm = fc / fs，范围 (0, 0.5)
  if (Math.abs(m) < 1e-12) return 2 * fcNorm;
  return Math.sin(TWO_PI * fcNorm * m) / (Math.PI * m);
}

/**
 * 设计线性相位 FIR 滤波器
 * @param {object} opts
 * @param {'lowpass'|'highpass'|'bandpass'|'bandstop'} opts.mode
 * @param {number} opts.order 阶数（抽头数 = order + 1，高通/带阻自动对齐为偶数阶保证 I 型线性相位）
 * @param {number} opts.fs 采样率 (Hz)
 * @param {number} opts.fc1 第一截止频率 (Hz)
 * @param {number} opts.fc2 第二截止频率 (Hz，带通/带阻使用)
 * @param {'hamming'|'hann'|'blackman'|'rect'} opts.windowType
 */
export function designFir({ mode = 'lowpass', order = 48, fs = 8000, fc1 = 1000, fc2 = 2200, windowType = 'hamming' }) {
  let M = Math.max(4, Math.min(256, Math.round(order)));
  if ((mode === 'highpass' || mode === 'bandstop') && M % 2 !== 0) M += 1;
  const N = M + 1;
  const mid = M / 2;
  const f1 = Math.max(0.002, Math.min(0.495, Math.min(fc1, fc2 || fc1) / fs));
  const f2 = Math.max(f1 + 0.005, Math.min(0.498, Math.max(fc1, fc2 || fc1) / fs));
  const h = new Float64Array(N);

  for (let n = 0; n < N; n++) {
    const m = n - mid;
    let ideal = 0;
    if (mode === 'lowpass') {
      ideal = lowpassSinc(Math.max(0.002, Math.min(0.495, fc1 / fs)), m);
    } else if (mode === 'highpass') {
      const fn = Math.max(0.002, Math.min(0.495, fc1 / fs));
      ideal = (Math.abs(m) < 1e-12 ? 1 : 0) - lowpassSinc(fn, m);
    } else if (mode === 'bandpass') {
      ideal = lowpassSinc(f2, m) - lowpassSinc(f1, m);
    } else if (mode === 'bandstop') {
      ideal = (Math.abs(m) < 1e-12 ? 1 : 0) - (lowpassSinc(f2, m) - lowpassSinc(f1, m));
    }
    h[n] = ideal * windowValue(windowType, n, N);
  }

  // 通带中心单位增益校准
  let refFreq = 0;
  if (mode === 'highpass') refFreq = 0.48;
  else if (mode === 'bandpass') refFreq = 0.5 * (f1 + f2);
  else if (mode === 'bandstop') refFreq = f1 > 0.5 - f2 ? 0 : 0.48;

  let re = 0;
  let im = 0;
  for (let n = 0; n < N; n++) {
    const ang = -TWO_PI * refFreq * n;
    re += h[n] * Math.cos(ang);
    im += h[n] * Math.sin(ang);
  }
  const gain = Math.hypot(re, im);
  if (gain > 1e-6) {
    for (let n = 0; n < N; n++) h[n] /= gain;
  }
  return h;
}

/**
 * 双线性变换设计巴特沃斯 IIR 级联双二阶节（Biquad Sections）
 * 每节形式：H(z) = (b0 + b1 z^-1 + b2 z^-2) / (1 + a1 z^-1 + a2 z^-2)
 */
export function designButterworthBiquads({ mode = 'lowpass', stages = 2, fs = 8000, fc1 = 1000, fc2 = 2200 }) {
  const numStages = Math.max(1, Math.min(6, Math.round(stages))); // 每节二阶（带通/带阻每对共轭极点拆两节二阶）
  const sections = [];

  if (mode === 'lowpass' || mode === 'highpass') {
    const order = numStages * 2;
    const fc = Math.max(20, Math.min(fs * 0.48, fc1));
    const K = Math.tan((Math.PI * fc) / fs);
    const K2 = K * K;

    for (let k = 0; k < numStages; k++) {
      const theta = ((2 * k + 1) * Math.PI) / (2 * order);
      const twoSin = 2 * Math.sin(theta); // 阻尼因子 2*cos(phi) = 2*sin((2k+1)pi/(2N))
      const norm = 1 / (1 + twoSin * K + K2);
      if (mode === 'lowpass') {
        sections.push({
          b0: K2 * norm,
          b1: 2 * K2 * norm,
          b2: K2 * norm,
          a1: 2 * (K2 - 1) * norm,
          a2: (1 - twoSin * K + K2) * norm,
        });
      } else {
        sections.push({
          b0: norm,
          b1: -2 * norm,
          b2: norm,
          a1: 2 * (K2 - 1) * norm,
          a2: (1 - twoSin * K + K2) * norm,
        });
      }
    }
  } else {
    // 级联标准谐振二阶带通 / 带阻陷波节，Q 值按巴特沃斯分布展开
    const fLow = Math.max(20, Math.min(fs * 0.46, Math.min(fc1, fc2)));
    const fHigh = Math.max(fLow + 40, Math.min(fs * 0.485, Math.max(fc1, fc2)));
    const f0 = Math.sqrt(fLow * fHigh);
    const bw = fHigh - fLow;
    const w0 = (TWO_PI * f0) / fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const baseQ = Math.max(0.35, f0 / bw);

    for (let k = 0; k < numStages; k++) {
      const angle = ((2 * k + 1) * Math.PI) / (4 * numStages);
      const Q = Math.max(0.25, baseQ / (2 * Math.sin(angle)));
      const alpha = sinW0 / (2 * Q);
      const a0 = 1 + alpha;
      if (mode === 'bandpass') {
        sections.push({
          b0: alpha / a0,
          b1: 0,
          b2: -alpha / a0,
          a1: (-2 * cosW0) / a0,
          a2: (1 - alpha) / a0,
        });
      } else {
        sections.push({
          b0: 1 / a0,
          b1: (-2 * cosW0) / a0,
          b2: 1 / a0,
          a1: (-2 * cosW0) / a0,
          a2: (1 - alpha) / a0,
        });
      }
    }
  }

  return sections;
}

/**
 * 模拟 FPGA 有符号定点量化（bits = 0 表示 64 位浮点不量化；否则如 16 / 12 / 8 位有符号定点）
 */
export function quantizeFirTaps(taps, bits = 0) {
  if (!bits || bits >= 32) {
    return { quantized: Float64Array.from(taps), intTaps: null, fracBits: 0 };
  }
  // 留 1 位符号位 + 1 位整数保护位，小数位 = bits - 2（Q2.(bits-2) 或自适应满量程缩放）
  let maxAbs = 0;
  for (let i = 0; i < taps.length; i++) maxAbs = Math.max(maxAbs, Math.abs(taps[i]));
  const intBitsNeeded = maxAbs >= 1 ? Math.ceil(Math.log2(maxAbs + 1e-9)) + 1 : 0;
  const fracBits = Math.max(2, bits - 1 - intBitsNeeded);
  const scale = Math.pow(2, fracBits);
  const maxInt = Math.pow(2, bits - 1) - 1;
  const minInt = -Math.pow(2, bits - 1);

  const quantized = new Float64Array(taps.length);
  const intTaps = new Int32Array(taps.length);
  for (let i = 0; i < taps.length; i++) {
    const q = Math.max(minInt, Math.min(maxInt, Math.round(taps[i] * scale)));
    intTaps[i] = q;
    quantized[i] = q / scale;
  }
  return { quantized, intTaps, fracBits };
}

export function quantizeBiquads(sections, bits = 0) {
  if (!bits || bits >= 32) return sections.map((s) => ({ ...s }));
  // 双二阶系数范围在 [-2, 2)，用 Q2.(bits-2) 有符号定点格式
  const fracBits = Math.max(3, bits - 2);
  const scale = Math.pow(2, fracBits);
  const maxInt = Math.pow(2, bits - 1) - 1;
  const minInt = -Math.pow(2, bits - 1);
  const qVal = (v) => Math.max(minInt, Math.min(maxInt, Math.round(v * scale))) / scale;
  return sections.map((s) => ({
    b0: qVal(s.b0),
    b1: qVal(s.b1),
    b2: qVal(s.b2),
    a1: qVal(s.a1),
    a2: qVal(s.a2),
  }));
}

/** 计算 FIR 或 IIR 级联在 [0, fs/2] 上的幅频响应(dB)与相频响应(弧度) */
export function evaluateFilterResponse({ firTaps = null, biquads = null, numPoints = 512 }) {
  const magDb = new Float64Array(numPoints);
  const phaseRad = new Float64Array(numPoints);

  for (let k = 0; k < numPoints; k++) {
    const w = (Math.PI * k) / (numPoints - 1);
    let hRe = 1;
    let hIm = 0;

    if (firTaps) {
      hRe = 0;
      hIm = 0;
      for (let n = 0; n < firTaps.length; n++) {
        const ang = -w * n;
        hRe += firTaps[n] * Math.cos(ang);
        hIm += firTaps[n] * Math.sin(ang);
      }
    } else if (biquads) {
      const z1Re = Math.cos(-w);
      const z1Im = Math.sin(-w);
      const z2Re = Math.cos(-2 * w);
      const z2Im = Math.sin(-2 * w);
      for (const s of biquads) {
        const numRe = s.b0 + s.b1 * z1Re + s.b2 * z2Re;
        const numIm = s.b1 * z1Im + s.b2 * z2Im;
        const denRe = 1 + s.a1 * z1Re + s.a2 * z2Re;
        const denIm = s.a1 * z1Im + s.a2 * z2Im;
        const den2 = Math.max(1e-18, denRe * denRe + denIm * denIm);
        const secRe = (numRe * denRe + numIm * denIm) / den2;
        const secIm = (numIm * denRe - numRe * denIm) / den2;
        const nextRe = hRe * secRe - hIm * secIm;
        hIm = hRe * secIm + hIm * secRe;
        hRe = nextRe;
      }
    }

    const mag = Math.max(1e-6, Math.hypot(hRe, hIm));
    magDb[k] = 20 * Math.log10(mag);
    phaseRad[k] = Math.atan2(hIm, hRe);
  }
  return { magDb, phaseRad };
}

/** 求解双二阶级联在 Z 平面的零点与极点，用于绘制零极点图并判断定点量化稳定性 */
export function computeBiquadPolesZeros(sections) {
  const zeros = [];
  const poles = [];
  let maxPoleRadius = 0;

  function solveQuad(c0, c1, c2) {
    if (Math.abs(c0) < 1e-12) return [];
    const b = c1 / c0;
    const c = c2 / c0;
    const disc = b * b - 4 * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      return [
        { re: (-b + sq) / 2, im: 0 },
        { re: (-b - sq) / 2, im: 0 },
      ];
    }
    const sq = Math.sqrt(-disc);
    return [
      { re: -b / 2, im: sq / 2 },
      { re: -b / 2, im: -sq / 2 },
    ];
  }

  for (const s of sections) {
    for (const z of solveQuad(s.b0, s.b1, s.b2)) zeros.push(z);
    for (const p of solveQuad(1, s.a1, s.a2)) {
      const r = Math.hypot(p.re, p.im);
      if (r > maxPoleRadius) maxPoleRadius = r;
      poles.push(p);
    }
  }
  return { zeros, poles, maxPoleRadius, stable: maxPoleRadius < 0.99999 };
}

/** 对输入信号执行实时时域滤波 */
export function applyFilterToSignal(input, { firTaps = null, biquads = null }) {
  const n = input.length;
  const out = new Float64Array(n);

  if (firTaps) {
    const M = firTaps.length;
    for (let i = 0; i < n; i++) {
      let acc = 0;
      const maxK = Math.min(i, M - 1);
      for (let k = 0; k <= maxK; k++) acc += firTaps[k] * input[i - k];
      out[i] = acc;
    }
    return out;
  }

  if (biquads) {
    let cur = Float64Array.from(input);
    for (const s of biquads) {
      const next = new Float64Array(n);
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < n; i++) {
        const x0 = cur[i];
        let y0 = s.b0 * x0 + s.b1 * x1 + s.b2 * x2 - s.a1 * y1 - s.a2 * y2;
        if (!Number.isFinite(y0) || Math.abs(y0) > 100) y0 = Math.sign(y0 || 1) * 100;
        next[i] = y0;
        x2 = x1; x1 = x0;
        y2 = y1; y1 = y0;
      }
      cur = next;
    }
    return cur;
  }

  return Float64Array.from(input);
}

/** 导出 FPGA Verilog 有符号定点 FIR 抽头系数声明 */
export function formatVerilogFirCoeffs(taps, bits = 16) {
  const qBits = bits && bits >= 4 && bits <= 24 ? bits : 16;
  const { intTaps, fracBits } = quantizeFirTaps(taps, qBits);
  const lines = [
    `// 由 Ruochu Lab 生成：${taps.length} 抽头 FIR 滤波器有符号定点系数`,
    `// 定点位宽：${qBits} 位（小数位 ${fracBits} 位，缩放因子 2^${fracBits} = ${1 << fracBits}）`,
    `localparam integer TAP_NUM = ${taps.length};`,
    `localparam integer COEFF_W = ${qBits};`,
    `localparam integer FRAC_BITS = ${fracBits};`,
  ];
  for (let i = 0; i < intTaps.length; i++) {
    const v = intTaps[i];
    const literal = v < 0 ? `-${qBits}'sd${Math.abs(v)}` : `${qBits}'sd${v}`;
    lines.push(`localparam signed [COEFF_W-1:0] COEFF_${String(i).padStart(3, '0')} = ${literal}; // 浮点 ${taps[i].toFixed(6)}`);
  }
  return lines.join('\n');
}

/** UTF-8 文本与比特流互转，用于“把一段话送进带噪信道”直观实验 */
export function textToBits(text) {
  const bytes = new TextEncoder().encode(text);
  const bits = new Uint8Array(bytes.length * 8);
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    for (let k = 0; k < 8; k++) bits[i * 8 + k] = (b >> (7 - k)) & 1;
  }
  return bits;
}

export function bitsToText(bits, byteCount) {
  const nBytes = Math.min(byteCount, Math.floor(bits.length / 8));
  const bytes = new Uint8Array(nBytes);
  for (let i = 0; i < nBytes; i++) {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | (bits[i * 8 + k] & 1);
    bytes[i] = v;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}
