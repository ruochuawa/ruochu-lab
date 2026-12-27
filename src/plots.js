// 高分屏示波器与频谱仪画布绘制引擎（不依赖第三方图表库，零外部请求）

import { getConstellation, theoreticalBer, MOD_SCHEMES } from './dsp.js';

const COLORS = {
  bg: '#08111d',
  grid: 'rgba(125, 165, 215, 0.13)',
  gridStrong: 'rgba(148, 190, 240, 0.25)',
  axisText: '#8ba4c4',
  cyan: '#38bdf8',
  cyanGlow: 'rgba(56, 189, 248, 0.26)',
  amber: '#fbbf24',
  amberGlow: 'rgba(251, 191, 36, 0.28)',
  emerald: '#34d399',
  rose: '#fb7185',
  violet: '#a78bfa',
  muted: '#64748b',
};

function prepareCanvas(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(200, Math.round(rect.width || 360));
  const h = Math.max(150, Math.round(rect.height || 240));
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, w, h);
  return { ctx, w, h };
}

/** 1. 绘制 I/Q 星座图 */
export function drawConstellation(canvas, { scheme, rxSymI, rxSymQ }) {
  const { ctx, w, h } = prepareCanvas(canvas);
  const pad = 28;
  const size = Math.min(w - pad * 2, h - pad * 2);
  const ox = w / 2;
  const oy = h / 2;
  const range = 1.65; // [-1.65, +1.65]
  const toX = (v) => ox + (v / range) * (size / 2);
  const toY = (v) => oy - (v / range) * (size / 2);

  // 方形边框与网格
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  for (let g = -1.5; g <= 1.5; g += 0.5) {
    ctx.beginPath();
    ctx.moveTo(toX(-range), toY(g));
    ctx.lineTo(toX(range), toY(g));
    ctx.moveTo(toX(g), toY(-range));
    ctx.lineTo(toX(g), toY(range));
    ctx.stroke();
  }

  // 单位能量圆与正交坐标轴
  ctx.strokeStyle = COLORS.gridStrong;
  ctx.beginPath();
  ctx.arc(ox, oy, (1 / range) * (size / 2), 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(toX(-range), oy);
  ctx.lineTo(toX(range), oy);
  ctx.moveTo(ox, toY(-range));
  ctx.lineTo(ox, toY(range));
  ctx.stroke();

  // QAM 判决门限虚线
  if (scheme === '16QAM' || scheme === '64QAM') {
    const step = scheme === '16QAM' ? 2 / Math.sqrt(10) : 2 / Math.sqrt(42);
    const maxK = scheme === '16QAM' ? 1 : 3;
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.22)';
    for (let k = -maxK; k <= maxK; k++) {
      if (k === 0) continue;
      const th = k * step;
      ctx.beginPath();
      ctx.moveTo(toX(th), toY(-range));
      ctx.lineTo(toX(th), toY(range));
      ctx.moveTo(toX(-range), toY(th));
      ctx.lineTo(toX(range), toY(th));
      ctx.stroke();
    }
    ctx.restore();
  }

  // 接收符号荧光散点
  ctx.fillStyle = 'rgba(56, 189, 248, 0.45)';
  const skip = 4;
  for (let i = skip; i < rxSymI.length - skip; i++) {
    const x = toX(rxSymI[i]);
    const y = toY(rxSymQ[i]);
    ctx.fillRect(x - 1.4, y - 1.4, 2.8, 2.8);
  }

  // 理想参考星座十字与格雷码标签（点数 <= 16 时显示比特）
  const ideal = getConstellation(scheme);
  ctx.strokeStyle = COLORS.amber;
  ctx.lineWidth = 1.4;
  ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
  ctx.fillStyle = 'rgba(251, 191, 36, 0.88)';
  for (const pt of ideal) {
    const x = toX(pt.i);
    const y = toY(pt.q);
    ctx.beginPath();
    ctx.moveTo(x - 4, y);
    ctx.lineTo(x + 4, y);
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y + 4);
    ctx.stroke();
    if (ideal.length <= 16) {
      ctx.fillText(pt.bits.join(''), x + 5, y - 5);
    }
  }

  ctx.fillStyle = COLORS.axisText;
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillText('同相 I', toX(range) - 38, oy - 6);
  ctx.fillText('正交 Q', ox + 6, toY(range) + 12);
}

/** 2. 绘制同相支路眼图（2 个符号周期叠绘 + 抽样时刻游标） */
export function drawEyeDiagram(canvas, { mfI, totalDelay, sps, timingOffset }) {
  const { ctx, w, h } = prepareCanvas(canvas);
  const padL = 36, padR = 14, padT = 16, padB = 24;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const yMax = 1.75;
  const toX = (u) => padL + u * pw; // u in [0, 1] 对应 [-T, +T]
  const toY = (v) => padT + ((yMax - v) / (2 * yMax)) * ph;

  // 背景网格
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const x = padL + (i / 4) * pw;
    ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
  }
  for (const v of [-1, -0.5, 0, 0.5, 1]) {
    const y = toY(v);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
  }

  // 叠绘 2T 窗口波形（中心在整数倍符号时刻）
  const span = 2 * sps; // 2 个符号周期
  const maxTraces = 95;
  const startSym = 6;
  const endSym = Math.floor((mfI.length - totalDelay) / sps) - 6;
  const stepSym = Math.max(1, Math.floor((endSym - startSym) / maxTraces));

  ctx.strokeStyle = 'rgba(52, 211, 153, 0.24)';
  ctx.lineWidth = 1.25;
  for (let s = startSym; s < endSym; s += stepSym) {
    const baseIdx = totalDelay + s * sps - sps; // 从 -T 到 +T
    if (baseIdx < 0 || baseIdx + span >= mfI.length) continue;
    ctx.beginPath();
    for (let k = 0; k <= span; k++) {
      const x = toX(k / span);
      const y = toY(mfI[baseIdx + k]);
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // 抽样时刻红色游标（中心 0.5 + timingOffset / 2）
  const sampleU = 0.5 + timingOffset / 2;
  const cursorX = toX(sampleU);
  ctx.save();
  ctx.strokeStyle = COLORS.rose;
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cursorX, padT);
  ctx.lineTo(cursorX, padT + ph);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = COLORS.rose;
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillText(`抽样点 (${timingOffset >= 0 ? '+' : ''}${timingOffset.toFixed(2)}T)`, Math.min(w - 98, Math.max(padL + 4, cursorX + 5)), padT + 13);

  ctx.fillStyle = COLORS.axisText;
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillText('-1.0T', padL, h - 7);
  ctx.fillText('0 (最佳)', padL + pw * 0.5 - 20, h - 7);
  ctx.fillText('+1.0T', padL + pw - 32, h - 7);
  ctx.fillText('+1', 10, toY(1) + 3);
  ctx.fillText(' 0', 10, toY(0) + 3);
  ctx.fillText('-1', 10, toY(-1) + 3);
}

/** 3. 绘制基带功率谱密度（标注主瓣滚降带宽 ±(1+α)/(2T)） */
export function drawPsdSpectrum(canvas, { psdDb, sps, alpha }) {
  const { ctx, w, h } = prepareCanvas(canvas);
  const padL = 38, padR = 14, padT = 16, padB = 24;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const minDb = -55;
  const maxDb = 5;
  // 只显示 [-2/T, +2/T] 频率范围（归一化采样频率范围 [-sps/2, +sps/2]，取中间 4/sps 比例）
  const viewSpanSymRate = 4; // -2Rs ~ +2Rs
  const toX = (fRs) => padL + ((fRs + viewSpanSymRate / 2) / viewSpanSymRate) * pw;
  const toY = (db) => padT + ((maxDb - Math.max(minDb, Math.min(maxDb, db))) / (maxDb - minDb)) * ph;

  ctx.strokeStyle = COLORS.grid;
  for (const db of [0, -15, -30, -45]) {
    const y = toY(db);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
    ctx.fillStyle = COLORS.axisText;
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText(`${db}`, 6, y + 3);
  }
  for (const f of [-1.5, -1, -0.5, 0, 0.5, 1, 1.5]) {
    const x = toX(f);
    ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
  }

  // 理论滚降主瓣边界 ±(1 + alpha)/2
  const bwEdge = (1 + alpha) * 0.5;
  ctx.fillStyle = 'rgba(251, 191, 36, 0.08)';
  ctx.fillRect(toX(-bwEdge), padT, toX(bwEdge) - toX(-bwEdge), ph);
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
  ctx.beginPath();
  ctx.moveTo(toX(-bwEdge), padT); ctx.lineTo(toX(-bwEdge), padT + ph);
  ctx.moveTo(toX(bwEdge), padT); ctx.lineTo(toX(bwEdge), padT + ph);
  ctx.stroke();

  // 功率谱曲线
  const n = psdDb.length;
  ctx.beginPath();
  let started = false;
  for (let k = 0; k < n; k++) {
    const fNorm = (k / n - 0.5) * sps; // 单位：符号率 Rs
    if (fNorm < -viewSpanSymRate / 2 || fNorm > viewSpanSymRate / 2) continue;
    const x = toX(fNorm);
    const y = toY(psdDb[k]);
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.strokeStyle = COLORS.cyan;
  ctx.lineWidth = 1.7;
  ctx.stroke();

  ctx.fillStyle = COLORS.amber;
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillText(`主瓣带宽 ±${bwEdge.toFixed(2)} Rs`, padL + 6, padT + 13);

  ctx.fillStyle = COLORS.axisText;
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillText('-2Rs', padL, h - 7);
  ctx.fillText('0 Hz', toX(0) - 12, h - 7);
  ctx.fillText('+2Rs', padL + pw - 28, h - 7);
}

/** 4. 绘制误比特率曲线（对数坐标理论 BER + 当前实测工作点） */
export function drawBerChart(canvas, { scheme, ebN0Db, measuredBer }) {
  const { ctx, w, h } = prepareCanvas(canvas);
  const padL = 44, padR = 14, padT = 16, padB = 24;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const minSnr = -2, maxSnr = 26;
  const minLog = -6, maxLog = -0.3; // 10^-6 ~ 0.5

  const toX = (snr) => padL + ((snr - minSnr) / (maxSnr - minSnr)) * pw;
  const toY = (ber) => {
    const lg = Math.log10(Math.max(1e-6, Math.min(0.5, ber)));
    return padT + ((maxLog - lg) / (maxLog - minLog)) * ph;
  };

  ctx.strokeStyle = COLORS.grid;
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillStyle = COLORS.axisText;
  for (let exp = -6; exp <= -1; exp++) {
    const y = toY(Math.pow(10, exp));
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
    ctx.fillText(`10^${exp}`, 4, y + 3);
  }
  for (let snr = 0; snr <= 24; snr += 6) {
    const x = toX(snr);
    ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
    ctx.fillText(`${snr}dB`, x - 11, h - 7);
  }

  const curveStyles = [
    { id: 'QPSK', label: 'BPSK/QPSK', color: '#34d399' },
    { id: '8PSK', label: '8PSK', color: '#38bdf8' },
    { id: '16QAM', label: '16-QAM', color: '#fbbf24' },
    { id: '64QAM', label: '64-QAM', color: '#a78bfa' },
  ];

  for (const c of curveStyles) {
    const active = c.id === scheme || (c.id === 'QPSK' && scheme === 'BPSK');
    ctx.strokeStyle = c.color;
    ctx.globalAlpha = active ? 1 : 0.35;
    ctx.lineWidth = active ? 2.1 : 1.2;
    ctx.beginPath();
    let started = false;
    for (let s = minSnr; s <= maxSnr; s += 0.5) {
      const b = theoreticalBer(c.id, s);
      if (b < 0.8e-6) break;
      const x = toX(s);
      const y = toY(b);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // 理论工作点（空心圆）与当前实测误码率工作点（实心亮红点）
  const thBer = theoreticalBer(scheme, ebN0Db);
  const tx = toX(ebN0Db);
  const ty = toY(thBer);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(tx, ty, 4.5, 0, Math.PI * 2);
  ctx.stroke();

  const my = toY(Math.max(1.05e-6, measuredBer));
  ctx.fillStyle = COLORS.rose;
  ctx.beginPath();
  ctx.arc(tx, my, 5, 0, Math.PI * 2);
  ctx.fill();

  // 图例
  ctx.font = '10px system-ui, sans-serif';
  let lx = padL + 6;
  for (const c of curveStyles) {
    ctx.fillStyle = c.color;
    ctx.fillText(c.label, lx, padT + 12);
    lx += c.label.length * 6 + 12;
  }
}

/** ================= 滤波器工作台四大画布 ================= */

/** 5. 滤波器幅频响应对比（浮点理想曲线 vs FPGA 定点量化曲线） */
export function drawFilterMagnitude(canvas, { floatDb, quantDb, fs, fc1, fc2, mode, quantBits }) {
  const { ctx, w, h } = prepareCanvas(canvas);
  const padL = 40, padR = 14, padT = 16, padB = 24;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const minDb = -80, maxDb = 8;
  const nyq = fs / 2;
  const toX = (f) => padL + (f / nyq) * pw;
  const toY = (db) => padT + ((maxDb - Math.max(minDb, Math.min(maxDb, db))) / (maxDb - minDb)) * ph;

  ctx.strokeStyle = COLORS.grid;
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillStyle = COLORS.axisText;
  for (const db of [0, -20, -40, -60, -80]) {
    const y = toY(db);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
    ctx.fillText(`${db}`, 6, y + 3);
  }
  for (let i = 0; i <= 4; i++) {
    const f = (nyq * i) / 4;
    const x = toX(f);
    ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
    ctx.fillText(`${Math.round(f)}Hz`, x - (i === 4 ? 32 : 12), h - 7);
  }

  // -3dB 参考线与截止频率虚线
  ctx.save();
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
  ctx.beginPath();
  ctx.moveTo(toX(fc1), padT); ctx.lineTo(toX(fc1), padT + ph);
  if (mode === 'bandpass' || mode === 'bandstop') {
    ctx.moveTo(toX(fc2), padT); ctx.lineTo(toX(fc2), padT + ph);
  }
  ctx.stroke();
  ctx.restore();

  // 浮点理想曲线
  const n = floatDb.length;
  ctx.strokeStyle = quantBits > 0 ? 'rgba(148, 163, 184, 0.55)' : COLORS.cyan;
  ctx.lineWidth = quantBits > 0 ? 1.4 : 2;
  ctx.beginPath();
  for (let k = 0; k < n; k++) {
    const x = padL + (k / (n - 1)) * pw;
    const y = toY(floatDb[k]);
    if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // 定点量化曲线
  if (quantBits > 0 && quantDb) {
    ctx.strokeStyle = COLORS.emerald;
    ctx.lineWidth = 1.9;
    ctx.beginPath();
    for (let k = 0; k < n; k++) {
      const x = padL + (k / (n - 1)) * pw;
      const y = toY(quantDb[k]);
      if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = quantBits > 0 ? COLORS.emerald : COLORS.cyan;
  ctx.fillText(quantBits > 0 ? `绿线: ${quantBits} 位定点量化  灰线: 64 位浮点参考` : '64 位浮点理想响应 (dB)', padL + 8, padT + 13);
}

/** 6. 绘制 FIR 抽头冲激响应 h[n] 或 IIR Z 平面零极点图 */
export function drawFilterStructure(canvas, { arch, firTaps, poleZero }) {
  const { ctx, w, h } = prepareCanvas(canvas);

  if (arch === 'fir' && firTaps) {
    const padL = 34, padR = 14, padT = 20, padB = 24;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    let maxAbs = 0.05;
    for (let i = 0; i < firTaps.length; i++) maxAbs = Math.max(maxAbs, Math.abs(firTaps[i]));
    const zeroY = padT + ph * 0.62;
    const scaleY = (ph * 0.54) / maxAbs;

    ctx.strokeStyle = COLORS.gridStrong;
    ctx.beginPath(); ctx.moveTo(padL, zeroY); ctx.lineTo(padL + pw, zeroY); ctx.stroke();

    const N = firTaps.length;
    ctx.strokeStyle = COLORS.cyan;
    ctx.fillStyle = COLORS.amber;
    ctx.lineWidth = N > 80 ? 1 : 1.5;
    for (let i = 0; i < N; i++) {
      const x = padL + (N === 1 ? 0.5 : i / (N - 1)) * pw;
      const y = zeroY - firTaps[i] * scaleY;
      ctx.beginPath(); ctx.moveTo(x, zeroY); ctx.lineTo(x, y); ctx.stroke();
      if (N <= 85) {
        ctx.beginPath(); ctx.arc(x, y, 2.1, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.fillStyle = COLORS.axisText;
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(`对称冲激响应 h[n]（共 ${N} 个抽头，严格线性相位）`, padL, 14);
    return;
  }

  // IIR Z 平面单位圆零极点图
  const pad = 22;
  const radius = Math.min(w - pad * 2, h - pad * 2) * 0.42;
  const ox = w / 2;
  const oy = h / 2 + 4;
  const toX = (re) => ox + re * radius;
  const toY = (im) => oy - im * radius;

  ctx.strokeStyle = COLORS.grid;
  ctx.beginPath();
  ctx.moveTo(ox - radius * 1.25, oy); ctx.lineTo(ox + radius * 1.25, oy);
  ctx.moveTo(ox, oy - radius * 1.25); ctx.lineTo(ox, oy + radius * 1.25);
  ctx.stroke();

  ctx.strokeStyle = poleZero?.stable ? COLORS.gridStrong : COLORS.rose;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(ox, oy, radius, 0, Math.PI * 2);
  ctx.stroke();

  if (poleZero) {
    // 零点 ○
    ctx.strokeStyle = COLORS.cyan;
    ctx.lineWidth = 1.6;
    for (const z of poleZero.zeros) {
      ctx.beginPath();
      ctx.arc(toX(z.re), toY(z.im), 4.2, 0, Math.PI * 2);
      ctx.stroke();
    }
    // 极点 ×
    ctx.strokeStyle = poleZero.stable ? COLORS.amber : COLORS.rose;
    ctx.lineWidth = 1.8;
    for (const p of poleZero.poles) {
      const x = toX(p.re);
      const y = toY(p.im);
      ctx.beginPath();
      ctx.moveTo(x - 4.2, y - 4.2); ctx.lineTo(x + 4.2, y + 4.2);
      ctx.moveTo(x + 4.2, y - 4.2); ctx.lineTo(x - 4.2, y + 4.2);
      ctx.stroke();
    }
    ctx.fillStyle = poleZero.stable ? COLORS.emerald : COLORS.rose;
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(
      `最大极点模长 |p|max = ${poleZero.maxPoleRadius.toFixed(4)} (${poleZero.stable ? '单位圆内稳定' : '溢出不稳定!'})`,
      12,
      15
    );
  }
}

/** 7. 时域双踪示波器（输入混合带噪信号 vs 滤波输出信号） */
export function drawDualOscilloscope(canvas, { inputSig, outputSig, fs }) {
  const { ctx, w, h } = prepareCanvas(canvas);
  const padL = 34, padR = 12, padT = 18, padB = 22;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const yMax = 2.4;
  const showLen = Math.min(280, inputSig.length);
  const offset = Math.max(0, inputSig.length - showLen);
  const toX = (i) => padL + (i / (showLen - 1)) * pw;
  const toY = (v) => padT + ((yMax - Math.max(-yMax, Math.min(yMax, v))) / (2 * yMax)) * ph;

  ctx.strokeStyle = COLORS.grid;
  for (const v of [-1.5, 0, 1.5]) {
    const y = toY(v);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
  }

  // 原始带干扰波形（半透明灰蓝）
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let i = 0; i < showLen; i++) {
    const x = toX(i);
    const y = toY(inputSig[offset + i]);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // 滤波后干净波形（亮青绿）
  ctx.strokeStyle = COLORS.emerald;
  ctx.lineWidth = 1.85;
  ctx.beginPath();
  for (let i = 0; i < showLen; i++) {
    const x = toX(i);
    const y = toY(outputSig[offset + i]);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();

  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = COLORS.muted;
  ctx.fillText('灰线: 滤波前输入', padL + 6, 13);
  ctx.fillStyle = COLORS.emerald;
  ctx.fillText('绿线: 滤波后输出', padL + 112, 13);
  ctx.fillStyle = COLORS.axisText;
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillText(`窗口 ${((showLen / fs) * 1000).toFixed(1)} ms`, w - 88, h - 6);
}

/** 8. 输入/输出单边实信号频谱对比 */
export function drawDualSpectrum(canvas, { inDb, outDb, fs }) {
  const { ctx, w, h } = prepareCanvas(canvas);
  const padL = 38, padR = 14, padT = 18, padB = 22;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const minDb = -70, maxDb = 5;
  const half = inDb.length;
  const nyq = fs / 2;
  const toY = (db) => padT + ((maxDb - Math.max(minDb, Math.min(maxDb, db))) / (maxDb - minDb)) * ph;

  ctx.strokeStyle = COLORS.grid;
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillStyle = COLORS.axisText;
  for (const db of [0, -20, -40, -60]) {
    const y = toY(db);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
    ctx.fillText(`${db}`, 6, y + 3);
  }
  for (let i = 0; i <= 4; i++) {
    const x = padL + (i / 4) * pw;
    ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
    ctx.fillText(`${Math.round((nyq * i) / 4)}Hz`, x - (i === 4 ? 32 : 10), h - 6);
  }

  ctx.strokeStyle = 'rgba(251, 113, 133, 0.5)';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  for (let k = 0; k < half; k++) {
    const x = padL + (k / (half - 1)) * pw;
    const y = toY(inDb[k]);
    if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();

  ctx.strokeStyle = COLORS.cyan;
  ctx.lineWidth = 1.85;
  ctx.beginPath();
  for (let k = 0; k < half; k++) {
    const x = padL + (k / (half - 1)) * pw;
    const y = toY(outDb[k]);
    if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();

  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = COLORS.rose;
  ctx.fillText('红线: 输入含干扰频谱', padL + 6, 13);
  ctx.fillStyle = COLORS.cyan;
  ctx.fillText('蓝线: 滤波后输出频谱', padL + 132, 13);
}
