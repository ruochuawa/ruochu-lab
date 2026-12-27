// 信道前向纠错编码引擎（纯原生 ES Module，浏览器与 Node 均可直接运行）

export const FEC_MODES = {
  none: { label: '无纠错（直通）', rate: 1 },
  hamming74: { label: '(7,4) 系统汉明码', rate: 4 / 7 },
  conv_viterbi: { label: '卷积码 + 维特比译码 (R=1/2, K=3)', rate: 0.5 },
};

const CONV_TAIL_BITS = 2;
const CONV_STATES = 4;

function asBit(v) {
  return v ? 1 : 0;
}

function copyBits(src) {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = asBit(src[i]);
  return out;
}

function normalizeMode(mode) {
  if (mode === 'hamming74' || mode === 'conv_viterbi' || mode === 'none') return mode;
  return 'none';
}

function normalizeOrigLength(origLength, fallback) {
  const n = Number(origLength);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

/** 系统 (7,4) 汉明码：信息位 d0 d1 d2 d3，校验位 p0 p1 p2 */
function hammingEncodeNibble(d0, d1, d2, d3) {
  const p0 = d0 ^ d1 ^ d3;
  const p1 = d0 ^ d2 ^ d3;
  const p2 = d1 ^ d2 ^ d3;
  return [d0, d1, d2, d3, p0, p1, p2];
}

/**
 * 伴随式 -> 出错比特下标（0..6）；0 表示无错。
 * 校验方程：
 *   s0 = r0 ⊕ r1 ⊕ r3 ⊕ r4
 *   s1 = r0 ⊕ r2 ⊕ r3 ⊕ r5
 *   s2 = r1 ⊕ r2 ⊕ r3 ⊕ r6
 */
const HAMMING_SYNDROME_TO_POS = [
  -1, // 000
  6,  // 001 -> r6
  5,  // 010 -> r5
  2,  // 011 -> r2
  4,  // 100 -> r4
  1,  // 101 -> r1
  0,  // 110 -> r0
  3,  // 111 -> r3
];

function hammingDecodeBlock(block) {
  const r = [
    asBit(block[0]), asBit(block[1]), asBit(block[2]), asBit(block[3]),
    asBit(block[4]), asBit(block[5]), asBit(block[6]),
  ];
  const s0 = r[0] ^ r[1] ^ r[3] ^ r[4];
  const s1 = r[0] ^ r[2] ^ r[3] ^ r[5];
  const s2 = r[1] ^ r[2] ^ r[3] ^ r[6];
  const syndrome = (s0 << 2) | (s1 << 1) | s2;
  const pos = HAMMING_SYNDROME_TO_POS[syndrome];
  if (pos >= 0) r[pos] ^= 1;
  return [r[0], r[1], r[2], r[3]];
}

function encodeHamming74(dataBits) {
  const origLength = dataBits.length;
  const paddedLen = Math.ceil(origLength / 4) * 4;
  const encoded = new Uint8Array((paddedLen / 4) * 7);
  let o = 0;
  for (let i = 0; i < paddedLen; i += 4) {
    const d0 = i < origLength ? asBit(dataBits[i]) : 0;
    const d1 = i + 1 < origLength ? asBit(dataBits[i + 1]) : 0;
    const d2 = i + 2 < origLength ? asBit(dataBits[i + 2]) : 0;
    const d3 = i + 3 < origLength ? asBit(dataBits[i + 3]) : 0;
    const cw = hammingEncodeNibble(d0, d1, d2, d3);
    for (let k = 0; k < 7; k++) encoded[o++] = cw[k];
  }
  return { encoded, origLength, rate: FEC_MODES.hamming74.rate };
}

function decodeHamming74(rxBits, origLength) {
  const nBlocks = Math.ceil(origLength / 4);
  const decoded = new Uint8Array(nBlocks * 4);
  for (let b = 0; b < nBlocks; b++) {
    const block = [0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < 7; k++) {
      const idx = b * 7 + k;
      block[k] = idx < rxBits.length ? asBit(rxBits[idx]) : 0;
    }
    const nibble = hammingDecodeBlock(block);
    decoded[b * 4] = nibble[0];
    decoded[b * 4 + 1] = nibble[1];
    decoded[b * 4 + 2] = nibble[2];
    decoded[b * 4 + 3] = nibble[3];
  }
  return decoded.subarray(0, origLength);
}

/**
 * 卷积码 R=1/2, K=3, 生成多项式八进制 (7, 5)
 * G1 = 0b111, G2 = 0b101
 * 状态寄存器：s0 为最近记忆，s1 为更早记忆
 */
function convEncodeBit(u, s0, s1) {
  const o1 = u ^ s0 ^ s1;
  const o2 = u ^ s1;
  return [o1, o2];
}

function encodeConv(dataBits) {
  const origLength = dataBits.length;
  const totalIn = origLength + CONV_TAIL_BITS;
  const encoded = new Uint8Array(totalIn * 2);
  let s0 = 0;
  let s1 = 0;
  let o = 0;
  for (let i = 0; i < totalIn; i++) {
    const u = i < origLength ? asBit(dataBits[i]) : 0;
    const pair = convEncodeBit(u, s0, s1);
    encoded[o++] = pair[0];
    encoded[o++] = pair[1];
    s1 = s0;
    s0 = u;
  }
  return { encoded, origLength, rate: FEC_MODES.conv_viterbi.rate };
}

function hammingDistance2(a0, a1, b0, b1) {
  return (a0 ^ b0) + (a1 ^ b1);
}

/**
 * 硬判决维特比译码。rxBits 不足时按 0 填充，绝不抛未捕获异常。
 */
function decodeConv(rxBits, origLength) {
  if (origLength <= 0) return new Uint8Array(0);
  const stepsNeeded = origLength + CONV_TAIL_BITS;
  const availableSteps = Math.floor((rxBits && rxBits.length ? rxBits.length : 0) / 2);
  const steps = stepsNeeded;

  const INF = 1e9;
  let metrics = new Float64Array(CONV_STATES);
  metrics[0] = 0;
  metrics[1] = INF;
  metrics[2] = INF;
  metrics[3] = INF;

  // 回溯表：prevState[t][state]，以及到达该状态时的输入比特
  const prevState = new Array(steps);
  const decidedBit = new Array(steps);

  for (let t = 0; t < steps; t++) {
    const r0 = t * 2 < rxBits.length ? asBit(rxBits[t * 2]) : 0;
    const r1 = t * 2 + 1 < rxBits.length ? asBit(rxBits[t * 2 + 1]) : 0;
    const nextMetrics = new Float64Array(CONV_STATES);
    nextMetrics[0] = INF;
    nextMetrics[1] = INF;
    nextMetrics[2] = INF;
    nextMetrics[3] = INF;
    const prev = new Int8Array(CONV_STATES);
    const bit = new Uint8Array(CONV_STATES);
    prev[0] = -1;
    prev[1] = -1;
    prev[2] = -1;
    prev[3] = -1;

    for (let state = 0; state < CONV_STATES; state++) {
      if (metrics[state] >= INF) continue;
      const s0 = state & 1;
      const s1 = (state >> 1) & 1;
      for (let u = 0; u <= 1; u++) {
        const pair = convEncodeBit(u, s0, s1);
        const dist = hammingDistance2(pair[0], pair[1], r0, r1);
        const nextS0 = u;
        const nextS1 = s0;
        const next = (nextS1 << 1) | nextS0;
        const cand = metrics[state] + dist;
        if (cand < nextMetrics[next]) {
          nextMetrics[next] = cand;
          prev[next] = state;
          bit[next] = u;
        }
      }
    }

    metrics = nextMetrics;
    prevState[t] = prev;
    decidedBit[t] = bit;
  }

  // 优先从归零态回溯；若帧被截断则选度量最小的状态
  let state = 0;
  if (metrics[0] >= INF) {
    let best = INF;
    for (let s = 0; s < CONV_STATES; s++) {
      if (metrics[s] < best) {
        best = metrics[s];
        state = s;
      }
    }
  } else {
    let best = metrics[0];
    for (let s = 1; s < CONV_STATES; s++) {
      if (metrics[s] < best) {
        best = metrics[s];
        state = s;
      }
    }
    // 完整帧且尾比特归零时，状态 0 通常最优；若其他状态明显更好则跟随最优
    if (availableSteps >= stepsNeeded && metrics[0] <= best + 0.5) state = 0;
  }

  const decodedAll = new Uint8Array(steps);
  for (let t = steps - 1; t >= 0; t--) {
    decodedAll[t] = decidedBit[t][state] || 0;
    const p = prevState[t][state];
    state = p >= 0 ? p : 0;
  }

  const out = new Uint8Array(origLength);
  const copyLen = Math.min(origLength, decodedAll.length);
  for (let i = 0; i < copyLen; i++) out[i] = decodedAll[i];
  return out;
}

/**
 * @param {Uint8Array} dataBits 元素为 0 或 1 的原始信息比特流
 * @param {'none'|'hamming74'|'conv_viterbi'} mode
 * @returns {{ encoded: Uint8Array, origLength: number, rate: number }}
 */
export function encodeFec(dataBits, mode = 'none') {
  const bits = dataBits instanceof Uint8Array ? dataBits : Uint8Array.from(dataBits || []);
  const m = normalizeMode(mode);
  if (m === 'hamming74') return encodeHamming74(bits);
  if (m === 'conv_viterbi') return encodeConv(bits);
  return { encoded: copyBits(bits), origLength: bits.length, rate: FEC_MODES.none.rate };
}

/**
 * @param {Uint8Array} rxBits 接收端硬判决后的 0/1 比特流
 * @param {'none'|'hamming74'|'conv_viterbi'} mode
 * @param {number} [origLength]
 * @returns {Uint8Array}
 */
export function decodeFec(rxBits, mode = 'none', origLength) {
  const bits = rxBits instanceof Uint8Array ? rxBits : Uint8Array.from(rxBits || []);
  const m = normalizeMode(mode);
  const defaultLen = m === 'hamming74'
    ? Math.floor(bits.length / 7) * 4
    : (m === 'conv_viterbi' ? Math.max(0, Math.floor(bits.length / 2) - CONV_TAIL_BITS) : bits.length);
  const n = origLength === undefined ? defaultLen : normalizeOrigLength(origLength, defaultLen);
  try {
    if (m === 'hamming74') return decodeHamming74(bits, n);
    if (m === 'conv_viterbi') return decodeConv(bits, n);
    const out = new Uint8Array(n);
    const copyLen = Math.min(n, bits.length);
    for (let i = 0; i < copyLen; i++) out[i] = asBit(bits[i]);
    return out;
  } catch {
    return new Uint8Array(n);
  }
}
