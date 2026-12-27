/** 若初电类实验室统一导航与跨站参数工具。零依赖原生 ESM。 */

export const LAB_SUITE = [
  {
    id: 'ruochu-lab',
    title: '通信与信号交互实验室',
    short: '通信与信号',
    port: 4185,
    url: 'https://ruochuawa.github.io/ruochu-lab/',
  },
  {
    id: 'ruochu-rf',
    title: '射频阻抗匹配实验室',
    short: '射频匹配',
    port: 4186,
    url: 'https://ruochuawa.github.io/ruochu-rf/',
  },
  {
    id: 'ruochu-logic',
    title: '数字逻辑与总线协议工作台',
    short: '数字逻辑',
    port: 4187,
    url: 'https://ruochuawa.github.io/ruochu-logic/',
  },
  {
    id: 'ruochu-em',
    title: '二维电磁波与天线辐射实验室',
    short: '电磁波',
    port: 4188,
    url: 'https://ruochuawa.github.io/ruochu-em/',
  },
  {
    id: 'ruochu-ctrl',
    title: 'PID 与控制系统实时沙盒',
    short: 'PID 控制',
    port: 4189,
    url: 'https://ruochuawa.github.io/ruochu-ctrl/',
  },
  {
    id: 'ruochu-dsp',
    title: '数字信号处理与滤波器实验室',
    short: '数字滤波',
    port: 4190,
    url: 'https://ruochuawa.github.io/ruochu-dsp/',
  },
  {
    id: 'ruochu-spice',
    title: '模拟电路与 SPICE 实时沙盒',
    short: '模拟电路 SPICE',
    port: 4191,
    url: 'https://ruochuawa.github.io/ruochu-spice/',
  },
  {
    id: 'ruochu-cpu',
    title: 'RISC-V 五级流水线 CPU 沙盒',
    short: 'RISC-V CPU',
    port: 4192,
    url: 'https://ruochuawa.github.io/ruochu-cpu/',
  },
  {
    id: 'ruochu-power',
    title: '电力电子与开关电源实时沙盒',
    short: '电力电子',
    port: 4193,
    url: 'https://ruochuawa.github.io/ruochu-power/',
  },
];

export const FROM_LABELS = {
  spice: '模拟电路 SPICE 沙盒',
  lab: '通信与信号交互实验室',
  ctrl: 'PID 与控制系统实时沙盒',
  dsp: '数字信号处理与滤波器实验室',
};

export function findLab(repoId) {
  return LAB_SUITE.find((item) => item.id === repoId) || null;
}

export function buildLabUrl(targetRepo, params = {}, loc = globalThis.location) {
  const lab = findLab(targetRepo);
  const host = loc?.hostname;
  const local = host === '127.0.0.1' || host === 'localhost';
  const base = local
    ? `http://${host}:${lab?.port ?? 80}/`
    : `https://ruochuawa.github.io/${targetRepo}/`;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === '') continue;
    query.set(key, String(value));
  }
  const encoded = query.toString();
  return encoded ? `${base}?${encoded}` : base;
}

export function parseSearch(search = '') {
  const raw = String(search || '');
  const q = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
  const out = {};
  for (const [key, value] of q.entries()) out[key] = value;
  return out;
}

export function clampNumber(value, lo, hi, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

export function mapFcToSampleRate(fc, fs, margin = 0.45) {
  const original = Number(fc);
  const nyquistLimit = Math.max(1, Number(fs) * margin);
  if (!Number.isFinite(original) || original <= 0) {
    return { fc: Math.min(80, nyquistLimit), original, mapped: false, nyquistLimit };
  }
  if (original <= nyquistLimit) {
    return { fc: original, original, mapped: false, nyquistLimit };
  }
  const mapped = Math.max(5, Math.min(nyquistLimit, nyquistLimit * (nyquistLimit / original)));
  return { fc: mapped, original, mapped: true, nyquistLimit };
}

export function mapCtrlFilterFc(filterFc) {
  const original = Number(filterFc);
  if (!Number.isFinite(original) || original <= 0) {
    return { fc: 4, original, mapped: false };
  }
  if (original >= 0.5 && original <= 25) {
    return { fc: original, original, mapped: false };
  }
  const folded = original > 25
    ? 1 + 9 * Math.min(1, Math.log10(Math.max(original, 1)) / 3)
    : original;
  const fc = Math.round(Math.min(10, Math.max(1, folded)) * 10) / 10;
  return { fc, original, mapped: true };
}

export function parseDspHandoff(search, fs = 1000) {
  const q = parseSearch(search);
  const from = q.from;
  if (!from || !['spice', 'lab', 'ctrl'].includes(from)) return null;
  const type = ['lowpass', 'highpass', 'bandpass'].includes(q.type) ? q.type : 'lowpass';
  const mapped = mapFcToSampleRate(q.fc ?? 80, fs);
  const Q = q.q == null || q.q === '' ? null : clampNumber(q.q, 0.3, 20, 0.707);
  return {
    from,
    type,
    fc: mapped.fc,
    originalFc: mapped.original,
    mapped: mapped.mapped,
    Q,
    label: q.label || '',
  };
}

export function parseCtrlHandoff(search) {
  const q = parseSearch(search);
  if (q.from !== 'dsp') return null;
  const mapped = mapCtrlFilterFc(q.filterFc ?? q.fc ?? 4);
  return {
    from: 'dsp',
    filterFc: mapped.fc,
    originalFc: mapped.original,
    mapped: mapped.mapped,
    filterOrder: clampNumber(q.filterOrder, 1, 65, 2),
    filterType: q.filterType || 'lowpass',
    label: q.label || '',
  };
}

export function parseLabHandoff(search, fs = 8000) {
  const q = parseSearch(search);
  if (q.from !== 'dsp') return null;
  const type = ['lowpass', 'highpass', 'bandpass', 'bandstop'].includes(q.type) ? q.type : 'lowpass';
  const originalFc = Number(q.fc);
  const fc = clampNumber(q.fc, 120, Math.min(3600, fs * 0.45), 1100);
  let taps = clampNumber(q.taps, 9, 129, 49);
  taps = Math.round(taps);
  if (taps % 2 === 0) taps += 1;
  return {
    from: 'dsp',
    tab: q.tab || 'filter',
    fc,
    originalFc: Number.isFinite(originalFc) ? originalFc : fc,
    fs: clampNumber(q.fs, 1000, 48000, fs),
    type,
    taps,
    firOrder: Math.max(8, Math.min(128, taps - 1)),
    label: q.label || '',
  };
}

export function mountSuiteSwitcher(containerEl, currentRepo) {
  if (!containerEl || typeof document === 'undefined') return null;
  const wrap = document.createElement('div');
  wrap.className = 'suite-switch';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn suite-btn';
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  btn.textContent = '实验室导航 ▾';
  const menu = document.createElement('div');
  menu.className = 'suite-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'listbox');

  for (const lab of LAB_SUITE) {
    const link = document.createElement('a');
    link.href = buildLabUrl(lab.id);
    link.className = 'suite-item' + (lab.id === currentRepo ? ' current' : '');
    link.setAttribute('role', 'option');
    link.innerHTML = `<strong>${lab.short}</strong><span>${lab.title}</span>`;
    menu.appendChild(link);
  }

  const close = () => {
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
  };
  const open = () => {
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
  };

  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (menu.hidden) open();
    else close();
  });
  document.addEventListener('click', (ev) => {
    if (!wrap.contains(ev.target)) close();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') close();
  });

  wrap.append(btn, menu);
  containerEl.appendChild(wrap);
  return wrap;
}

export function showHandoffBanner(text) {
  if (typeof document === 'undefined') return null;
  document.querySelectorAll('.handoff-banner').forEach((el) => el.remove());
  const bar = document.createElement('div');
  bar.className = 'handoff-banner';
  const msg = document.createElement('span');
  msg.textContent = text;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'handoff-close';
  close.setAttribute('aria-label', '关闭提示');
  close.textContent = '×';
  close.addEventListener('click', () => bar.remove());
  bar.append(msg, close);
  const topbar = document.querySelector('.topbar');
  if (topbar?.parentNode) topbar.parentNode.insertBefore(bar, topbar.nextSibling);
  else document.body.prepend(bar);
  return bar;
}
