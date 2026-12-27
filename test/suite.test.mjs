import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LAB_SUITE, buildLabUrl, parseLabHandoff } from '../src/suite.js';

test('LAB_SUITE 首站是 ruochu-lab 且端口 4185', () => {
  assert.equal(LAB_SUITE[0].id, 'ruochu-lab');
  assert.equal(LAB_SUITE[0].port, 4185);
  assert.equal(LAB_SUITE.length, 9);
});

test('buildLabUrl 生成去 DSP 拖零极点的本地地址', () => {
  const url = buildLabUrl(
    'ruochu-dsp',
    { from: 'lab', fc: 1100, type: 'lowpass', label: '通信基带滤波器' },
    { hostname: 'localhost' },
  );
  assert.match(url, /^http:\/\/localhost:4190\/\?/);
  assert.match(url, /from=lab/);
  assert.match(url, /fc=1100/);
  assert.match(url, /type=lowpass/);
});

test('parseLabHandoff 在 tab=filter 时钳位 fc/type/taps', () => {
  assert.equal(parseLabHandoff('?from=ctrl&tab=filter&fc=800'), null);
  const parsed = parseLabHandoff('?from=dsp&tab=filter&fc=80&fs=1000&type=lowpass&taps=31&label=FIR', 8000);
  assert.equal(parsed.tab, 'filter');
  assert.equal(parsed.type, 'lowpass');
  assert.equal(parsed.fc, 120);
  assert.equal(parsed.taps, 31);
  assert.equal(parsed.firOrder, 30);
  const high = parseLabHandoff('?from=dsp&tab=filter&fc=9000&type=bandpass&taps=64', 8000);
  assert.equal(high.fc, 3600);
  assert.equal(high.type, 'bandpass');
  assert.equal(high.taps % 2, 1);
});
