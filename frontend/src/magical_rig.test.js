import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMeshGrid } from './fullbody_mesh.js';
import { VISEME_PRESETS, EXPRESSION_NAMES, GESTURE_NAMES, createController } from './controller.js';
import {
  MAGICAL_EXPRESSION_PRESETS,
  createFaceState,
  updateFaceState,
  computeEyelidCurves,
  computeIrisOffset,
  computeVisemeShape,
  computeBrowOffset
} from './magical_face.js';
import {
  createMagicalRig,
  normalizeRigSpec,
  magicalLayout,
  easeMagicalEntrance,
  buildMagicalLayers,
  classifyMagicalLayer
} from './magical_rig.js';

test('First live frame is centred and fades into idle without delaying speech or blinking', () => {
  const params = { ParamAngleX: -8, ParamAngleY: 5, ParamBodyAngleZ: 2, ParamEyeBallX: .6,
    ParamBreath: 1, ParamEyeROpen: .4, ParamMouthOpenY: .18 };
  const rest = easeMagicalEntrance(params, 0);
  for (const key of ['ParamAngleX', 'ParamAngleY', 'ParamBodyAngleZ', 'ParamEyeBallX', 'ParamBreeze']) {
    assert.ok(Math.abs(rest[key]) < 1e-6, key);
  }
  assert.equal(rest.ParamBreath, .5);
  assert.equal(rest.ParamMouthOpenY, .18);
  assert.equal(rest.ParamEyeROpen, .4);
  for (const fps of [24, 30, 60, 120]) {
    let last = 0;
    for (let i = 0; i <= fps; i++) {
      const { ParamAngleY } = easeMagicalEntrance(params, i / fps);
      assert.ok(ParamAngleY >= last && ParamAngleY <= 5);
      last = ParamAngleY;
    }
    assert.equal(last, 5);
  }
  assert.equal(easeMagicalEntrance(params, 1), params);
});

test('Both portraits sample their own native coordinates and tolerate a missing preview', () => {
  const pixi = {
    Shader: { from: (_v, _f, uniforms) => ({ uniforms }) },
    Matrix: class { toArray() { return []; } }
  };
  for (const name of ['magical', 'magical_flip']) {
    const url = new URL('../public/assets/live2d/Cool_Homura/' + name + '/rig_spec.json', import.meta.url);
    const { spec } = createMagicalRig(JSON.parse(fs.readFileSync(url, 'utf8')));
    const textures = new Map(spec.layers.map(({ id, box }) =>
      [id, { valid: true, width: box.w, height: box.h }]));
    const { width, height } = spec.canvas;
    const plate = { valid: true, width, height };
    const ink = { valid: true, width: 112, height: 208 };
    if (name === 'magical_flip') textures.set('tuckInk', ink);
    for (const reference of [false, true]) {
      if (reference) textures.set('originalPlate', plate);
      const layers = buildMagicalLayers(pixi, spec, textures);
      const attached = layers.filter(l => l.shader?.uniforms?.uInkEnabled);
      const expected = reference && name === 'magical_flip' ? ['hand_l', 'sidelock_l'] : [];
      assert.deepEqual(attached.map(l => l.role).sort(), expected);
      for (const layer of attached) assert.equal(layer.shader.uniforms.uTuckInk, ink);
      for (const role of ['head_base', 'iris_l', 'upper_lash_r', 'sidelock_l', 'backhair_c',
        'torso_blouse', 'mouth_closed', 'hair_crown', 'bow_l']) {
        const layer = layers.find(l => l.role === role);
        const u = layer.shader.uniforms;
        const { x, y, w, h } = spec.byRole.get(role).box;
        assert.equal(u.uPlate, reference ? plate : layer.texture);
        assert.deepEqual([...u.uPlateSize], reference ? [width, height] : [1, 1]);
        assert.deepEqual([...u.uSource], reference ? [x, y, w, h] : [0, 0, 0, 0]);
      }
    }
  }
});

function makeMockSpec() {
  const layers = [
    { id: 'backhair_c', file: 'backhair_c.png', bbox: [420, 120, 520, 960], z_order: 1 },
    { id: 'backhair_l', file: 'backhair_l.png', bbox: [280, 260, 320, 820], z_order: 2 },
    { id: 'backhair_r', file: 'backhair_r.png', bbox: [760, 260, 360, 820], z_order: 3 },
    { id: 'leg_l', file: 'leg_l.png', bbox: [510, 1020, 180, 1000], z_order: 4 },
    { id: 'leg_r', file: 'leg_r.png', bbox: [670, 1020, 190, 990], z_order: 5 },
    { id: 'skirt', file: 'skirt.png', bbox: [450, 790, 450, 320], z_order: 6 },
    { id: 'arm_l', file: 'arm_l.png', bbox: [400, 480, 170, 650], z_order: 7 },
    { id: 'arm_r', file: 'arm_r.png', bbox: [780, 480, 170, 650], z_order: 8 },
    { id: 'torso_blouse', file: 'torso_blouse.png', bbox: [500, 440, 350, 540], z_order: 9 },
    { id: 'neck', file: 'neck.png', bbox: [626, 355, 100, 95], z_order: 10 },
    { id: 'capelet', file: 'capelet.png', bbox: [490, 390, 380, 190], z_order: 11 },
    { id: 'ribbon_l', file: 'ribbon_l.png', bbox: [560, 435, 115, 220], z_order: 12 },
    { id: 'ribbon_r', file: 'ribbon_r.png', bbox: [675, 435, 115, 220], z_order: 13 },
    { id: 'bow_l', file: 'bow_l.png', bbox: [595, 405, 80, 55], z_order: 14 },
    { id: 'bow_r', file: 'bow_r.png', bbox: [675, 405, 80, 55], z_order: 15 },
    { id: 'bow_knot', file: 'bow_knot.png', bbox: [658, 412, 36, 36], z_order: 16 },
    { id: 'hair_crown', file: 'hair_crown.png', bbox: [500, 20, 350, 220], z_order: 17 },
    { id: 'head_base', file: 'head_base.png', bbox: [565, 130, 220, 250], z_order: 18 },
    { id: 'eye_white_l', file: 'eye_white_l.png', bbox: [576, 232, 68, 36], z_order: 19 },
    { id: 'eye_white_r', file: 'eye_white_r.png', bbox: [710, 232, 68, 36], z_order: 20 },
    { id: 'iris_l', file: 'iris_l.png', bbox: [588, 235, 44, 30], z_order: 21 },
    { id: 'iris_r', file: 'iris_r.png', bbox: [722, 235, 44, 30], z_order: 22 },
    { id: 'upper_lash_l', file: 'upper_lash_l.png', bbox: [572, 224, 76, 20], z_order: 23 },
    { id: 'upper_lash_r', file: 'upper_lash_r.png', bbox: [706, 224, 76, 20], z_order: 24 },
    { id: 'brow_l', file: 'brow_l.png', bbox: [578, 202, 66, 16], z_order: 25 },
    { id: 'brow_r', file: 'brow_r.png', bbox: [710, 202, 66, 16], z_order: 26 },
    { id: 'mouth_closed', file: 'mouth_closed.png', bbox: [652, 308, 48, 20], z_order: 27 },
    { id: 'mouth_open', file: 'mouth_open.png', bbox: [646, 304, 60, 36], z_order: 28 },
    { id: 'headband', file: 'headband.png', bbox: [560, 82, 230, 62], z_order: 29 },
    { id: 'bangs_l', file: 'bangs_l.png', bbox: [555, 120, 95, 155], z_order: 30 },
    { id: 'bangs_r', file: 'bangs_r.png', bbox: [705, 120, 95, 155], z_order: 31 },
    { id: 'bangs_c', file: 'bangs_c.png', bbox: [620, 115, 110, 175], z_order: 32 },
    { id: 'sidelock_l', file: 'sidelock_l.png', bbox: [505, 120, 115, 360], z_order: 33 },
    { id: 'sidelock_r', file: 'sidelock_r.png', bbox: [730, 120, 115, 360], z_order: 34 }
  ];

  return {
    version: 1,
    canvas: { width: 1364, height: 2048 },
    joints: {
      head: [676, 376],
      neck: [676, 420],
      chest: [676, 580],
      waist: [676, 835],
      pelvis: [676, 875],
      bow_knot: [676, 430],
      shoulder_l: [520, 515],
      elbow_l: [490, 735],
      wrist_l: [450, 955],
      hand_l: [442, 1110],
      shoulder_r: [825, 515],
      elbow_r: [855, 735],
      wrist_r: [895, 955],
      hand_r: [905, 1110],
      hip_l: [592, 1070],
      knee_l: [604, 1465],
      ankle_l: [640, 1875],
      toe_l: [640, 2020],
      hip_r: [748, 1070],
      knee_r: [756, 1465],
      ankle_r: [795, 1855],
      toe_r: [795, 2010]
    },
    eyes: {
      left: { cx: 610, cy: 250, rx: 34, ry: 18 },
      right: { cx: 744, cy: 250, rx: 34, ry: 18 }
    },
    mouth: { cx: 676, cy: 318, half_w: 24, max_open_h: 26 },
    layers
  };
}

function buildRuntimeLayers(spec) {
  return spec.layers.map((def) => {
    const grid = createMeshGrid(def.box, def.segments.segsX, def.segments.segsY);
    return {
      id: def.id,
      role: def.role,
      depth: def.depth,
      box: def.box,
      grid,
      meshOut: new Float32Array(grid.vertexCount * 2)
    };
  });
}

test('normalizeRigSpec parses canvas, layers, joints, eyes and mouth cleanly', () => {
  const spec = normalizeRigSpec(makeMockSpec());
  assert.equal(spec.canvas.width, 1364);
  assert.equal(spec.canvas.height, 2048);
  assert.equal(spec.layers.length, 34);
  assert.equal(spec.eyes.left.cx, 610);
  assert.equal(spec.eyes.right.cx, 744);
  assert.equal(spec.mouth.cx, 676);
  assert.equal(classifyMagicalLayer('HairBack_L.png'), 'backhair_l');
  assert.equal(classifyMagicalLayer('SideLock_R'), 'sidelock_r');
  assert.equal(classifyMagicalLayer('EyeWhite_L'), 'eye_white_l');
});

test('Neutral rest pose is exact vertex-for-vertex identity across all 34 layers', () => {
  const rig = createMagicalRig(makeMockSpec());
  const layers = buildRuntimeLayers(rig.spec);
  rig.setPoseOverride({
    freezeIdle: true,
    freezePhysics: true,
    yaw: 0,
    pitch: 0,
    roll: 0,
    bodyX: 0,
    bodyY: 0,
    bodyZ: 0,
    breath: 0.5,
    eyeOpenL: 1,
    eyeOpenR: 1,
    eyeX: 0,
    eyeY: 0,
    mouthOpen: 0,
    mouthForm: 0,
    mouthWidth: 0,
    expression: 'neutral'
  });
  rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);

  for (const layer of layers) {
    rig.deformLayer(layer, layer.meshOut);
    for (let i = 0; i < layer.grid.vertexCount; i++) {
      const dx = Math.abs(layer.meshOut[i * 2] - layer.grid.restX[i]);
      const dy = Math.abs(layer.meshOut[i * 2 + 1] - layer.grid.restY[i]);
      assert.ok(dx < 1e-4 && dy < 1e-4, `Rest mismatch on ${layer.id} v${i}: dx=${dx}, dy=${dy}`);
    }
  }
});

test('Ground-pinned feet have strictly zero slide under extreme body lean & continuous motion', () => {
  const rig = createMagicalRig(makeMockSpec());
  const layers = buildRuntimeLayers(rig.spec);
  const legL = layers.find((l) => l.role === 'leg_l');
  const legR = layers.find((l) => l.role === 'leg_r');

  for (const sign of [-1, 1]) {
    for (let step = 0; step < 30; step++) {
      rig.update(
        {
          ParamBodyAngleX: 12 * sign,
          ParamBodyAngleY: -10 * sign,
          ParamBodyAngleZ: 10 * sign,
          ParamBreath: step % 2 === 0 ? 1 : 0,
          ParamAngleX: 20 * sign
        },
        { elapsedSec: step / 60, expression: 'neutral' },
        1 / 60
      );
      rig.deformLayer(legL, legL.meshOut);
      rig.deformLayer(legR, legR.meshOut);

      // Bottom rows (shoe soles) must have strictly 0 displacement
      for (const leg of [legL, legR]) {
        const lastRowStart = (leg.grid.rows - 1) * leg.grid.cols;
        for (let i = lastRowStart; i < leg.grid.vertexCount; i++) {
          assert.equal(leg.meshOut[i * 2], leg.grid.restX[i]);
          assert.equal(leg.meshOut[i * 2 + 1], leg.grid.restY[i]);
        }
      }
    }
    // Top of legs must actually move with pelvis!
    const topDx = Math.abs(legL.meshOut[0] - legL.grid.restX[0]);
    assert.ok(topDx > 2, `Expected pelvis top to shift, got ${topDx}`);
  }
});

test('True 2.5D head turn produces proper depth parallax ordering (sidelock > face > backhair)', () => {
  const rig = createMagicalRig(makeMockSpec());
  const layers = buildRuntimeLayers(rig.spec);
  rig.setPoseOverride({
    freezeIdle: true,
    freezePhysics: true,
    yaw: 25,
    pitch: 0,
    roll: 0,
    bodyX: 0,
    bodyY: 0,
    bodyZ: 0,
    breath: 0.5
  });
  rig.update({}, { elapsedSec: 0 }, 1 / 60);

  const centerDeltaX = (role) => {
    const l = layers.find((x) => x.role === role);
    rig.deformLayer(l, l.meshOut);
    const mid = Math.floor(l.grid.vertexCount / 2);
    return l.meshOut[mid * 2] - l.grid.restX[mid];
  };

  const dxBack = centerDeltaX('backhair_c');
  const dxHead = centerDeltaX('head_base');
  const dxBangs = centerDeltaX('bangs_c');
  const dxSide = centerDeltaX('sidelock_l');

  assert.ok(dxBack < dxHead, `Expected backhair (${dxBack}) behind head (${dxHead})`);
  assert.ok(dxBangs > dxHead, `Expected bangs (${dxBangs}) ahead of head (${dxHead})`);
  assert.ok(dxSide >= dxBangs, `Expected sidelock (${dxSide}) >= bangs (${dxBangs})`);
});

test('Multi-joint arm chain deforms smoothly across shoulder-elbow-wrist without kinks', () => {
  const rig = createMagicalRig(makeMockSpec());
  const layers = buildRuntimeLayers(rig.spec);
  const armL = layers.find((l) => l.role === 'arm_l');

  rig.setPoseOverride({
    freezeIdle: true,
    freezePhysics: true,
    armSwingL: 1.2,
    breath: 1.0,
    bodyZ: 6
  });
  rig.update({}, { elapsedSec: 0 }, 1 / 60);
  rig.deformLayer(armL, armL.meshOut);

  // Check column-wise vertical continuity along center column (no sudden vertex jumps)
  const col = Math.floor(armL.grid.cols / 2);
  const stepRestY = armL.box.h / armL.grid.segsY;
  for (let r = 1; r < armL.grid.rows; r++) {
    const i0 = (r - 1) * armL.grid.cols + col;
    const i1 = r * armL.grid.cols + col;
    const segLen = Math.hypot(
      armL.meshOut[i1 * 2] - armL.meshOut[i0 * 2],
      armL.meshOut[i1 * 2 + 1] - armL.meshOut[i0 * 2 + 1]
    );
    assert.ok(
      segLen > stepRestY * 0.7 && segLen < stepRestY * 1.35,
      `Arm kink/stretch detected at row ${r}: segLen=${segLen}, rest=${stepRestY}`
    );
  }
});

test('Eyelid curves & upper lash mesh descend smoothly from open -> half-lid -> closed at ~18%', () => {
  const openC = computeEyelidCurves(1.0, 0, 0);
  const halfC = computeEyelidCurves(0.5, 0, 0);
  const shutC = computeEyelidCurves(0.0, 0, 0);

  assert.ok(openC.aperture > 1.8);
  assert.ok(halfC.lidTop > openC.lidTop && halfC.lidTop < shutC.lidTop);
  assert.ok(shutC.aperture < 1e-6);
  // Closed lash line sits near 19% from bottom (normalized y around +0.60..+0.80) and clip sits at/below lash
  assert.ok(shutC.lashTop > 0.60 && shutC.lashTop < 0.80);
  assert.ok(shutC.lidTop >= shutC.lashTop);

  // Verify upper_lash mesh tracks eyelid descent monotonically
  const rig = createMagicalRig(makeMockSpec());
  const layers = buildRuntimeLayers(rig.spec);
  const lashL = layers.find((l) => l.role === 'upper_lash_l');
  const mid = Math.floor(lashL.grid.vertexCount / 2);

  const sampleLashY = (open) => {
    rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, eyeOpenL: open, eyeOpenR: open });
    rig.update({}, { elapsedSec: 0 }, 1 / 60);
    rig.deformLayer(lashL, lashL.meshOut);
    return lashL.meshOut[mid * 2 + 1];
  };

  const y1 = sampleLashY(1.0);
  const y05 = sampleLashY(0.5);
  const y0 = sampleLashY(0.0);
  assert.ok(y05 > y1 + 8, `Expected half-lid lash descent: ${y1} -> ${y05}`);
  assert.ok(y0 > y05 + 8, `Expected full-blink lash descent: ${y05} -> ${y0}`);

  // Iris gaze offset stays bounded inside sclera radii
  const eyeMetrics = { rx: 34, ry: 18 };
  const offMax = computeIrisOffset(5, -5, eyeMetrics);
  assert.ok(Math.abs(offMax.dx) < eyeMetrics.rx);
  assert.ok(Math.abs(offMax.dy) < eyeMetrics.ry);
});

test('All 7 expressions are defined, distinct, and produce nuanced brow/eye/mouth states', () => {
  const signatures = new Set();
  for (const name of EXPRESSION_NAMES) {
    assert.ok(MAGICAL_EXPRESSION_PRESETS[name], `Missing preset for ${name}`);
    const fs = createFaceState();
    updateFaceState(fs, { expression: name, eyeOpenL: MAGICAL_EXPRESSION_PRESETS[name].eyeOpenScale, eyeOpenR: MAGICAL_EXPRESSION_PRESETS[name].eyeOpenScale, eyeX: MAGICAL_EXPRESSION_PRESETS[name].gazeBiasX, eyeY: MAGICAL_EXPRESSION_PRESETS[name].gazeBiasY, mouthForm: MAGICAL_EXPRESSION_PRESETS[name].mouthForm }, 0, true);
    const browInner = computeBrowOffset(fs, -1, 1.0, 1);
    const browOuter = computeBrowOffset(fs, -1, 0.0, 1);
    const sig = [
      fs.eyeOpenScale.toFixed(2),
      fs.mouthFormBias.toFixed(2),
      browInner.dy.toFixed(2),
      browOuter.dy.toFixed(2),
      fs.gazeBiasX.toFixed(2)
    ].join('|');
    signatures.add(sig);
  }
  assert.equal(signatures.size, EXPRESSION_NAMES.length, 'All 7 expressions must have distinct facial signatures');
});

test('6-Viseme mouth engine produces clean, pairwise-distinct anime silhouettes', () => {
  const sil = computeVisemeShape(VISEME_PRESETS.sil.open, VISEME_PRESETS.sil.form, VISEME_PRESETS.sil.width);
  assert.equal(sil.closedAlpha, 1);
  assert.equal(sil.openAlpha, 0);

  const vowels = ['A', 'I', 'U', 'E', 'O'];
  const shapes = vowels.map((v) => {
    const p = VISEME_PRESETS[v];
    return { v, s: computeVisemeShape(p.open, p.form, p.width) };
  });

  // Check pairwise distinctness
  for (let i = 0; i < shapes.length; i++) {
    assert.ok(shapes[i].s.openAlpha > 0.9, `Expected vowel ${shapes[i].v} to be open`);
    for (let j = i + 1; j < shapes.length; j++) {
      const a = shapes[i].s;
      const b = shapes[j].s;
      const dist =
        Math.abs(a.widthScale - b.widthScale) +
        Math.abs(a.heightScale - b.heightScale) +
        Math.abs(a.cornerLift - b.cornerLift) * 0.2;
      assert.ok(dist > 0.14, `Vowels ${shapes[i].v} and ${shapes[j].v} too similar (dist=${dist})`);
    }
  }
});

test('Spring-damper hair/ribbon/skirt physics are framerate-independent and NaN-proof', () => {
  const probe = (hz) => {
    const rig = createMagicalRig(makeMockSpec());
    const layers = buildRuntimeLayers(rig.spec);
    const back = layers.find((l) => l.role === 'backhair_l');
    const bottomIdx = back.grid.vertexCount - 1;
    for (let i = 0; i < Math.round(hz * 0.5); i++) {
      rig.update(
        { ParamAngleX: 20, ParamAngleZ: 10, ParamBodyAngleX: 6, ParamBreath: 0.7 },
        { elapsedSec: i / hz, expression: 'neutral' },
        1 / hz
      );
    }
    rig.deformLayer(back, back.meshOut);
    return back.meshOut[bottomIdx * 2] - back.grid.restX[bottomIdx];
  };

  const d30 = probe(30);
  const d60 = probe(60);
  assert.ok(Math.abs(d30) > 2, `Expected visible backhair spring sway, got ${d30}`);
  assert.ok(Math.abs(d30 - d60) < 2.0, `Expected framerate independence: 30Hz=${d30}, 60Hz=${d60}`);

  // Extreme / NaN / Infinity safety check across every single layer
  const rig = createMagicalRig(makeMockSpec());
  const layers = buildRuntimeLayers(rig.spec);
  rig.update(
    {
      ParamAngleX: NaN,
      ParamAngleY: Infinity,
      ParamAngleZ: -Infinity,
      ParamBodyAngleX: 999,
      ParamBodyAngleY: -999,
      ParamBodyAngleZ: NaN,
      ParamBreath: NaN,
      ParamEyeLOpen: NaN,
      ParamEyeROpen: Infinity,
      ParamMouthOpenY: 10
    },
    { elapsedSec: NaN, expression: 'unknown_expr' },
    NaN
  );
  for (const l of layers) {
    rig.deformLayer(l, l.meshOut);
    for (let k = 0; k < l.meshOut.length; k++) {
      assert.ok(Number.isFinite(l.meshOut[k]), `Non-finite vertex in ${l.id}[${k}]`);
    }
  }
});

test('magicalLayout fits fullbody silhouette and frames halfbody portrait across viewports', () => {
  const spec = normalizeRigSpec(makeMockSpec());
  for (const [w, h] of [[360, 640], [740, 740], [1380, 860], [1920, 1080]]) {
    const full = magicalLayout(w, h, false, spec);
    const half = magicalLayout(w, h, true, spec);

    const topY = (spec.bounds.minY - full.pivotY) * full.scale + full.posY;
    const botY = (spec.bounds.maxY - full.pivotY) * full.scale + full.posY;
    const leftX = (spec.bounds.minX - full.pivotX) * full.scale + full.posX;
    const rightX = (spec.bounds.maxX - full.pivotX) * full.scale + full.posX;

    assert.ok(topY >= 0 && botY <= h, `Fullbody vertical overflow on ${w}x${h}: [${topY}, ${botY}]`);
    assert.ok(leftX >= 0 && rightX <= w, `Fullbody horizontal overflow on ${w}x${h}: [${leftX}, ${rightX}]`);
    assert.ok(half.scale > full.scale * 1.4, `Halfbody should zoom in nicely vs fullbody on ${w}x${h}`);
  }
});

test('getMetrics reports structured rig telemetry and pose override toggles cleanly', () => {
  const rig = createMagicalRig(makeMockSpec());
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, yaw: -25, expression: 'resolve' });
  rig.update({}, { elapsedSec: 0 }, 1 / 60);
  const m = rig.getMetrics();
  assert.equal(m.headPose.yaw, -25);
  assert.equal(m.faceState.expression, 'resolve');
  assert.equal(m.layerCount, 34);
  assert.equal(m.footDrift.maxDriftPx, 0);

  rig.clearPoseOverride();
  rig.update({ ParamAngleX: 5 }, { elapsedSec: 0.1, expression: 'neutral' }, 1 / 60);
  const m2 = rig.getMetrics();
  assert.equal(m2.headPose.yaw, 5);
});

test('Real rig_spec.json: all 34 PNGs exist, rest pose is exact identity, eye sockets lock, feet stay pinned', () => {
  const __dir = path.dirname(fileURLToPath(import.meta.url));
  const magicalDir = path.resolve(__dir, '../public/assets/live2d/Cool_Homura/magical');
  const specPath = path.join(magicalDir, 'rig_spec.json');
  const rawSpec = JSON.parse(fs.readFileSync(specPath, 'utf8'));

  const rig = createMagicalRig(rawSpec);
  assert.equal(rig.spec.layers.length, 35);
  assert.equal(rig.spec.version, 6);
  assert.ok(rig.spec.byRole.get('head_hair_back'), 'Expected v3+ head_hair_back inner-temple backing layer');
  const hb = rig.spec.byRole.get('headband');
  const bc = rig.spec.byRole.get('bangs_c');
  const sl = rig.spec.byRole.get('sidelock_l');
  assert.ok(hb.zOrder > bc.zOrder && hb.zOrder < sl.zOrder, `Expected headband z (${hb.zOrder}) between bangs (${bc.zOrder}) and sidelock (${sl.zOrder})`);
  assert.equal(rig.spec.canvas.width, 1364);
  assert.equal(rig.spec.canvas.height, 2048);

  // Every declared layer PNG + preview_full.png must exist on disk
  for (const def of rig.spec.layers) {
    assert.ok(fs.existsSync(path.join(magicalDir, def.file)), `Missing layer PNG: ${def.file}`);
  }
  assert.ok(fs.existsSync(path.join(magicalDir, 'preview_full.png')), 'Missing preview_full.png');

  // Verify exact face_metrics & bones binding
  assert.equal(rig.spec.eyes.left.cx, 614);
  assert.equal(rig.spec.eyes.right.cx, 739);
  assert.equal(rig.spec.mouth.cx, 669);
  assert.equal(rig.spec.joints.headPivot.x, 678);
  assert.equal(rig.spec.joints.headPivot.y, 348);

  // Shared eye-socket depth lock prevents sclera/iris/lash separation on yaw turns
  const ewDepth = rig.spec.byRole.get('eye_white_l').depth;
  const irDepth = rig.spec.byRole.get('iris_l').depth;
  const laDepth = rig.spec.byRole.get('upper_lash_l').depth;
  assert.equal(ewDepth, irDepth);
  assert.equal(irDepth, laDepth);

  // Exact rest identity across all 34 real layers
  const layers = buildRuntimeLayers(rig.spec);
  rig.setPoseOverride({
    freezeIdle: true,
    freezePhysics: true,
    yaw: 0, pitch: 0, roll: 0,
    bodyX: 0, bodyY: 0, bodyZ: 0,
    breath: 0.5,
    eyeOpenL: 1, eyeOpenR: 1,
    eyeX: 0, eyeY: 0,
    mouthOpen: 0, mouthForm: 0, mouthWidth: 0,
    expression: 'neutral'
  });
  rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);
  for (const layer of layers) {
    rig.deformLayer(layer, layer.meshOut);
    for (let i = 0; i < layer.grid.vertexCount; i++) {
      const dx = Math.abs(layer.meshOut[i * 2] - layer.grid.restX[i]);
      const dy = Math.abs(layer.meshOut[i * 2 + 1] - layer.grid.restY[i]);
      assert.ok(dx < 1e-4 && dy < 1e-4, `Real rest mismatch on ${layer.id}: dx=${dx}, dy=${dy}`);
    }
  }

  // Stress test ±25° yaw, ±18° pitch, ±15° roll, extreme body lean -> finite & zero shoe drift
  rig.setPoseOverride({
    freezeIdle: true,
    freezePhysics: false,
    yaw: -25, pitch: 18, roll: 15,
    bodyX: 10, bodyY: -8, bodyZ: 8,
    breath: 1.0,
    eyeOpenL: 0.5, eyeOpenR: 0.5,
    eyeX: -0.9, eyeY: 0.6,
    mouthOpen: 0.82, mouthForm: 0.06, mouthWidth: 0
  });
  for (let s = 0; s < 20; s++) {
    rig.update({}, { elapsedSec: s / 60, expression: 'serious' }, 1 / 60);
  }
  for (const layer of layers) {
    rig.deformLayer(layer, layer.meshOut);
    for (let k = 0; k < layer.meshOut.length; k++) {
      assert.ok(Number.isFinite(layer.meshOut[k]), `Non-finite vertex in real ${layer.id}[${k}]`);
    }
  }
  assert.equal(rig.getMetrics().footDrift.maxDriftPx, 0);
});

test('v2 P0: sidelock/bangs v=0 roots lock to hair_crown and upper backhair_c never pops out at ±25° yaw / -18° pitch', () => {
  const rig = createMagicalRig(makeMockSpec());
  const layers = buildRuntimeLayers(rig.spec);
  const crown = layers.find((l) => l.role === 'hair_crown');
  const sideL = layers.find((l) => l.role === 'sidelock_l');
  const bangsC = layers.find((l) => l.role === 'bangs_c');
  const backC = layers.find((l) => l.role === 'backhair_c');

  for (const pose of [
    { yaw: -25, pitch: 0 },
    { yaw: 25, pitch: 0 },
    { yaw: 0, pitch: -18 }
  ]) {
    rig.setPoseOverride({
      freezeIdle: true,
      freezePhysics: true,
      yaw: pose.yaw,
      pitch: pose.pitch,
      roll: 0,
      bodyX: 0,
      bodyY: 0,
      bodyZ: 0,
      breath: 0.5
    });
    rig.update({}, { elapsedSec: 0 }, 1 / 60);
    rig.deformLayer(crown, crown.meshOut);
    rig.deformLayer(sideL, sideL.meshOut);
    rig.deformLayer(bangsC, bangsC.meshOut);
    rig.deformLayer(backC, backC.meshOut);

    // Evaluate exact shared seam points (same (x, y) in both layers!) to verify 0.0px mathematical weld!
    const evalRoleAt = (role, x, y, box) => {
      const probe = {
        id: role,
        role,
        depth: rig.spec.byRole.get(role).depth,
        box,
        grid: { vertexCount: 1, restX: new Float64Array([x]), restY: new Float64Array([y]), u: new Float64Array([0.5]), v: new Float64Array([0]) },
        meshOut: new Float32Array(2)
      };
      rig.deformLayer(probe, probe.meshOut);
      return [probe.meshOut[0], probe.meshOut[1]];
    };

    const crownTemple = evalRoleAt('hair_crown', 560, 120, crown.box);
    const sideTemple = evalRoleAt('sidelock_l', 560, 120, sideL.box);
    const crownBangs = evalRoleAt('hair_crown', 675, 115, crown.box);
    const bangsRoot = evalRoleAt('bangs_c', 675, 115, bangsC.box);
    const crownBack = evalRoleAt('hair_crown', 675, 120, crown.box);
    const backTop = evalRoleAt('backhair_c', 675, 120, backC.box);

    // Top roots of sidelock, bangs & upper backhair are mathematically welded (< 0.1px) to hair_crown!
    assert.ok(
      Math.hypot(sideTemple[0] - crownTemple[0], sideTemple[1] - crownTemple[1]) < 0.1,
      `Sidelock top root slipped from crown at yaw=${pose.yaw}, pitch=${pose.pitch}: side=${sideTemple} crown=${crownTemple}`
    );
    assert.ok(
      Math.hypot(bangsRoot[0] - crownBangs[0], bangsRoot[1] - crownBangs[1]) < 0.1,
      `Bangs top root slipped from crown at yaw=${pose.yaw}, pitch=${pose.pitch}: bangs=${bangsRoot} crown=${crownBangs}`
    );
    assert.ok(
      Math.hypot(backTop[0] - crownBack[0], backTop[1] - crownBack[1]) < 0.1,
      `Backhair top popped out from crown at yaw=${pose.yaw}, pitch=${pose.pitch}: back=${backTop} crown=${crownBack}`
    );
  }
});

test('v2 P0/P1: eyelid clip sits cleanly below descending lash, brow-over-bangs activates only on expressive poses', () => {
  // Half-lid clip padding keeps sclera strictly beneath dark lash bar
  const halfC = computeEyelidCurves(0.5, 0, 0, 0.62, 0);
  assert.ok(halfC.lidTop > halfC.lashTop, `Expected clip lidTop (${halfC.lidTop}) > lashTop (${halfC.lashTop}) to prevent sclera peek`);

  // Expression lidTilt tilts serious vs uneasy oppositely
  const seriousInner = computeEyelidCurves(0.78, 0, -1, 0.62, MAGICAL_EXPRESSION_PRESETS.serious.lidTilt);
  const uneasyInner = computeEyelidCurves(0.74, 0, -1, 0.62, MAGICAL_EXPRESSION_PRESETS.uneasy.lidTilt);
  assert.ok(seriousInner.lashTop > uneasyInner.lashTop, 'Serious inner lid should dip lower than uneasy inner lid');

  // Translucent brow-over-bangs shader alpha: 0 at neutral rest, >= 0.5 on expressive poses
  const rig = createMagicalRig(makeMockSpec());
  const mockOverLayer = {
    id: 'brow_l_over',
    role: 'brow_l',
    display: { shader: { uniforms: { uAlpha: 0 } } }
  };

  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, expression: 'neutral' });
  rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);
  rig.syncLayerShader(mockOverLayer);
  assert.equal(mockOverLayer.display.shader.uniforms.uAlpha, 0);

  for (const expr of ['serious', 'soft', 'uneasy', 'resolve']) {
    rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, expression: expr });
    rig.update({}, { elapsedSec: 0, expression: expr }, 1 / 60);
    rig.syncLayerShader(mockOverLayer);
    assert.ok(
      mockOverLayer.display.shader.uniforms.uAlpha >= 0.5,
      `Expected brow-over-bangs alpha >= 0.5 for ${expr}, got ${mockOverLayer.display.shader.uniforms.uAlpha}`
    );
  }
});

test('v3 P1/P2: head_hair_back binds to head bone, outward arm swing curls forearm inward, iris shimmer is 0 at rest', () => {
  assert.equal(classifyMagicalLayer('head_hair_back'), 'head_hair_back');

  const spec = makeMockSpec();
  spec.layers.push({ id: 'head_hair_back', file: 'head_hair_back.png', bbox: [575, 170, 205, 145], z_order: 17.5, depth: 0.04 });
  const rig = createMagicalRig(spec);
  const layers = buildRuntimeLayers(rig.spec);
  const innerBack = layers.find((l) => l.role === 'head_hair_back');
  assert.ok(innerBack);

  // Rest pose identity for head_hair_back
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, yaw: 0, pitch: 0, roll: 0, breath: 0.5 });
  rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);
  rig.deformLayer(innerBack, innerBack.meshOut);
  assert.ok(Math.abs(innerBack.meshOut[0] - innerBack.grid.restX[0]) < 1e-4);

  // Iris shimmer strictly 0 at frozen rest, > 0 during live breeze
  const mockIris = { id: 'iris_l', role: 'iris_l', display: { shader: { uniforms: { uEyeState: new Float32Array(4), uLidTilt: 0, uShimmer: 0 } } } };
  rig.syncLayerShader(mockIris);
  assert.equal(mockIris.display.shader.uniforms.uShimmer, 0);

  rig.clearPoseOverride();
  rig.update({}, { elapsedSec: 0.5, expression: 'neutral' }, 1 / 60);
  rig.syncLayerShader(mockIris);
  assert.ok(mockIris.display.shader.uniforms.uShimmer > 0, 'Expected subtle live iris shimmer > 0');

  // Outward arm gesture curls forearm gently inward (feminine natural flexion)
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, armSwingL: 1.0, armSwingR: -1.0, breath: 0.5 });
  rig.update({}, { elapsedSec: 0 }, 1 / 60);
  const { armL, armR } = rig.state.bones;
  assert.ok(armL.upper.rot > 0.05, `Expected left upper arm outward (+rot), got ${armL.upper.rot}`);
  assert.ok(armL.forearm.rot < armL.upper.rot, `Expected left forearm inward curl (< upper), got forearm=${armL.forearm.rot} upper=${armL.upper.rot}`);
  assert.ok(armR.upper.rot < -0.05, `Expected right upper arm outward (-rot), got ${armR.upper.rot}`);
  assert.ok(armR.forearm.rot > armR.upper.rot, `Expected right forearm inward curl (> upper), got forearm=${armR.forearm.rot} upper=${armR.upper.rot}`);
});

test('v4 P1/P2: complementary brow fade, gaze-coupled upper lid, and skirt/V-hem cloth ripple', () => {
  const rig = createMagicalRig(makeMockSpec());
  const layers = buildRuntimeLayers(rig.spec);

  // 1) Complementary brow alpha balancing
  const mockUnder = { id: 'brow_l', role: 'brow_l', display: { shader: { uniforms: { uAlpha: 1 } } } };
  const mockOver = { id: 'brow_l_over', role: 'brow_l', display: { shader: { uniforms: { uAlpha: 0 } } } };

  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, expression: 'neutral' });
  rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);
  rig.syncLayerShader(mockUnder);
  rig.syncLayerShader(mockOver);
  assert.equal(mockUnder.display.shader.uniforms.uAlpha, 1);
  assert.equal(mockOver.display.shader.uniforms.uAlpha, 0);

  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, expression: 'uneasy' });
  rig.update({}, { elapsedSec: 0, expression: 'uneasy' }, 1 / 60);
  rig.syncLayerShader(mockUnder);
  rig.syncLayerShader(mockOver);
  assert.ok(mockOver.display.shader.uniforms.uAlpha >= 0.5);
  assert.ok(mockUnder.display.shader.uniforms.uAlpha < 0.7, 'Expected underlying brow to fade complementarily');

  // 2) Vertical gaze-coupled upper eyelid (zero at neutral, lowers ~8-14% on downward gaze, preserves 0.0 blink)
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, pitch: 0, eyeY: 0, eyeOpenL: 1, eyeOpenR: 1 });
  rig.update({}, { elapsedSec: 0 }, 1 / 60);
  assert.equal(rig.state.effectiveEyeOpenL, 1);

  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, pitch: -18, eyeY: -0.55, eyeOpenL: 1, eyeOpenR: 1 });
  rig.update({}, { elapsedSec: 0 }, 1 / 60);
  assert.ok(rig.state.effectiveEyeOpenL < 0.90 && rig.state.effectiveEyeOpenL > 0.80, `Expected gaze-coupled lid ~0.86, got ${rig.state.effectiveEyeOpenL}`);

  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, pitch: 18, eyeY: 0.6, eyeOpenL: 0, eyeOpenR: 0 });
  rig.update({}, { elapsedSec: 0 }, 1 / 60);
  assert.equal(rig.state.effectiveEyeOpenL, 0, 'Full blink must stay strictly 0 even when looking up');

  // 3) Secondary pleated skirt hem ripple & twin V-hem tip micro-lag
  const skirt = layers.find((l) => l.role === 'skirt');
  const blouse = layers.find((l) => l.role === 'torso_blouse');
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, skirtSway: 1.0, bodyX: 8, bodyZ: 5, breath: 0.5 });
  rig.update({}, { elapsedSec: 0.4 }, 1 / 60);
  rig.deformLayer(skirt, skirt.meshOut);
  rig.deformLayer(blouse, blouse.meshOut);

  const hemRow = (skirt.grid.rows - 1) * skirt.grid.cols;
  const skirtBotDx = Math.abs(skirt.meshOut[hemRow * 2] - skirt.grid.restX[hemRow]);
  const blouseBotIdx = (blouse.grid.rows - 1) * blouse.grid.cols;
  const blouseTipDx = Math.abs(blouse.meshOut[blouseBotIdx * 2] - blouse.grid.restX[blouseBotIdx]);
  assert.ok(skirtBotDx > 8, `Expected skirt hem sway/ripple, got ${skirtBotDx}`);
  assert.ok(blouseTipDx > 4, `Expected blouse V-hem tip micro-lag, got ${blouseTipDx}`);
});

test('v5 P2: hair sheen (0 at rest, glides on turn), organic capelet/bow breathing, and all 10 controller gestures', () => {
  const rig = createMagicalRig(makeMockSpec());
  const layers = buildRuntimeLayers(rig.spec);

  // 1) Hair sheen strictly 0 at neutral rest, > 0.5 on ±25° yaw turn
  const mockCrown = { id: 'hair_crown', role: 'hair_crown', display: { shader: { uniforms: { uSheenState: new Float32Array(4) } } } };
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, yaw: 0, pitch: 0, breath: 0.5 });
  rig.update({}, { elapsedSec: 0 }, 1 / 60);
  rig.syncLayerShader(mockCrown);
  assert.equal(mockCrown.display.shader.uniforms.uSheenState[2], 0);

  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, yaw: 25, pitch: 0, breath: 0.5 });
  rig.update({}, { elapsedSec: 0 }, 1 / 60);
  rig.syncLayerShader(mockCrown);
  assert.ok(mockCrown.display.shader.uniforms.uSheenState[2] > 0.7);
  assert.equal(mockCrown.display.shader.uniforms.uSheenState[0], 1);

  // 2) Organic chest-breathing on capelet & bow (lifts on breath=1.0, 0 on breath=0.5)
  const capelet = layers.find((l) => l.role === 'capelet');
  const bowL = layers.find((l) => l.role === 'bow_l');
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, breath: 1.0 });
  rig.update({}, { elapsedSec: 0 }, 1 / 60);
  rig.deformLayer(capelet, capelet.meshOut);
  rig.deformLayer(bowL, bowL.meshOut);
  assert.ok(capelet.meshOut[1] < capelet.grid.restY[0] - 3, 'Expected capelet chest inhale lift');
  assert.ok(bowL.meshOut[1] < bowL.grid.restY[0] - 3, 'Expected bow chest inhale lift');

  // 3) All 10 controller.js gestures drive rig smoothly with zero NaN and strong hair_toss / sigh signature
  rig.clearPoseOverride();
  let hairTossBackPeak = 0;
  let sighShoulderDropPeak = 0;
  for (const gName of GESTURE_NAMES) {
    const ctrl = createController();
    ctrl.triggerGesture(gName, { intensity: 0.9 });
    for (let step = 1; step <= 35; step++) {
      const p = ctrl.update(1000 / 30, step / 30);
      rig.update(p, ctrl.state, 1 / 30);
      if (gName === 'hair_toss') {
        hairTossBackPeak = Math.max(hairTossBackPeak, Math.abs(rig.springs.backhairL_tip.x));
      }
      if (gName === 'sigh') {
        sighShoulderDropPeak = Math.max(sighShoulderDropPeak, rig.state.sighEnv || 0);
      }
    }
    for (const l of layers) {
      rig.deformLayer(l, l.meshOut);
      for (let k = 0; k < l.meshOut.length; k++) {
        assert.ok(Number.isFinite(l.meshOut[k]), `Non-finite vertex during gesture ${gName} on ${l.id}`);
      }
    }
  }
  assert.ok(hairTossBackPeak > 0.12, `Expected strong hair_toss backhair impulse, got ${hairTossBackPeak}`);
  assert.ok(sighShoulderDropPeak > 0.5, `Expected sigh envelope > 0.5, got ${sighShoulderDropPeak}`);
});

test('v6 P2: sigh eyelid droop (<=0.72), glance side-eye dart (>=0.35), mobile 390x844 framing, eye-leads-head pointer tracking', () => {
  const rig = createMagicalRig(makeMockSpec());

  // 1) sigh gesture produces graceful ~30%+ eyelid droop (minEyeOpen <= 0.72)
  const ctrlSigh = createController();
  ctrlSigh.triggerGesture('sigh', { intensity: 0.9 });
  let minSighEyeOpen = 1;
  for (let i = 1; i <= 60; i++) {
    const p = ctrlSigh.update(1000 / 30, i / 30);
    rig.update(Object.assign({}, p, { ParamEyeLOpen: p.eyeOpenFactor, ParamEyeROpen: p.eyeOpenFactor }), ctrlSigh.state, 1 / 30);
    minSighEyeOpen = Math.min(minSighEyeOpen, rig.getMetrics().faceState.eyeOpenL);
  }
  assert.ok(minSighEyeOpen <= 0.72, `Expected sigh minEyeOpen <= 0.72, got ${minSighEyeOpen}`);

  // 2) glance gesture produces unmistakable Cool-Homura side-eye dart (maxAbsGazeX >= 0.35, yaw >= 4°)
  const ctrlGlance = createController();
  ctrlGlance.triggerGesture('glance', { intensity: 0.9 });
  let maxGlanceGazeX = 0;
  let maxGlanceYaw = 0;
  for (let i = 1; i <= 45; i++) {
    const p = ctrlGlance.update(1000 / 30, i / 30);
    rig.update(p, ctrlGlance.state, 1 / 30);
    const m = rig.getMetrics();
    maxGlanceGazeX = Math.max(maxGlanceGazeX, Math.abs(m.faceState.gazeX));
    maxGlanceYaw = Math.max(maxGlanceYaw, Math.abs(m.headPose.yaw));
  }
  assert.ok(maxGlanceGazeX >= 0.35, `Expected glance maxAbsGazeX >= 0.35, got ${maxGlanceGazeX}`);
  assert.ok(maxGlanceYaw >= 4.0, `Expected glance maxAbsYaw >= 4.0, got ${maxGlanceYaw}`);

  // 3) Mobile portrait 390x844 framing (generous headroom & feet margin on fullbody, clear bust zoom on halfbody)
  const spec = rig.spec;
  const mobFull = magicalLayout(390, 844, false, spec);
  const mobHalf = magicalLayout(390, 844, true, spec);
  const topY = (spec.bounds.minY - mobFull.pivotY) * mobFull.scale + mobFull.posY;
  const botY = (spec.bounds.maxY - mobFull.pivotY) * mobFull.scale + mobFull.posY;
  assert.ok(topY >= 12 && botY <= 832, `Mobile fullbody margins too tight: [${topY}, ${botY}]`);
  assert.ok(mobHalf.scale > mobFull.scale * 1.15, `Mobile halfbody should zoom bust cleanly: half=${mobHalf.scale} full=${mobFull.scale}`);

  // 4) Pointer tracking eye-leads-head responsiveness
  const ctrlPtr = createController();
  ctrlPtr.setPointer(0.9, -0.3, true);
  const pEarly = ctrlPtr.update(60, 0.06);
  rig.update(pEarly, ctrlPtr.state, 0.06);
  const mEarly = rig.getMetrics();
  assert.ok(Math.abs(mEarly.faceState.gazeX) > Math.abs(mEarly.headPose.yaw) / 12, 'Eyes should lead head on pointer sweep');
});

test('v7: audio-reactive speech micro-cadence (0 at silent rest, subtle non-zero during active TTS mouthOpen) & deterministic gesture clock', () => {
  const rig = createMagicalRig(makeMockSpec());

  // Silent rest -> strictly 0 speechEnergy and 0 cadence
  rig.update({ ParamMouthOpenY: 0 }, { elapsedSec: 0.5, expression: 'neutral' }, 1 / 30);
  assert.equal(rig.getMetrics().faceState.speechEnergy, 0);

  // Active voice TTS lip-sync (mouthOpen = 0.65) -> smooth speechEnergy > 0.7 and subtle 0.3..1.2° pitch/roll cadence
  let maxSpeechPitch = 0;
  let maxSpeechRoll = 0;
  for (let i = 1; i <= 24; i++) {
    rig.update({ ParamMouthOpenY: 0.65 }, { elapsedSec: i / 30, expression: 'neutral' }, 1 / 30);
    const m = rig.getMetrics();
    maxSpeechPitch = Math.max(maxSpeechPitch, Math.abs(m.headPose.pitch));
    maxSpeechRoll = Math.max(maxSpeechRoll, Math.abs(m.headPose.roll));
  }
  assert.ok(rig.getMetrics().faceState.speechEnergy > 0.7, 'Expected speechEnergy > 0.7 while speaking');
  assert.ok(maxSpeechPitch > 0.3 && maxSpeechPitch < 1.5, `Expected restrained speech pitch cadence, got ${maxSpeechPitch}`);
  assert.ok(maxSpeechRoll > 0.15 && maxSpeechRoll < 1.0, `Expected restrained speech roll cadence, got ${maxSpeechRoll}`);

  // Frozen rest override immediately zeroes speechEnergy even if mouthOpen > 0
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, mouthOpen: 0.82, yaw: 0, pitch: 0, roll: 0 });
  rig.update({}, { elapsedSec: 1.0 }, 1 / 30);
  assert.equal(rig.getMetrics().faceState.speechEnergy, 0);
  assert.equal(rig.getMetrics().headPose.pitch, 0);

  // Deterministic gesture clock after reset(): controller.reset() + monotonic dt never expires gestures prematurely
  rig.clearPoseOverride();
  const ctrl = createController();
  ctrl.update(5000, 5.0);
  ctrl.reset();
  ctrl.triggerGesture('sigh', { intensity: 0.9 });
  let minOpen = 1;
  for (let i = 1; i <= 50; i++) {
    const tNext = ctrl.state.elapsedSec + 1 / 30;
    const p = ctrl.update(1000 / 30, tNext);
    rig.update(Object.assign({}, p, { ParamEyeLOpen: p.eyeOpenFactor, ParamEyeROpen: p.eyeOpenFactor }), ctrl.state, 1 / 30);
    minOpen = Math.min(minOpen, rig.getMetrics().faceState.eyeOpenL);
  }
  assert.ok(minOpen <= 0.72, `Expected deterministic post-reset sigh droop <= 0.72, got ${minOpen}`);
});

test('Real magical_flip/rig_spec.json: 37 layers, raised hair-tuck 2-bone IK continuity, exact rest identity & sweeping wind hair', () => {
  const __dir = path.dirname(fileURLToPath(import.meta.url));
  const flipDir = path.resolve(__dir, '../public/assets/live2d/Cool_Homura/magical_flip');
  const specPath = path.join(flipDir, 'rig_spec.json');
  const rawSpec = JSON.parse(fs.readFileSync(specPath, 'utf8'));

  const rig = createMagicalRig(rawSpec);
  assert.equal(rig.spec.layers.length, 37);
  assert.equal(rig.spec.armLMode, 'raised_hair_tuck');
  assert.equal(rig.spec.canvas.width, 1200);
  assert.equal(rig.spec.canvas.height, 1800);

  for (const def of rig.spec.layers) {
    assert.ok(fs.existsSync(path.join(flipDir, def.file)), `Missing flip layer PNG: ${def.file}`);
  }
  assert.ok(fs.existsSync(path.join(flipDir, 'preview_full.png')), 'Missing flip preview_full.png');

  const layers = buildRuntimeLayers(rig.spec);

  // 1) Exact 0.000px identity at frozen neutral rest across all 37 layers
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, yaw: 0, pitch: 0, roll: 0, breath: 0.5, breeze: 0 });
  rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);
  for (const l of layers) {
    rig.deformLayer(l, l.meshOut);
    for (let i = 0; i < l.grid.vertexCount; i++) {
      const dx = Math.abs(l.meshOut[i * 2] - l.grid.restX[i]);
      const dy = Math.abs(l.meshOut[i * 2 + 1] - l.grid.restY[i]);
      assert.ok(dx < 1e-4 && dy < 1e-4, `Non-zero rest drift in magical_flip ${l.id}[${i}]: (${dx}, ${dy})`);
    }
  }

  // 2) Raised left arm 2-bone IK continuity across extreme head turns, pitch, roll & hair_toss
  const j = rig.spec.joints;
  const restLen1 = Math.hypot(j.elbowL.x - j.shoulderL.x, j.elbowL.y - j.shoulderL.y);
  const restLen2 = Math.hypot(j.wristL.x - j.elbowL.x, j.wristL.y - j.elbowL.y);

  for (const pose of [
    { yaw: -25, pitch: 10, roll: -12, bodyX: -6, bodyZ: -5, breath: 0.9 },
    { yaw: 25, pitch: -14, roll: 12, bodyX: 6, bodyZ: 5, breath: 0.1 },
    { yaw: 0, pitch: 18, roll: 0, bodyX: 0, bodyZ: 0, breath: 0.8 }
  ]) {
    rig.setPoseOverride(Object.assign({ freezeIdle: true, freezePhysics: true, breeze: 0 }, pose));
    rig.update({}, { elapsedSec: 0.5, expression: 'neutral' }, 1 / 60);
    const armL = rig.state.bones.armL;
    assert.equal(armL.raised, true);
    const curLen1 = Math.hypot(armL.forearm.x - armL.upper.x, armL.forearm.y - armL.upper.y);
    const curLen2 = Math.hypot(armL.hand.x - armL.forearm.x, armL.hand.y - armL.forearm.y);
    assert.ok(Math.abs(curLen1 - restLen1) < 0.05, `Upper arm length stretched: ${curLen1} vs ${restLen1}`);
    assert.ok(Math.abs(curLen2 - restLen2) < 0.05, `Forearm length stretched: ${curLen2} vs ${restLen2}`);
    for (const l of layers) {
      rig.deformLayer(l, l.meshOut);
      for (let k = 0; k < l.meshOut.length; k++) {
        assert.ok(Number.isFinite(l.meshOut[k]), `Non-finite vertex in magical_flip ${l.id}[${k}]`);
      }
    }
    assert.ok(rig.getMetrics().footDrift.maxDriftPx < 0.01, 'Feet must remain strictly floor-pinned');
  }

  // 3) Sweeping left backhair wind flexibility + hair_toss gesture response
  rig.clearPoseOverride();
  const backL = layers.find((l) => l.role === 'backhair_l');
  let maxTipSway = 0;
  for (let i = 1; i <= 45; i++) {
    rig.update(
      { ParamAngleX: 15, ParamAngleZ: 8, ParamHairBack: 0.8, ParamBreath: 0.5 + 0.4 * Math.sin(i * 0.2) },
      { elapsedSec: i / 30, expression: 'neutral', gesture: { type: 'hair_toss', startSec: 0, durationSec: 1.5, intensity: 0.9 } },
      1 / 30
    );
    rig.deformLayer(backL, backL.meshOut);
    for (let k = 0; k < backL.grid.vertexCount; k++) {
      maxTipSway = Math.max(maxTipSway, Math.abs(backL.meshOut[k * 2] - backL.grid.restX[k]));
    }
  }
  assert.ok(maxTipSway > 18, `Expected fluid wind-swept backhair_l motion > 18px, got ${maxTipSway}`);
});

test('v8: strict wind/hair isolation (0.0px rigid-body drift), anchored upper backhair_l, and raised-arm FK/temple-follow continuity', () => {
  const __dir = path.dirname(fileURLToPath(import.meta.url));
  const specPath = path.resolve(__dir, '../public/assets/live2d/Cool_Homura/magical_flip/rig_spec.json');
  const rawSpec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  const rig = createMagicalRig(rawSpec);
  const layers = buildRuntimeLayers(rig.spec);
  const byRole = new Map(layers.map((l) => [l.role, l]));

  // 1) Pure hair wind (hairSway=1.8, breeze=2.0, head/body=0) MUST keep all non-hair rigid/structured parts at 0.000px
  rig.setPoseOverride({
    freezeIdle: true,
    freezePhysics: false,
    yaw: 0, pitch: 0, roll: 0,
    bodyX: 0, bodyY: 0, bodyZ: 0,
    breath: 0.5,
    hairSway: 1.8,
    breeze: 2.0,
    timeSec: 1.2
  });
  for (let s = 0; s < 40; s++) rig.update({}, { elapsedSec: 1.2, expression: 'neutral' }, 1 / 30);

  for (const role of [
    'head_base', 'eye_white_l', 'iris_l', 'upper_lash_l',
    'neck', 'capelet', 'torso_blouse', 'bow_knot', 'bow_l',
    'skirt', 'leg_l', 'upper_arm_l', 'forearm_l', 'hand_l', 'arm_r'
  ]) {
    const l = byRole.get(role);
    rig.deformLayer(l, l.meshOut);
    let maxD = 0;
    for (let i = 0; i < l.grid.vertexCount; i++) {
      maxD = Math.max(maxD, Math.hypot(l.meshOut[i * 2] - l.grid.restX[i], l.meshOut[i * 2 + 1] - l.grid.restY[i]));
    }
    assert.ok(maxD < 1e-4, `Expected 0.0px wind drift on ${role}, got ${maxD}`);
  }

  // backhair_l stays anchored behind temple/wrist while outer wind-swept tips billow > 20px
  const backL = byRole.get('backhair_l');
  rig.deformLayer(backL, backL.meshOut);
  const sampleGrid = (l, px, py) => {
    const u = Math.max(0, Math.min(1, (px - l.box.x) / l.box.w));
    const v = Math.max(0, Math.min(1, (py - l.box.y) / l.box.h));
    const sx = l.grid.cols - 1, sy = l.grid.rows - 1;
    const ix = Math.min(sx - 1, Math.floor(u * sx)), iy = Math.min(sy - 1, Math.floor(v * sy));
    const fx = u * sx - ix, fy = v * sy - iy, cols = l.grid.cols;
    const i00 = iy * cols + ix, i10 = i00 + 1, i01 = i00 + cols, i11 = i01 + 1;
    const bilerp = (a, b, c, d) => (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
    return [
      bilerp(l.meshOut[i00 * 2], l.meshOut[i10 * 2], l.meshOut[i01 * 2], l.meshOut[i11 * 2]),
      bilerp(l.meshOut[i00 * 2 + 1], l.meshOut[i10 * 2 + 1], l.meshOut[i01 * 2 + 1], l.meshOut[i11 * 2 + 1])
    ];
  };
  const backAtWrist = sampleGrid(backL, 410, 326);
  const backAtTip = sampleGrid(backL, 140, 600);
  assert.ok(Math.hypot(backAtWrist[0] - 410, backAtWrist[1] - 326) < 2.0, 'backhair_l behind wrist must stay anchored');
  assert.ok(Math.hypot(backAtTip[0] - 140, backAtTip[1] - 600) > 20.0, 'backhair_l outer tips should still sway fluidly');

  // 2) Raised left arm: clamped-IK FK elbow/wrist seam (< 0.5px) & positive head-roll temple tracking
  for (const sign of [-1, 1]) {
    rig.setPoseOverride({
      freezeIdle: true,
      freezePhysics: true,
      yaw: 25 * sign,
      roll: 14 * sign,
      bodyZ: 8 * sign,
      armSwingL: 1.5 * sign
    });
    rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);
    for (const r of ['upper_arm_l', 'forearm_l', 'hand_l', 'sidelock_l']) {
      rig.deformLayer(byRole.get(r), byRole.get(r).meshOut);
    }
    const j = rig.spec.joints;
    const elUp = sampleGrid(byRole.get('upper_arm_l'), j.elbowL.x, j.elbowL.y);
    const elFo = sampleGrid(byRole.get('forearm_l'), j.elbowL.x, j.elbowL.y);
    const wrFo = sampleGrid(byRole.get('forearm_l'), j.wristL.x, j.wristL.y);
    const wrHd = sampleGrid(byRole.get('hand_l'), j.wristL.x, j.wristL.y);
    assert.ok(Math.hypot(elUp[0] - elFo[0], elUp[1] - elFo[1]) < 0.5, 'Elbow center seam must stay welded');
    assert.ok(Math.hypot(wrFo[0] - wrHd[0], wrFo[1] - wrHd[1]) < 0.5, 'Wrist center seam must stay welded');

    // Hand contact point moves in the same horizontal direction as the tilted head/sidelock
    const hdPos = sampleGrid(byRole.get('hand_l'), j.handL.x, j.handL.y);
    assert.ok((hdPos[0] - j.handL.x) * sign > 8, `Expected raised hand to track head roll/yaw sign=${sign}, dx=${hdPos[0] - j.handL.x}`);
  }

  // 3) Torso 2.5D twist & breathing weld on bow_knot, ribbon root, and neck base
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, yaw: 20, bodyX: 10, breath: 1.0 });
  rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);
  for (const r of ['capelet', 'torso_blouse', 'bow_knot', 'ribbon_l', 'neck']) {
    rig.deformLayer(byRole.get(r), byRole.get(r).meshOut);
  }
  const bk = sampleGrid(byRole.get('bow_knot'), 580, 368);
  const cp = sampleGrid(byRole.get('capelet'), 580, 368);
  const rl = sampleGrid(byRole.get('ribbon_l'), 568, 378);
  const bkR = sampleGrid(byRole.get('bow_knot'), 568, 378);
  assert.ok(Math.hypot(bk[0] - cp[0], bk[1] - cp[1]) < 1.0, 'bow_knot must stay welded to capelet under bodyX twist');
  assert.ok(Math.hypot(rl[0] - bkR[0], rl[1] - bkR[1]) < 0.5, 'ribbon_l root must stay welded to bow_knot under breath');
});

test('v9: eyes/lashes stay strictly inside head_base cheek contour on ±25° yaw, sidelock stays calm at eye level, elbow crease stays tight', () => {
  const __dir = path.dirname(fileURLToPath(import.meta.url));
  const specPath = path.resolve(__dir, '../public/assets/live2d/Cool_Homura/magical_flip/rig_spec.json');
  const rawSpec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  const rig = createMagicalRig(rawSpec);
  const layers = buildRuntimeLayers(rig.spec);
  const byRole = new Map(layers.map((l) => [l.role, l]));

  const sampleGrid = (l, px, py) => {
    const u = Math.max(0, Math.min(1, (px - l.box.x) / l.box.w));
    const v = Math.max(0, Math.min(1, (py - l.box.y) / l.box.h));
    const sx = l.grid.cols - 1, sy = l.grid.rows - 1;
    const ix = Math.min(sx - 1, Math.floor(u * sx)), iy = Math.min(sy - 1, Math.floor(v * sy));
    const fx = u * sx - ix, fy = v * sy - iy, cols = l.grid.cols;
    const i00 = iy * cols + ix, i10 = i00 + 1, i01 = i00 + cols, i11 = i01 + 1;
    const bilerp = (a, b, c, d) => (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
    return [
      bilerp(l.meshOut[i00 * 2], l.meshOut[i10 * 2], l.meshOut[i01 * 2], l.meshOut[i11 * 2]),
      bilerp(l.meshOut[i00 * 2 + 1], l.meshOut[i10 * 2 + 1], l.meshOut[i01 * 2 + 1], l.meshOut[i11 * 2 + 1])
    ];
  };

  // 1) Eyes & upper lashes MUST remain strictly inside head_base left/right cheek contour across extreme ±25° yaw & ±18° pitch
  const hb = byRole.get('head_base');
  const ewL = byRole.get('eye_white_l');
  const ewR = byRole.get('eye_white_r');
  const laL = byRole.get('upper_lash_l');
  const laR = byRole.get('upper_lash_r');
  for (const pose of [
    { yaw: -25, pitch: 0, roll: 0 },
    { yaw: 25, pitch: 0, roll: 0 },
    { yaw: -22, pitch: -14, roll: 0 },
    { yaw: 22, pitch: 14, roll: 0 }
  ]) {
    rig.setPoseOverride(Object.assign({ freezeIdle: true, freezePhysics: true, breath: 0.5 }, pose));
    rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);
    for (const l of [hb, ewL, ewR, laL, laR]) rig.deformLayer(l, l.meshOut);

    const cheekLeftX = sampleGrid(hb, hb.box.x, rig.spec.eyes.left.cy)[0];
    const cheekRightX = sampleGrid(hb, hb.box.x + hb.box.w, rig.spec.eyes.right.cy)[0];
    const eyeLeftOuterX = sampleGrid(ewL, ewL.box.x, rig.spec.eyes.left.cy)[0];
    const lashLeftOuterX = sampleGrid(laL, laL.box.x, rig.spec.eyes.left.cy)[0];
    const eyeRightOuterX = sampleGrid(ewR, ewR.box.x + ewR.box.w, rig.spec.eyes.right.cy)[0];
    const lashRightOuterX = sampleGrid(laR, laR.box.x + laR.box.w, rig.spec.eyes.right.cy)[0];

    assert.ok(eyeLeftOuterX >= cheekLeftX + 4, `eye_white_l escaped left cheek at yaw=${pose.yaw}: eye=${eyeLeftOuterX} cheek=${cheekLeftX}`);
    assert.ok(lashLeftOuterX >= cheekLeftX + 2, `upper_lash_l escaped left cheek at yaw=${pose.yaw}: lash=${lashLeftOuterX} cheek=${cheekLeftX}`);
    assert.ok(eyeRightOuterX <= cheekRightX - 4, `eye_white_r escaped right cheek at yaw=${pose.yaw}: eye=${eyeRightOuterX} cheek=${cheekRightX}`);
    assert.ok(lashRightOuterX <= cheekRightX - 2, `upper_lash_r escaped right cheek at yaw=${pose.yaw}: lash=${lashRightOuterX} cheek=${cheekRightX}`);
  }

  // 2) Sidelock stays calm (< 1.5px) at eye-level temple (v <= 0.42) under extreme hairSway=1.8, while lower tip still flows > 12px
  const slL = byRole.get('sidelock_l');
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, hairSway: 1.8, yaw: 0, pitch: 0, roll: 0, breath: 0.5 });
  rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);
  rig.deformLayer(slL, slL.meshOut);
  const templeY = slL.box.y + slL.box.h * 0.40;
  const tipY = slL.box.y + slL.box.h * 0.98;
  const templePos = sampleGrid(slL, slL.box.x + slL.box.w * 0.5, templeY);
  const tipPos = sampleGrid(slL, slL.box.x + slL.box.w * 0.5, tipY);
  assert.ok(Math.abs(templePos[0] - (slL.box.x + slL.box.w * 0.5)) < 1.5, 'sidelock_l at eye level must not peel away');
  assert.ok(Math.abs(tipPos[0] - (slL.box.x + slL.box.w * 0.5)) > 12, 'sidelock_l lower tip should still sway gracefully');

  // 3) Inner elbow crease (372,462) shear stays tight (< 3.5px) under extreme roll/yaw/armSwing
  rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, yaw: 20, roll: 14, bodyZ: 8, armSwingL: 1.5 });
  rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);
  const upL = byRole.get('upper_arm_l');
  const foL = byRole.get('forearm_l');
  rig.deformLayer(upL, upL.meshOut);
  rig.deformLayer(foL, foL.meshOut);
  const innerUp = sampleGrid(upL, 372, 462);
  const innerFo = sampleGrid(foL, 372, 462);
  assert.ok(Math.hypot(innerUp[0] - innerFo[0], innerUp[1] - innerFo[1]) < 3.5, `Inner elbow shear too large: ${Math.hypot(innerUp[0] - innerFo[0], innerUp[1] - innerFo[1])}`);
});

test('Temple contact follows both real face meshes during opposing sway and head rotation', () => {
  for (const [art, left, right] of [
    ['magical_flip', [510, 209], [675, 223]],
    ['magical', [586, 250], [770, 252]]
  ]) {
    const spec = new URL('../public/assets/live2d/Cool_Homura/' + art + '/rig_spec.json', import.meta.url);
    const rig = createMagicalRig(JSON.parse(fs.readFileSync(spec, 'utf8')));
    const layers = buildRuntimeLayers(rig.spec);
    function sample(role, x, y) {
      const layer = layers.find(l => l.role === role);
      const grid = { ...layer.grid, vertexCount: 1, restX: [x], restY: [y] };
      const out = new Float32Array(2);
      rig.deformLayer({ ...layer, grid }, out);
      return out;
    }
    for (const yaw of [-25, 25]) for (const pitch of [-18, 18]) for (const roll of [-14, 14]) {
      rig.setPoseOverride({ freezeIdle: true, freezePhysics: true, yaw, pitch, roll, hairSway: -yaw / 25 });
      rig.update({}, { elapsedSec: 0, expression: 'neutral' }, 1 / 60);
      if (art === 'magical_flip') {
        for (const x of [628, 659]) {
          const tip = sample('bangs_r', x, 206);
          const lash = sample('upper_lash_r', x, 206);
          const gap = Math.hypot(tip[0] - lash[0], tip[1] - lash[1]);
          assert.ok(gap < 2, 'Fringe separated from open lid by ' + gap);
        }
        for (const [x, y] of [[471, 204], [479, 224], [453, 255], [467, 270]]) {
          const hair = sample('sidelock_l', x, y);
          const hand = sample('hand_l', x, y);
          const gap = Math.hypot(hair[0] - hand[0], hair[1] - hand[1]);
          assert.ok(gap < 1, 'Finger and captured strand diverged by ' + gap);
        }
      }
      for (const [role, point] of [['sidelock_l', left], ['sidelock_r', right]]) {
        const hair = sample(role, ...point);
        const face = sample('head_base', ...point);
        const delta = Math.hypot(hair[0] - face[0], hair[1] - face[1]);
        assert.ok(delta < 2, art + ' ' + role + ' separation: ' + delta);
      }
    }
  }
});

test('Speech brow does not accumulate on top of expression, and shoulder follows the voice', () => {
  for (const fps of [30, 60, 120]) {
    const rig = createMagicalRig(makeMockSpec());
    const advance = (s, open) => {
      for (let i=0; i<fps*s; i++) rig.update({ParamMouthOpenY:open}, {expression:'neutral'}, 1/fps);
    };
    advance(2, .40);
    assert.ok(Math.abs(rig.faceState.browY) < 1e-5);
    assert.ok(Math.abs(rig.faceState.speechBrow - .08) < .002);
    assert.ok(rig.state.speechPosture > .98);
    advance(3, 0);
    assert.ok(rig.state.speechPosture < .001);
    assert.equal(rig.faceState.speechBrow, 0);
    assert.equal(rig.faceState.mouthOpen, 0);
  }
});

test('Raised fingertips and hair stay aligned on the actual triangles during a hair toss', () => {
  const file = new URL('../public/assets/live2d/Cool_Homura/magical_flip/rig_spec.json', import.meta.url);
  const rig = createMagicalRig(JSON.parse(fs.readFileSync(file, 'utf8')));
  const layers = buildRuntimeLayers(rig.spec).filter(l => ['hand_l', 'sidelock_l'].includes(l.role));
  // PIXI PlaneGeometry splits each cell from top right to bottom left.
  function sample({box, grid, meshOut}, x, y) {
    const u = (x - box.x) * grid.segsX / box.w;
    const v = (y - box.y) * grid.segsY / box.h;
    const i = Math.floor(v) * grid.cols + Math.floor(u);
    const a = u % 1, b = v % 1, w = grid.cols;
    return [0, 1].map(k => {
      const p = j => meshOut[2 * (i + j) + k];
      return a + b <= 1 ? p(0)*(1-a-b) + p(1)*a + p(w)*b
        : p(1)*(1-b) + p(w)*(1-a) + p(w+1)*(a+b-1);
    });
  }
  const points = [[478,193],[470,207],[482,218],[464,227],[453,247],[454,262],[459,278],[463,290]];
  for (let i = 0; i < 240; i++) {
    const t = i / 60;
    rig.setPoseOverride({yaw:24*Math.sin(4*t), roll:13*Math.cos(5*t), pitch:14*Math.sin(3*t), hairSway:Math.sin(6*t), breeze:.6});
    const gesture = {type:'hair_toss', durationSec:1.25, startSec:Math.floor(t/1.25)*1.25, intensity:1};
    rig.update({ParamBreath:.5+.4*Math.sin(t*4)}, {elapsedSec:t, expression:'neutral', gesture}, 1/60);
    for (const l of layers) rig.deformLayer(l, l.meshOut);
    for (const pt of points) {
      const [a,b] = layers.map(l => sample(l,...pt));
      const gap = Math.hypot(a[0]-b[0], a[1]-b[1]);
      assert.ok(gap < .5, 'Grip slip at ' + pt + ' on frame ' + i + ' = ' + gap);
    }
  }
});
