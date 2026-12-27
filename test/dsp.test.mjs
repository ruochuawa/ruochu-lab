import test from 'node:test';
import assert from 'node:assert/strict';
import {
  erfc,
  fftInPlace,
  createRng,
  MOD_SCHEMES,
  getConstellation,
  modulateBits,
  demodulateSymbols,
  theoreticalBer,
  designSrrc,
  convolveReal,
  simulateModemFrame,
  designFir,
  designButterworthBiquads,
  quantizeFirTaps,
  quantizeBiquads,
  evaluateFilterResponse,
  computeBiquadPolesZeros,
  applyFilterToSignal,
  formatVerilogFirCoeffs,
  textToBits,
  bitsToText,
} from '../src/dsp.js';

test('互补误差函数 erfc 精度核对', () => {
  assert.ok(Math.abs(erfc(0) - 1) < 1e-6);
  assert.ok(Math.abs(erfc(1) - 0.1572992) < 1e-6);
  assert.ok(Math.abs(erfc(-1) - (2 - 0.1572992)) < 1e-6);
});

test('基 2 FFT 正逆变换还原与帕塞瓦尔能量守恒', () => {
  const N = 256;
  const orig = new Float64Array(N);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  let timeEnergy = 0;
  for (let n = 0; n < N; n++) {
    orig[n] = Math.cos((2 * Math.PI * 16 * n) / N) + 0.5 * Math.sin((2 * Math.PI * 47 * n) / N);
    re[n] = orig[n];
    timeEnergy += orig[n] * orig[n];
  }
  fftInPlace(re, im, false);
  let freqEnergy = 0;
  for (let k = 0; k < N; k++) freqEnergy += (re[k] * re[k] + im[k] * im[k]) / N;
  assert.ok(Math.abs(timeEnergy - freqEnergy) < 1e-9);
  assert.ok(Math.hypot(re[16], im[16]) > N * 0.49);

  fftInPlace(re, im, true);
  for (let n = 0; n < N; n++) {
    assert.ok(Math.abs(re[n] - orig[n]) < 1e-10);
    assert.ok(Math.abs(im[n]) < 1e-10);
  }
});

test('所有五种调制星座图平均功率严格为 1 且相邻最近点满足格雷码只差 1 比特', () => {
  for (const scheme of Object.keys(MOD_SCHEMES)) {
    const pts = getConstellation(scheme);
    let avgPow = 0;
    for (const p of pts) avgPow += p.i * p.i + p.q * p.q;
    avgPow /= pts.length;
    assert.ok(Math.abs(avgPow - 1) < 1e-12, `${scheme} 平均功率偏离 1: ${avgPow}`);

    // 校验最近邻点汉明距离 = 1
    let minD = Infinity;
    for (let a = 0; a < pts.length; a++) {
      for (let b = a + 1; b < pts.length; b++) {
        const d = Math.hypot(pts[a].i - pts[b].i, pts[a].q - pts[b].q);
        if (d < minD) minD = d;
      }
    }
    for (let a = 0; a < pts.length; a++) {
      for (let b = a + 1; b < pts.length; b++) {
        const d = Math.hypot(pts[a].i - pts[b].i, pts[a].q - pts[b].q);
        if (Math.abs(d - minD) < 1e-6) {
          let diffBits = 0;
          for (let k = 0; k < pts[a].bits.length; k++) {
            if (pts[a].bits[k] !== pts[b].bits[k]) diffBits++;
          }
          assert.equal(diffBits, 1, `${scheme} 最近邻星座点不是 1 比特格雷码间距`);
        }
      }
    }
  }
});

test('根升余弦发射+接收匹配滤波合成满足奈奎斯特零码间串扰条件', () => {
  const sps = 8;
  const srrc = designSrrc(sps, 10, 0.35);
  const rc = convolveReal(srrc, srrc);
  const peakIdx = srrc.length - 1;
  assert.ok(Math.abs(rc[peakIdx] - 1) < 1e-9);
  for (let sym = -4; sym <= 4; sym++) {
    if (sym === 0) continue;
    assert.ok(Math.abs(rc[peakIdx + sym * sps]) < 2.5e-3, `符号抽样点 ${sym} 码间串扰过大`);
  }
});

test('高信噪比下文字经完整调制-脉冲成形-匹配滤波-解调后一字不差，实测误码率贴合理论值', () => {
  const msg = '若初通信实验室 16-QAM 信道测试 2026!';
  const rawBits = textToBits(msg);
  // 补足首尾保护符号位
  const pad = new Uint8Array(64);
  const fullBits = new Uint8Array(pad.length + rawBits.length + pad.length);
  fullBits.set(rawBits, pad.length);

  const highSnr = simulateModemFrame({
    bits: fullBits,
    scheme: '16QAM',
    ebN0Db: 26,
    alpha: 0.35,
    rng: createRng(42),
  });
  assert.equal(highSnr.bitErrors, 0);
  const recovered = bitsToText(highSnr.rxBits.subarray(pad.length, pad.length + rawBits.length), rawBits.length / 8);
  assert.equal(recovered, msg);

  // 中等信噪比 QPSK (Eb/N0 = 4 dB) 蒙特卡洛误码率与理论 0.5*erfc(sqrt(Eb/N0)) 对比
  const rng = createRng(10086);
  const testBits = new Uint8Array(8000);
  for (let i = 0; i < testBits.length; i++) testBits[i] = rng.uniform() < 0.5 ? 1 : 0;
  const qpskSim = simulateModemFrame({ bits: testBits, scheme: 'QPSK', ebN0Db: 4, rng });
  const qpskTheory = theoreticalBer('QPSK', 4);
  assert.ok(Math.abs(qpskSim.ber - qpskTheory) < 0.006, `实测 BER=${qpskSim.ber} 与理论 ${qpskTheory} 偏差过大`);
});

test('FIR 与巴特沃斯 IIR 滤波器通带平坦、阻带衰减达标，且支持导出 Verilog 定点系数', () => {
  const fs = 8000;
  const fir = designFir({ mode: 'lowpass', order: 64, fs, fc1: 1200, windowType: 'hamming' });
  const firResp = evaluateFilterResponse({ firTaps: fir, numPoints: 512 });
  assert.ok(Math.abs(firResp.magDb[0]) < 0.05, 'FIR 直流增益应接近 0 dB');
  assert.ok(firResp.magDb[300] < -45, `FIR 海明窗阻带衰减不足: ${firResp.magDb[300]} dB`);

  // 验证时域正弦波滤波：300 Hz 保留，2800 Hz 滤除
  const N = 1024;
  const lowSig = new Float64Array(N);
  const highSig = new Float64Array(N);
  for (let n = 0; n < N; n++) {
    lowSig[n] = Math.sin((2 * Math.PI * 300 * n) / fs);
    highSig[n] = Math.sin((2 * Math.PI * 2800 * n) / fs);
  }
  const outLow = applyFilterToSignal(lowSig, { firTaps: fir });
  const outHigh = applyFilterToSignal(highSig, { firTaps: fir });
  let peakLow = 0, peakHigh = 0;
  for (let n = 200; n < N; n++) {
    peakLow = Math.max(peakLow, Math.abs(outLow[n]));
    peakHigh = Math.max(peakHigh, Math.abs(outHigh[n]));
  }
  assert.ok(peakLow > 0.96);
  assert.ok(peakHigh < 0.01);

  // IIR 巴特沃斯 4 阶低通稳定性与 -3 dB 截止频率
  const iir = designButterworthBiquads({ mode: 'lowpass', stages: 2, fs, fc1: 1000 });
  const pz = computeBiquadPolesZeros(iir);
  assert.equal(pz.stable, true);
  const iirResp = evaluateFilterResponse({ biquads: iir, numPoints: 401 });
  // 1000 Hz 对应下标 1000 / 4000 * 400 = 100
  assert.ok(Math.abs(iirResp.magDb[100] - (-3.01)) < 0.15, `巴特沃斯截止点非 -3 dB: ${iirResp.magDb[100]}`);

  // 定点量化与 Verilog 导出
  const verilog = formatVerilogFirCoeffs(fir, 12);
  assert.match(verilog, /localparam integer COEFF_W = 12;/);
  assert.match(verilog, /COEFF_032 = 12'sd/);
  const q8Iir = quantizeBiquads(iir, 8);
  assert.equal(q8Iir.length, 2);
});
