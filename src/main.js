import {
  TWO_PI,
  MOD_SCHEMES,
  createRng,
  theoreticalBer,
  simulateModemFrame,
  computeWelchPsd,
  fftInPlace,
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
} from './dsp.js';

import {
  drawConstellation,
  drawEyeDiagram,
  drawPsdSpectrum,
  drawBerChart,
  drawFilterMagnitude,
  drawFilterStructure,
  drawDualOscilloscope,
  drawDualSpectrum,
} from './plots.js';

import {
  FEC_MODES,
  encodeFec,
  decodeFec,
} from './fec.js';

import {
  FROM_LABELS,
  buildLabUrl,
  mountSuiteSwitcher,
  parseLabHandoff,
  showHandoffBanner,
} from './suite.js';

// ==================== 全局实验状态 ====================
const state = {
  tab: 'modem', // 'modem' | 'filter'
  paused: false,
  seed: 20261226,

  modem: {
    scheme: '16QAM',
    fecMode: 'none',
    ebN0Db: 13.0,
    alpha: 0.35,
    phaseDeg: 0,
    freqDrift: 0,
    echoAmp: 0,
    timingOffset: 0,
    autoCarrierRecovery: false,
    textPayload: '若初通信实验室：把文字编成比特流送进带噪信道，拉低信噪比就能看到误码！',
  },

  filter: {
    arch: 'fir', // 'fir' | 'iir'
    mode: 'lowpass', // 'lowpass' | 'highpass' | 'bandpass' | 'bandstop'
    windowType: 'hamming',
    firOrder: 48,
    iirStages: 2,
    fs: 8000,
    fc1: 1100,
    fc2: 2400,
    quantBits: 0, // 0=64位浮点, 16, 12, 8
    sourceType: 'multi', // 'multi' | 'chirp' | 'square' | 'mic'
    interfereAmp: 0.65,
    interfereFreq: 2500,
    noiseAmp: 0.22,
  },
};

// 24x24 芯片像素徽标图案（用于直观看到图像过信道出现雪花点）
const ICON_SIZE = 24;
const ICON_BITS = (() => {
  const b = new Uint8Array(ICON_SIZE * ICON_SIZE);
  for (let y = 0; y < ICON_SIZE; y++) {
    for (let x = 0; x < ICON_SIZE; x++) {
      const border = (x >= 4 && x <= 19 && (y === 4 || y === 19)) || (y >= 4 && y <= 19 && (x === 4 || x === 19));
      const pins = ((x === 1 || x === 2 || x === 21 || x === 22) && (y % 4 === 2 && y >= 6 && y <= 18)) ||
                   ((y === 1 || y === 2 || y === 21 || y === 22) && (x % 4 === 2 && x >= 6 && x <= 18));
      // 芯片中间写一个极简 "R" 字像素
      const rStem = x >= 8 && x <= 9 && y >= 7 && y <= 16;
      const rTop = y >= 7 && y <= 8 && x >= 8 && x <= 14;
      const rMid = y >= 11 && y <= 12 && x >= 8 && x <= 14;
      const rRight = x >= 14 && x <= 15 && y >= 8 && y <= 11;
      const rLeg = (x - 11 === y - 12 || x - 12 === y - 12) && y >= 12 && y <= 16;
      b[y * ICON_SIZE + x] = (border || pins || rStem || rTop || rMid || rRight || rLeg) ? 1 : 0;
    }
  }
  return b;
})();

const $ = (id) => document.getElementById(id);

let lastModemResult = null;
let lastFilterDesign = null;
let micContext = null;
let micAnalyser = null;
let micStream = null;
let micFloatBuf = null;

// ==================== 调制与信道仿真一帧 ====================
function stepModemSimulation() {
  const m = state.modem;
  const k = MOD_SCHEMES[m.scheme].bitsPerSymbol;
  state.seed = (state.seed + 7919) >>> 0;
  const rng = createRng(state.seed);

  // 拼接：前导保护 + FEC 编码后的文本 UTF-8 比特 + FEC 编码后的 24x24 芯片图案比特 + 尾部保护与随机填充
  const textBits = textToBits(m.textPayload || 'Ruochu');
  const fecMode = FEC_MODES[m.fecMode] ? m.fecMode : 'none';
  const txTextEnc = encodeFec(textBits, fecMode);
  const txIconEnc = encodeFec(ICON_BITS, fecMode);

  const guardLen = Math.max(48, 8 * k);
  const encodedPayloadLen = txTextEnc.encoded.length + txIconEnc.encoded.length;
  const minTotalBits = Math.max(guardLen * 2 + encodedPayloadLen, 620 * k);
  const alignedBits = Math.ceil(minTotalBits / k) * k;
  const txBits = new Uint8Array(alignedBits);

  for (let i = 0; i < alignedBits; i++) txBits[i] = rng.uniform() < 0.5 ? 1 : 0;
  txBits.set(txTextEnc.encoded, guardLen);
  txBits.set(txIconEnc.encoded, guardLen + txTextEnc.encoded.length);

  const res = simulateModemFrame({
    bits: txBits,
    scheme: m.scheme,
    ebN0Db: m.ebN0Db,
    alpha: m.alpha,
    phaseDeg: m.phaseDeg,
    freqDriftDegPer100Sym: m.freqDrift,
    echoAmp: m.echoAmp,
    timingOffset: m.timingOffset,
    autoCarrierRecovery: m.autoCarrierRecovery,
    sps: 8,
    spanSymbols: 8,
    rng,
  });

  const psdDb = computeWelchPsd(res.chI, res.chQ, 256);
  lastModemResult = { ...res, psdDb };

  // 绘图
  drawConstellation($('cv-constellation'), { scheme: m.scheme, rxSymI: res.rxSymI, rxSymQ: res.rxSymQ });
  drawEyeDiagram($('cv-eye'), { mfI: res.mfI, totalDelay: res.totalDelay, sps: res.sps, timingOffset: m.timingOffset });
  drawPsdSpectrum($('cv-psd'), { psdDb, sps: res.sps, alpha: m.alpha });
  drawBerChart($('cv-ber'), { scheme: m.scheme, ebN0Db: m.ebN0Db, measuredBer: res.ber });

  // 更新仪表读数
  const thBer = theoreticalBer(m.scheme, m.ebN0Db);
  const fecRate = FEC_MODES[fecMode].rate;
  $('stat-ber-meas').textContent = res.ber === 0 ? `0 (< ${(1 / res.countedBits).toExponential(1)})` : res.ber.toExponential(2);
  $('stat-ber-theory').textContent = thBer < 1e-8 ? '< 1.0e-8' : thBer.toExponential(2);
  $('stat-evm').textContent = `${res.evmPercent.toFixed(1)}% (${res.evmDb.toFixed(1)} dB)`;
  $('stat-eff').textContent = `${((k * fecRate) / (1 + m.alpha)).toFixed(2)} bit/s/Hz`;

  // 统计译码前信道原始误码数，再经 FEC 译码还原文本与 24x24 像素芯片图案
  const rxTextEncSlice = res.rxBits.subarray(guardLen, guardLen + txTextEnc.encoded.length);
  const rxIconEncSlice = res.rxBits.subarray(
    guardLen + txTextEnc.encoded.length,
    guardLen + txTextEnc.encoded.length + txIconEnc.encoded.length
  );

  let rawChannelErrs = 0;
  for (let i = 0; i < txTextEnc.encoded.length; i++) {
    if (rxTextEncSlice[i] !== txTextEnc.encoded[i]) rawChannelErrs++;
  }
  for (let i = 0; i < txIconEnc.encoded.length; i++) {
    if (rxIconEncSlice[i] !== txIconEnc.encoded[i]) rawChannelErrs++;
  }

  const rxTextBits = decodeFec(rxTextEncSlice, fecMode, textBits.length);
  const rxIconBits = decodeFec(rxIconEncSlice, fecMode, ICON_BITS.length);
  const decodedText = bitsToText(rxTextBits, textBits.length / 8);
  $('rx-text-out').textContent = decodedText;

  let textErrBits = 0;
  for (let i = 0; i < textBits.length; i++) if (rxTextBits[i] !== textBits[i]) textErrBits++;
  let iconErrBits = 0;
  for (let i = 0; i < ICON_BITS.length; i++) if (rxIconBits[i] !== ICON_BITS[i]) iconErrBits++;
  const postFecErrs = textErrBits + iconErrBits;

  const rateText = fecMode === 'hamming74' ? '4/7' : (fecMode === 'conv_viterbi' ? '1/2' : '1');
  const modeShortName = fecMode === 'hamming74'
    ? '汉明码纠错后残余'
    : (fecMode === 'conv_viterbi' ? '维特比纠错后残余' : '直通未编码残余');
  $('rx-fec-compare').textContent =
    `编码前信道误码 ${rawChannelErrs} 处 → ${modeShortName} ${postFecErrs} 处（码率 ${rateText}）`;
  const compareBar = $('fec-compare-bar');
  compareBar.classList.toggle('has-healed', rawChannelErrs > 0 && postFecErrs === 0);
  compareBar.classList.toggle('has-residual', postFecErrs > 0);

  $('rx-text-meta').textContent = textErrBits === 0
    ? (rawChannelErrs > 0 && fecMode !== 'none' ? `纠错零残余（共 ${textBits.length} 比特）` : `接收无误码（共 ${textBits.length} 比特）`)
    : `残余错 ${textErrBits} / ${textBits.length} 比特`;
  $('rx-text-meta').className = textErrBits === 0 ? 'tag-ok' : 'tag-warn';
  $('rx-bitmap-caption').textContent = iconErrBits === 0 ? '解调图（0 错位）' : `解调图（红=${iconErrBits} 处错）`;

  drawIconComparison($('cv-bitmap-tx'), ICON_BITS, null);
  drawIconComparison($('cv-bitmap-rx'), rxIconBits, ICON_BITS);
}

function drawIconComparison(canvas, bits, refBits) {
  const ctx = canvas.getContext('2d');
  const cell = 3;
  canvas.width = ICON_SIZE * cell;
  canvas.height = ICON_SIZE * cell;
  for (let y = 0; y < ICON_SIZE; y++) {
    for (let x = 0; x < ICON_SIZE; x++) {
      const idx = y * ICON_SIZE + x;
      const bit = bits[idx];
      const err = refBits && refBits[idx] !== bit;
      if (err) ctx.fillStyle = '#fb7185';
      else ctx.fillStyle = bit ? '#38bdf8' : '#0b1728';
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
}

// ==================== 数字滤波器与频谱工作台一帧 ====================
function computeRealSpectrumDb(sig) {
  const N = 512;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  let winSum = 0;
  for (let i = 0; i < N; i++) {
    const w = 0.5 * (1 - Math.cos((TWO_PI * i) / (N - 1)));
    winSum += w;
    re[i] = (sig[i] || 0) * w;
  }
  fftInPlace(re, im, false);
  const half = N >> 1;
  const db = new Float64Array(half);
  for (let k = 0; k < half; k++) {
    const mag = (2 * Math.hypot(re[k], im[k])) / Math.max(1, winSum);
    db[k] = 20 * Math.log10(Math.max(1e-5, mag));
  }
  return db;
}

let filterTimePhase = 0;

function stepFilterSimulation() {
  const f = state.filter;
  let floatFir = null;
  let activeFir = null;
  let floatIir = null;
  let activeIir = null;
  let poleZero = null;

  if (f.arch === 'fir') {
    floatFir = designFir({
      mode: f.mode,
      order: f.firOrder,
      fs: f.fs,
      fc1: f.fc1,
      fc2: f.fc2,
      windowType: f.windowType,
    });
    activeFir = f.quantBits > 0 ? quantizeFirTaps(floatFir, f.quantBits).quantized : floatFir;
  } else {
    floatIir = designButterworthBiquads({
      mode: f.mode,
      stages: f.iirStages,
      fs: f.fs,
      fc1: f.fc1,
      fc2: f.fc2,
    });
    activeIir = f.quantBits > 0 ? quantizeBiquads(floatIir, f.quantBits) : floatIir;
    poleZero = computeBiquadPolesZeros(activeIir);
  }

  const floatResp = evaluateFilterResponse({ firTaps: floatFir, biquads: floatIir, numPoints: 512 });
  const quantResp = f.quantBits > 0
    ? evaluateFilterResponse({ firTaps: activeFir, biquads: activeIir, numPoints: 512 })
    : null;

  lastFilterDesign = { floatFir, activeFir, floatIir, activeIir, floatResp, quantResp };

  // 合成输入信号（或从麦克风读取）
  const N = 640;
  const inputSig = new Float64Array(N);
  state.seed = (state.seed + 3571) >>> 0;
  const rng = createRng(state.seed);
  filterTimePhase += 0.06;

  if (f.sourceType === 'mic' && micAnalyser && micFloatBuf) {
    micAnalyser.getFloatTimeDomainData(micFloatBuf);
    for (let i = 0; i < N; i++) {
      inputSig[i] = (micFloatBuf[i % micFloatBuf.length] || 0) * 2.5;
    }
  } else {
    for (let i = 0; i < N; i++) {
      const t = i / f.fs + filterTimePhase * 0.01;
      let clean = 0;
      if (f.sourceType === 'multi') {
        clean = 0.75 * Math.sin(TWO_PI * 320 * t) + 0.45 * Math.sin(TWO_PI * 680 * t + 0.6);
      } else if (f.sourceType === 'square') {
        // 350 Hz 奇次谐波方波
        const f0 = 350;
        for (let h = 1; h <= 9; h += 2) {
          clean += (0.95 / h) * Math.sin(TWO_PI * f0 * h * t);
        }
      } else {
        // 100 Hz -> 3600 Hz 线性扫频 Chirp
        const dur = N / f.fs;
        const u = i / f.fs;
        const instPhase = TWO_PI * (120 * u + ((3500 - 120) / (2 * dur)) * u * u);
        clean = 0.9 * Math.sin(instPhase);
      }
      const interfere = f.interfereAmp * Math.sin(TWO_PI * f.interfereFreq * t);
      const noise = f.noiseAmp * rng.gaussian();
      inputSig[i] = clean + interfere + noise;
    }
  }

  const outputSig = applyFilterToSignal(inputSig, { firTaps: activeFir, biquads: activeIir });
  const tailIn = inputSig.subarray(N - 512);
  const tailOut = outputSig.subarray(N - 512);
  const inDb = computeRealSpectrumDb(tailIn);
  const outDb = computeRealSpectrumDb(tailOut);

  drawFilterMagnitude($('cv-f-mag'), {
    floatDb: floatResp.magDb,
    quantDb: quantResp?.magDb || null,
    fs: f.fs,
    fc1: f.fc1,
    fc2: f.fc2,
    mode: f.mode,
    quantBits: f.quantBits,
  });
  drawFilterStructure($('cv-f-struct'), {
    arch: f.arch,
    firTaps: activeFir,
    poleZero,
  });
  drawDualOscilloscope($('cv-f-scope'), { inputSig, outputSig, fs: f.fs });
  drawDualSpectrum($('cv-f-spec'), { inDb, outDb, fs: f.fs });

  // 计算干扰频率处实际衰减读数
  const binIdx = Math.min(511, Math.max(0, Math.round((f.interfereFreq / (f.fs / 2)) * 511)));
  const activeMag = (quantResp || floatResp).magDb[binIdx];
  $('f-stat-desc').textContent = f.arch === 'fir'
    ? `${activeFir.length} 抽头 FIR（群时延 ${((activeFir.length - 1) / 2).toFixed(1)} 采样点）`
    : `${activeIir.length * 2} 阶巴特沃斯 IIR（${activeIir.length} 节双二阶级联）`;
  $('f-stat-atten').textContent = `${activeMag.toFixed(1)} dB @ ${f.interfereFreq} Hz`;
  $('f-stat-quant').textContent = f.quantBits > 0 ? `${f.quantBits} 位有符号定点` : '64 位双精度浮点';
  $('f-stat-stable').textContent = f.arch === 'fir'
    ? '恒稳定（无反馈极点）'
    : (poleZero.stable ? `稳定 (|p|=${poleZero.maxPoleRadius.toFixed(3)})` : '不稳定（定点极点越界）');
}

// ==================== 麦克风与导出工具 ====================
async function toggleMicrophone() {
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
    if (micContext) { await micContext.close(); micContext = null; }
    micAnalyser = null;
    if (state.filter.sourceType === 'mic') state.filter.sourceType = 'multi';
    $('btn-mic').textContent = '接入麦克风实测';
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    micContext = new AudioContext({ sampleRate: state.filter.fs });
    const src = micContext.createMediaStreamSource(micStream);
    micAnalyser = micContext.createAnalyser();
    micAnalyser.fftSize = 1024;
    micFloatBuf = new Float32Array(micAnalyser.fftSize);
    src.connect(micAnalyser);
    state.filter.sourceType = 'mic';
    syncChipGroup('f-source-btns', 'source', 'mic');
    $('btn-mic').textContent = '断开麦克风';
  } catch {
    showToast('未能获取麦克风权限，已保持合成测试信号');
  }
}

function downloadText(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, 2600);
}

function exportCurrentData() {
  if (state.tab === 'modem' && lastModemResult) {
    const rows = ['symbol_index,tx_I,tx_Q,rx_I,rx_Q'];
    for (let i = 0; i < lastModemResult.rxSymI.length; i++) {
      rows.push(`${i},${lastModemResult.txSymI[i].toFixed(5)},${lastModemResult.txSymQ[i].toFixed(5)},${lastModemResult.rxSymI[i].toFixed(5)},${lastModemResult.rxSymQ[i].toFixed(5)}`);
    }
    downloadText(`ruochu-modem-${state.modem.scheme}-${state.modem.ebN0Db}dB.csv`, rows.join('\n'), 'text/csv;charset=utf-8');
    showToast('已导出当前星座采样数据 CSV');
  } else if (state.tab === 'filter' && lastFilterDesign) {
    if (state.filter.arch === 'fir' && lastFilterDesign.floatFir) {
      const bits = state.filter.quantBits > 0 ? state.filter.quantBits : 16;
      const code = formatVerilogFirCoeffs(lastFilterDesign.floatFir, bits);
      navigator.clipboard?.writeText(code).catch(() => {});
      downloadText(`ruochu_fir_${lastFilterDesign.floatFir.length}tap_${bits}bit.vh`, code);
      showToast(`已生成并复制 ${bits} 位定点 Verilog 抽头头文件 (.vh)`);
    } else if (lastFilterDesign.activeIir) {
      const rows = ['section,b0,b1,b2,a1,a2'];
      lastFilterDesign.activeIir.forEach((s, idx) => {
        rows.push(`${idx},${s.b0.toFixed(7)},${s.b1.toFixed(7)},${s.b2.toFixed(7)},${s.a1.toFixed(7)},${s.a2.toFixed(7)}`);
      });
      downloadText('ruochu_iir_biquads.csv', rows.join('\n'), 'text/csv;charset=utf-8');
      showToast('已导出双二阶 IIR 级联系数表 CSV');
    }
  }
}

// ==================== 界面交互绑定 ====================
function syncChipGroup(containerId, attr, value) {
  const wrap = $(containerId);
  if (!wrap) return;
  for (const btn of wrap.querySelectorAll('button')) {
    btn.classList.toggle('active', btn.dataset[attr] === String(value));
  }
}

function bindChipGroup(containerId, attr, onSelect) {
  const wrap = $(containerId);
  if (!wrap) return;
  wrap.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || !(attr in btn.dataset)) return;
    syncChipGroup(containerId, attr, btn.dataset[attr]);
    onSelect(btn.dataset[attr]);
    renderOnceIfPaused();
  });
}

function bindSlider(inputId, labelId, formatFn, onChange) {
  const el = $(inputId);
  const lb = $(labelId);
  const apply = () => {
    const v = Number(el.value);
    if (lb) lb.textContent = formatFn(v);
    onChange(v);
    renderOnceIfPaused();
  };
  el.addEventListener('input', apply);
}

const MODEM_PRESETS = {
  clean: { scheme: '16QAM', ebN0Db: 22, alpha: 0.35, phaseDeg: 0, freqDrift: 0, echoAmp: 0, timingOffset: 0, autoCarrierRecovery: false },
  noisy64: { scheme: '64QAM', ebN0Db: 13.5, alpha: 0.25, phaseDeg: 0, freqDrift: 0, echoAmp: 0, timingOffset: 0, autoCarrierRecovery: false },
  multipath: { scheme: 'QPSK', ebN0Db: 18, alpha: 0.35, phaseDeg: 0, freqDrift: 0, echoAmp: 0.36, timingOffset: 0, autoCarrierRecovery: false },
  carrier: { scheme: '16QAM', ebN0Db: 20, alpha: 0.35, phaseDeg: 18, freqDrift: 12, echoAmp: 0, timingOffset: 0, autoCarrierRecovery: false },
};

function applyModemPreset(key) {
  const p = MODEM_PRESETS[key];
  if (!p) return;
  Object.assign(state.modem, p);
  syncChipGroup('scheme-btns', 'scheme', p.scheme);
  $('sl-snr').value = p.ebN0Db; $('val-snr').textContent = `${p.ebN0Db.toFixed(1)} dB`;
  $('sl-alpha').value = p.alpha; $('val-alpha').textContent = p.alpha.toFixed(2);
  $('sl-phase').value = p.phaseDeg; $('val-phase').textContent = `${p.phaseDeg}°`;
  $('sl-drift').value = p.freqDrift; $('val-drift').textContent = `${p.freqDrift}°`;
  $('sl-echo').value = p.echoAmp; $('val-echo').textContent = p.echoAmp.toFixed(2);
  $('sl-timing').value = p.timingOffset; $('val-timing').textContent = `${p.timingOffset.toFixed(2)} T`;
  $('chk-pll').checked = p.autoCarrierRecovery;
  renderOnceIfPaused();
}

function renderOnceIfPaused() {
  if (state.paused) {
    if (state.tab === 'modem') stepModemSimulation();
    else stepFilterSimulation();
  }
}

function initUi() {
  // 顶部主工作台切换
  $('tab-modem').addEventListener('click', () => {
    state.tab = 'modem';
    $('tab-modem').classList.add('active');
    $('tab-filter').classList.remove('active');
    $('bench-modem').hidden = false;
    $('bench-filter').hidden = true;
    $('btn-export').textContent = '导出星座 CSV';
    stepModemSimulation();
  });

  $('tab-filter').addEventListener('click', () => {
    state.tab = 'filter';
    $('tab-filter').classList.add('active');
    $('tab-modem').classList.remove('active');
    $('bench-filter').hidden = false;
    $('bench-modem').hidden = true;
    $('btn-export').textContent = state.filter.arch === 'fir' ? '导出 Verilog 抽头' : '导出 IIR 系数';
    stepFilterSimulation();
  });

  $('btn-pause').addEventListener('click', () => {
    state.paused = !state.paused;
    $('btn-pause').textContent = state.paused ? '▶ 继续实时仿真' : '⏸ 冻结单帧';
  });

  $('btn-export').addEventListener('click', exportCurrentData);

  // 调制台控件
  bindChipGroup('scheme-btns', 'scheme', (v) => { state.modem.scheme = v; });
  bindChipGroup('fec-btns', 'fec', (v) => { state.modem.fecMode = v; });
  bindChipGroup('preset-btns', 'preset', applyModemPreset);
  bindSlider('sl-snr', 'val-snr', (v) => `${v.toFixed(1)} dB`, (v) => { state.modem.ebN0Db = v; });
  bindSlider('sl-alpha', 'val-alpha', (v) => v.toFixed(2), (v) => { state.modem.alpha = v; });
  bindSlider('sl-phase', 'val-phase', (v) => `${v >= 0 ? '+' : ''}${v}°`, (v) => { state.modem.phaseDeg = v; });
  bindSlider('sl-drift', 'val-drift', (v) => `${v}°`, (v) => { state.modem.freqDrift = v; });
  bindSlider('sl-echo', 'val-echo', (v) => v.toFixed(2), (v) => { state.modem.echoAmp = v; });
  bindSlider('sl-timing', 'val-timing', (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} T`, (v) => { state.modem.timingOffset = v; });

  $('chk-pll').addEventListener('change', (e) => {
    state.modem.autoCarrierRecovery = e.target.checked;
    renderOnceIfPaused();
  });

  $('tx-text-in').addEventListener('input', (e) => {
    state.modem.textPayload = e.target.value;
    renderOnceIfPaused();
  });

  // 滤波器工作台控件
  bindChipGroup('f-arch-btns', 'arch', (v) => {
    state.filter.arch = v;
    $('fir-only-controls').hidden = v !== 'fir';
    $('iir-only-controls').hidden = v !== 'iir';
    $('btn-export').textContent = v === 'fir' ? '导出 Verilog 抽头' : '导出 IIR 系数';
  });

  bindChipGroup('f-mode-btns', 'mode', (v) => {
    state.filter.mode = v;
    $('fc2-row').hidden = !(v === 'bandpass' || v === 'bandstop');
  });

  bindChipGroup('f-win-btns', 'win', (v) => { state.filter.windowType = v; });
  bindChipGroup('f-quant-btns', 'qbits', (v) => { state.filter.quantBits = Number(v); });
  bindChipGroup('f-source-btns', 'source', (v) => { state.filter.sourceType = v; });

  bindSlider('sl-fir-order', 'val-fir-order', (v) => `${v} 阶`, (v) => { state.filter.firOrder = v; });
  bindSlider('sl-iir-stages', 'val-iir-stages', (v) => `${v * 2} 阶 (${v} 节)`, (v) => { state.filter.iirStages = v; });
  bindSlider('sl-fc1', 'val-fc1', (v) => `${v} Hz`, (v) => { state.filter.fc1 = v; });
  bindSlider('sl-fc2', 'val-fc2', (v) => `${v} Hz`, (v) => { state.filter.fc2 = v; });
  bindSlider('sl-int-freq', 'val-int-freq', (v) => `${v} Hz`, (v) => { state.filter.interfereFreq = v; });
  bindSlider('sl-int-amp', 'val-int-amp', (v) => v.toFixed(2), (v) => { state.filter.interfereAmp = v; });
  bindSlider('sl-f-noise', 'val-f-noise', (v) => v.toFixed(2), (v) => { state.filter.noiseAmp = v; });

  $('btn-mic').addEventListener('click', toggleMicrophone);
  $('btn-to-dsp')?.addEventListener('click', () => {
    window.location.href = buildLabUrl('ruochu-dsp', {
      from: 'lab',
      fc: state.filter.fc1,
      type: state.filter.mode === 'bandstop' ? 'bandpass' : state.filter.mode,
      label: '通信基带滤波器',
    });
  });

  window.addEventListener('resize', () => renderOnceIfPaused());
}

function switchToFilterTab() {
  state.tab = 'filter';
  $('tab-filter').classList.add('active');
  $('tab-modem').classList.remove('active');
  $('bench-filter').hidden = false;
  $('bench-modem').hidden = true;
  $('btn-export').textContent = state.filter.arch === 'fir' ? '导出 Verilog 抽头' : '导出 IIR 系数';
}

function applyHandoff() {
  const handoff = parseLabHandoff(window.location.search, state.filter.fs);
  if (!handoff || handoff.tab !== 'filter') return;
  state.filter.arch = 'fir';
  state.filter.mode = handoff.type;
  state.filter.fc1 = handoff.fc;
  state.filter.firOrder = handoff.firOrder;
  state.filter.quantBits = 16;
  switchToFilterTab();
  syncChipGroup('f-arch-btns', 'arch', 'fir');
  syncChipGroup('f-mode-btns', 'mode', handoff.type);
  syncChipGroup('f-quant-btns', 'qbits', '16');
  $('fir-only-controls').hidden = false;
  $('iir-only-controls').hidden = true;
  $('fc2-row').hidden = !(handoff.type === 'bandpass' || handoff.type === 'bandstop');
  $('sl-fc1').value = String(handoff.fc);
  $('val-fc1').textContent = `${handoff.fc} Hz`;
  $('sl-fir-order').value = String(handoff.firOrder);
  $('val-fir-order').textContent = `${handoff.firOrder} 阶`;
  const src = FROM_LABELS.dsp;
  const fcNote = Number.isFinite(handoff.originalFc) && Math.abs(handoff.originalFc - handoff.fc) >= 0.5
    ? `原 fc = ${handoff.originalFc} Hz，已钳位为 ${handoff.fc} Hz`
    : `fc = ${handoff.fc} Hz`;
  showHandoffBanner(`🔗 已从 ${src} 导入：${handoff.label || handoff.type} ${fcNote}，${handoff.taps} 抽头，已打开 Q15 定点对比`);
  stepFilterSimulation();
}

// 控制刷新频率约 15 帧/秒，既保证示波器实时跳动，又让核显和手机省电不发烫
let lastTick = 0;
function loop(ts) {
  requestAnimationFrame(loop);
  if (state.paused) return;
  if (ts - lastTick < 66) return;
  lastTick = ts;
  if (state.tab === 'modem') stepModemSimulation();
  else stepFilterSimulation();
}

initUi();
mountSuiteSwitcher(document.querySelector('.top-actions'), 'ruochu-lab');
applyHandoff();
if (state.tab === 'modem') stepModemSimulation();
requestAnimationFrame(loop);
