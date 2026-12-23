import test from 'node:test';
import assert from 'node:assert/strict';
import { speechShape } from './speech_shape.js';
import { computeVisemeShape } from './magical_face.js';

function probe(hz, rms, rate = 48000) {
  const db = new Float32Array(512).fill(-Infinity);
  db[Math.round(hz * 1024 / rate)] = -24;
  return speechShape([rms, -rms], db, rate);
}
test('Silence and low-level noise release all three speech channels', () => {
  for (const rms of [0, 0.005]) assert.deepEqual(probe(2800, rms), {open:0,width:0,form:0});
});
test('Vowel contrast depends on frequency in Hz across audio contexts', () => {
  for (const rate of [32000,44100,48000,96000]) {
    assert.ok(probe(400,.07,rate).width < -.4);
    assert.ok(probe(1850,.07,rate).width > .5);
  }
});
test('Soft speech stays visible, loud syllables are capped and hiss is shallow', () => {
  assert.ok(probe(900,.035).open > .12);
  assert.ok(probe(900,1).open <= .49);
  assert.ok(probe(3300,.1).open < probe(850,.1).open * .6);
  for(let i=0;i<=100;i++) {
    const s=computeVisemeShape(i/100,0,0);
    assert.ok(Math.abs(s.closedAlpha+s.openAlpha-1)<1e-6);
  }
});