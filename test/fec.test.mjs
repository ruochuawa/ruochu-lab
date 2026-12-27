import test from 'node:test';
import assert from 'node:assert/strict';
import { FEC_MODES, encodeFec, decodeFec } from '../src/fec.js';

function makeBits(len, seed = 1) {
  const bits = new Uint8Array(len);
  let s = seed >>> 0;
  for (let i = 0; i < len; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    bits[i] = (s >>> 31) & 1;
  }
  return bits;
}

function bitsEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if ((a[i] ? 1 : 0) !== (b[i] ? 1 : 0)) return false;
  }
  return true;
}

function ber(orig, recovered) {
  const n = Math.min(orig.length, recovered.length);
  if (n === 0) return orig.length === recovered.length ? 0 : 1;
  let err = Math.abs(orig.length - recovered.length);
  for (let i = 0; i < n; i++) {
    if ((orig[i] ? 1 : 0) !== (recovered[i] ? 1 : 0)) err++;
  }
  return err / orig.length;
}

function flipSparse(encoded, positions) {
  const out = encoded.slice();
  for (const p of positions) {
    if (p >= 0 && p < out.length) out[p] ^= 1;
  }
  return out;
}

test('FEC_MODES 常量包含三种模式与正确码率', () => {
  assert.equal(FEC_MODES.none.rate, 1);
  assert.equal(FEC_MODES.hamming74.rate, 4 / 7);
  assert.equal(FEC_MODES.conv_viterbi.rate, 0.5);
  assert.ok(FEC_MODES.none.label);
  assert.ok(FEC_MODES.hamming74.label);
  assert.ok(FEC_MODES.conv_viterbi.label);
});

test('任意非对齐长度在三种模式下无噪往返 100% 精确还原', () => {
  const lengths = [0, 1, 3, 7, 168, 576];
  const modes = ['none', 'hamming74', 'conv_viterbi'];
  for (const len of lengths) {
    const data = makeBits(len, 20261226 + len);
    for (const mode of modes) {
      const { encoded, origLength, rate } = encodeFec(data, mode);
      assert.equal(origLength, len);
      assert.equal(rate, FEC_MODES[mode].rate);
      const recovered = decodeFec(encoded, mode, origLength);
      assert.equal(recovered.length, len, `${mode} 长度 ${len} 译码长度不符`);
      assert.ok(bitsEqual(data, recovered), `${mode} 长度 ${len} 无噪往返失败`);
    }
  }
});

test('hamming74：单个 7 比特码字全部 7 个位置的单比特翻转均可纠正', () => {
  const data = Uint8Array.from([1, 0, 1, 1]);
  const { encoded, origLength } = encodeFec(data, 'hamming74');
  assert.equal(encoded.length, 7);
  for (let pos = 0; pos < 7; pos++) {
    const rx = encoded.slice();
    rx[pos] ^= 1;
    const recovered = decodeFec(rx, 'hamming74', origLength);
    assert.ok(bitsEqual(data, recovered), `汉明码位置 ${pos} 单比特纠错失败`);
  }
});

test('conv_viterbi：间隔分布的单比特与双比特稀疏错误可被网格纠正', () => {
  const data = makeBits(168, 42);
  const { encoded, origLength } = encodeFec(data, 'conv_viterbi');

  const single = flipSparse(encoded, [3, 19, 41, 77, 110, 155, 201, 250]);
  const rec1 = decodeFec(single, 'conv_viterbi', origLength);
  assert.ok(bitsEqual(data, rec1), '卷积码稀疏单比特错误纠正失败');

  // 双比特错误彼此远离，避免超出 K=3 短约束码的纠错半径
  const dual = flipSparse(encoded, [8, 9, 60, 61, 140, 141, 220, 221]);
  const rec2 = decodeFec(dual, 'conv_viterbi', origLength);
  assert.ok(bitsEqual(data, rec2), '卷积码稀疏双比特突发错误纠正失败');
});

test('固定种子 3% 随机误码下，汉明码与维特比译码后误码率显著低于直通', () => {
  const data = makeBits(2400, 2026);
  assert.ok(data.length >= 2000);

  const modes = ['none', 'hamming74', 'conv_viterbi'];
  const bers = {};
  for (const mode of modes) {
    const { encoded, origLength } = encodeFec(data, mode);
    const rx = encoded.slice();
    let s = 0xC0FFEE;
    for (let i = 0; i < rx.length; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      if ((s >>> 8) / 0x1000000 < 0.03) rx[i] ^= 1;
    }
    const recovered = decodeFec(rx, mode, origLength);
    bers[mode] = ber(data, recovered);
  }

  assert.ok(bers.none > 0.015, `直通误码率过低，信道模拟可能失效: ${bers.none}`);
  assert.ok(
    bers.hamming74 < bers.none * 0.75,
    `汉明码未显著优于直通: hamming=${bers.hamming74}, none=${bers.none}`
  );
  assert.ok(
    bers.conv_viterbi < bers.none * 0.75,
    `维特比未显著优于直通: viterbi=${bers.conv_viterbi}, none=${bers.none}`
  );
});

test('卷积码译码对截断接收帧做边界防御，不抛未捕获异常', () => {
  const data = makeBits(32, 7);
  const { encoded, origLength } = encodeFec(data, 'conv_viterbi');
  const truncated = encoded.subarray(0, 11);
  let recovered;
  assert.doesNotThrow(() => {
    recovered = decodeFec(truncated, 'conv_viterbi', origLength);
  });
  assert.equal(recovered.length, origLength);

  assert.doesNotThrow(() => decodeFec(new Uint8Array(0), 'conv_viterbi', 16));
  assert.doesNotThrow(() => decodeFec(Uint8Array.from([1]), 'hamming74', 4));
});
