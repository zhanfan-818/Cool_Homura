import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  createRigEngine,
  captureRestPose,
  classifyDrawable,
  computeBounds,
  smoothstep,
  sealInteriorMeshHoles,
  installRigHook,
  DYNAMIC_FLAG,
  GROUP,
  TUNING
} from './rig_engine.js';

// ─────────────────────────────────────────────────────────────────────────────
// 合成模型（不依赖 Cubism Core）：结构与 Cool_Homura.moc3 的 36 个部件一致，
// 另加两个"探针"部件用于独立验证颈部桥接。
// ─────────────────────────────────────────────────────────────────────────────

function grid(x0, y0, x1, y1, nx = 5, ny = 5) {
  const out = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      out.push(x0 + ((x1 - x0) * i) / (nx - 1), y0 + ((y1 - y0) * j) / (ny - 1));
    }
  }
  return new Float32Array(out);
}

const NECK = grid(-0.04, 0.08, 0.04, 0.18, 5, 5);

// 注意：byId 以"最后一次出现"为准，因此两个探针必须排在真实 Torso / Bang_C 之前。
//   'Torso'  探针 → deformTorso → 纯上身变换（body-only 参照）
//   'Bang_C' 探针 → deformFrontHair（零参数下 sway/shift 全为 0）→ 纯头部变换（head-only 参照）
const SYNTHETIC_PARTS = [
  ['Torso', NECK],
  ['Bang_C', NECK],

  ['Headband', grid(-0.12, 0.4, 0.12, 0.44)],
  ['SideLock_R', grid(-0.16, 0.02, -0.1, 0.38)],
  ['SideLock_L', grid(0.1, 0.02, 0.16, 0.38)],
  ['Bang_R', grid(-0.11, 0.3, -0.03, 0.5)],
  ['Bang_C', grid(-0.04, 0.31, 0.04, 0.5)],
  ['Bang_L', grid(0.03, 0.3, 0.11, 0.5)],
  ['LipUpper', grid(-0.03, 0.2, 0.03, 0.212)],
  ['LipLower', grid(-0.03, 0.178, 0.03, 0.2)],
  ['MouthInside', grid(-0.02, 0.185, 0.02, 0.205)],
  ['Brow_R', grid(-0.1, 0.34, -0.02, 0.36)],
  ['Brow_L', grid(0.02, 0.34, 0.1, 0.36)],
  ['UpperLash_R', grid(-0.095, 0.3, -0.015, 0.312)],
  ['LowerLash_R', grid(-0.095, 0.248, -0.015, 0.258)],
  ['LidLower_R', grid(-0.095, 0.245, -0.015, 0.265)],
  ['LidUpper_R', grid(-0.095, 0.295, -0.015, 0.325)],
  ['Iris_R', grid(-0.07, 0.27, -0.04, 0.3)],
  ['EyeWhite_R', grid(-0.09, 0.26, -0.02, 0.31)],
  ['UpperLash_L', grid(0.015, 0.3, 0.095, 0.312)],
  ['LowerLash_L', grid(0.015, 0.248, 0.095, 0.258)],
  ['LidLower_L', grid(0.015, 0.245, 0.095, 0.265)],
  ['LidUpper_L', grid(0.015, 0.295, 0.095, 0.325)],
  ['Iris_L', grid(0.04, 0.27, 0.07, 0.3)],
  ['EyeWhite_L', grid(0.02, 0.26, 0.09, 0.31)],
  ['FaceBase', grid(-0.12, 0.14, 0.12, 0.42)],
  ['Ear_R', grid(-0.14, 0.22, -0.11, 0.3)],
  ['Ear_L', grid(0.11, 0.22, 0.14, 0.3)],
  ['Bow', grid(-0.08, -0.02, 0.08, 0.09)],
  ['Collar_R', grid(-0.12, 0.05, -0.02, 0.12)],
  ['Collar_L', grid(0.02, 0.05, 0.12, 0.12)],
  ['Neck', NECK],
  ['ShoulderArm_R', grid(-0.3, -0.2, -0.14, 0.08)],
  ['ShoulderArm_L', grid(0.14, -0.2, 0.3, 0.08)],
  ['Torso', grid(-0.18, -0.51, 0.18, 0.1)],
  ['HairBack_R', grid(-0.2, -0.3, -0.06, 0.5)],
  ['HairBack_L', grid(0.06, -0.3, 0.2, 0.5)],
  ['HairBack_C', grid(-0.07, -0.3, 0.07, 0.5)]
];

function createSyntheticDrawables() {
  const ids = SYNTHETIC_PARTS.map((p) => p[0]);
  const vertexPositions = SYNTHETIC_PARTS.map((p) => new Float32Array(p[1]));
  return {
    ids,
    vertexPositions,
    // 故意清零：验证引擎自己置位 VertexPositionsDidChange（bit 32）
    dynamicFlags: new Uint8Array(ids.length),
    // 与真实 .moc3 一致：原生透明度全部为 1，由引擎按眨眼进度改写
    opacities: new Float32Array(ids.length).fill(1),
    maskCounts: new Uint8Array(ids.length),
    masks: []
  };
}

function createSyntheticCoreModel(drawables, initialParams) {
  const values = Object.assign(
    {
      ParamAngleX: 0,
      ParamAngleY: 0,
      ParamAngleZ: 0,
      ParamBodyAngleX: 0,
      ParamBodyAngleY: 0,
      ParamBodyAngleZ: 0,
      ParamBreath: 0,
      ParamEyeLOpen: 1,
      ParamEyeROpen: 1,
      ParamEyeBallX: 0,
      ParamEyeBallY: 0,
      ParamBrowLY: 0,
      ParamBrowRY: 0,
      ParamBrowLAngle: 0,
      ParamBrowRAngle: 0,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0,
      ParamHairFront: 0,
      ParamHairSide: 0,
      ParamHairBack: 0
    },
    initialParams || {}
  );
  const paramIds = Object.keys(values);
  const parameters = {
    values: new Float32Array(paramIds.map((k) => values[k])),
    defaultValues: new Float32Array(paramIds.map(() => 0))
  };
  const native = {
    drawables,
    parameters,
    update() {
      /* 合成模型：顶点完全由 rig_engine 接管 */
    }
  };
  return {
    _model: native,
    getParameterValueById(id) {
      return Object.prototype.hasOwnProperty.call(values, id) ? values[id] : NaN;
    },
    setParameterValueById(id, v) {
      values[id] = v;
    }
  };
}

function indexOf(drawables, id, occurrence) {
  const want = occurrence === undefined ? 0 : occurrence;
  let seen = 0;
  for (let i = 0; i < drawables.ids.length; i++) {
    if (drawables.ids[i] === id) {
      if (seen === want) return i;
      seen += 1;
    }
  }
  return -1;
}

function boundsOf(arr) {
  return computeBounds(arr);
}

function maxDisplacement(rest, live) {
  let m = 0;
  for (let k = 0; k < rest.length; k += 2) {
    m = Math.max(m, Math.abs(live[k] - rest[k]), Math.abs(live[k + 1] - rest[k + 1]));
  }
  return m;
}

function assertAllFinite(drawables, label) {
  for (let i = 0; i < drawables.vertexPositions.length; i++) {
    const arr = drawables.vertexPositions[i];
    for (let k = 0; k < arr.length; k++) {
      if (!Number.isFinite(arr[k])) {
        assert.fail(label + '：' + drawables.ids[i] + ' 第 ' + k + ' 个分量为非有限值 ' + arr[k]);
      }
    }
  }
}

// 零参数下应保持恒等（不含设计上有静态曲线/波纹的部件）
const IDENTITY_GROUPS = [
  'Torso', 'ShoulderArm_L', 'ShoulderArm_R', 'Collar_L', 'Collar_R', 'Bow', 'Neck',
  'FaceBase', 'Ear_L', 'Ear_R',
  'EyeWhite_L', 'EyeWhite_R', 'Iris_L', 'Iris_R',
  'LidUpper_L', 'LidUpper_R', 'LidLower_L', 'LidLower_R',
  'UpperLash_L', 'UpperLash_R', 'LowerLash_L', 'LowerLash_R',
  'Brow_L', 'Brow_R', 'LipUpper', 'LipLower',
  'Bang_L', 'Bang_C', 'Bang_R', 'Headband'
];

// ─────────────────────────────────────────────────────────────────────────────
// 合成模型测试
// ─────────────────────────────────────────────────────────────────────────────

test('自动标定：识别全部部件、推导枢轴，且零参数下形变为恒等', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();

  assert.equal(engine.calibrated, false);
  assert.equal(engine.calibrate(coreModel), true);
  assert.equal(engine.calibrated, true);

  const stats = engine.getDebugStats();
  assert.equal(stats.drawableCount, SYNTHETIC_PARTS.length);
  assert.deepEqual(stats.unrecognized, [], '不应有未识别部件');
  assert.ok(stats.pivots.waistPivot.y < -0.5, '腰部枢轴应在躯干底部');
  assert.ok(stats.pivots.neckTop.y > stats.pivots.neckBase.y);
  assert.ok(stats.pivots.eyeCenterL && stats.pivots.eyeCenterR);
  assert.ok(stats.pivots.mouthCenter);

  // 传入 drawables 容器本身也应可标定（stage.js 的首帧标定路径）
  const engine2 = createRigEngine();
  assert.equal(engine2.calibrate(drawables), true);
  assert.equal(engine2.getDebugStats().drawableCount, SYNTHETIC_PARTS.length);

  // 零参数 + dt=0 → 弹簧静止 → 除设计上的静态曲线/波纹外应为恒等
  assert.equal(engine.applyToDrawables(coreModel, 0), true);
  const rest = engine.rest;
  for (let i = 0; i < drawables.ids.length; i++) {
    const id = drawables.ids[i];
    if (IDENTITY_GROUPS.indexOf(id) === -1) continue;
    const d = maxDisplacement(rest.items[i].rest, drawables.vertexPositions[i]);
    assert.ok(d < 1e-6, id + ' 零参数下应保持恒等，实际位移 ' + d);
  }
  assertAllFinite(drawables, '零参数');
});

test('腰部钉死：BodyAngleZ/Y 与呼吸不会移动躯干底边，BodyAngleX 仅做宽度压缩', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  const torsoIdx = indexOf(drawables, 'Torso', 1); // 真实躯干（第二个 Torso）
  const restTorso = engine.rest.items[torsoIdx].rest;
  const waistY = engine.pivots.waist.y;

  // 找到底边那一行顶点
  const bottom = [];
  for (let k = 0; k < restTorso.length; k += 2) {
    if (Math.abs(restTorso[k + 1] - waistY) < 1e-6) bottom.push(k);
  }
  assert.ok(bottom.length >= 3, '应能找到躯干底边顶点');

  // Z（侧倾）+ Y（俯仰）+ 呼吸：底边完全不动
  coreModel.setParameterValueById('ParamBodyAngleZ', 10);
  coreModel.setParameterValueById('ParamBodyAngleY', 10);
  coreModel.setParameterValueById('ParamBreath', 1);
  engine.applyToDrawables(coreModel, 0);
  for (const k of bottom) {
    const dx = Math.abs(drawables.vertexPositions[torsoIdx][k] - restTorso[k]);
    const dy = Math.abs(drawables.vertexPositions[torsoIdx][k + 1] - restTorso[k + 1]);
    assert.ok(dx < 1e-6 && dy < 1e-6, '腰线必须钉死，实际位移 ' + dx + '/' + dy);
  }

  // 脊柱顶端确实被带动（否则就是"整体平移"而不是"腰部固定"）
  const topY = engine.pivots.spineTopY;
  let topMoved = 0;
  for (let k = 0; k < restTorso.length; k += 2) {
    if (Math.abs(restTorso[k + 1] - topY) < 1e-6) {
      topMoved = Math.max(topMoved, maxDisplacement(restTorso.slice(k, k + 2), drawables.vertexPositions[torsoIdx].slice(k, k + 2)));
    }
  }
  assert.ok(topMoved > 1e-3, '脊柱顶端应随上身角度移动：' + topMoved);

  // X（转身）：底边只允许水平方向向胸腔中心压缩，Y 不变
  coreModel.setParameterValueById('ParamBodyAngleZ', 0);
  coreModel.setParameterValueById('ParamBodyAngleY', 0);
  coreModel.setParameterValueById('ParamBreath', 0);
  coreModel.setParameterValueById('ParamBodyAngleX', 10);
  engine.applyToDrawables(coreModel, 0);
  const chestX = engine.pivots.chest.x;
  for (const k of bottom) {
    const dy = Math.abs(drawables.vertexPositions[torsoIdx][k + 1] - restTorso[k + 1]);
    assert.ok(dy < 1e-6, '转身时腰线高度不变：' + dy);
    const before = Math.abs(restTorso[k] - chestX);
    const after = Math.abs(drawables.vertexPositions[torsoIdx][k] - chestX);
    assert.ok(after <= before + 1e-6, '转身时腰线只允许向内压缩');
  }
});

test('颈部桥接：smoothstep 在上身与头部之间连续过渡（m = 0.7·smoothstep）', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  // 只给头部侧倾 + 上身侧倾，且 hx = 0（去掉颈部扭转项），便于精确比对
  coreModel.setParameterValueById('ParamAngleZ', 30);
  coreModel.setParameterValueById('ParamBodyAngleZ', 10);
  coreModel.setParameterValueById('ParamAngleX', 0);
  engine.applyToDrawables(coreModel, 0);

  const neckIdx = indexOf(drawables, 'Neck');
  const bodyIdx = indexOf(drawables, 'Torso', 0); // 探针：纯上身
  const headIdx = indexOf(drawables, 'Bang_C', 0); // 探针：纯头部
  assert.ok(neckIdx > -1 && bodyIdx > -1 && headIdx > -1);

  const neckRest = engine.rest.items[neckIdx].rest;
  const base = engine.pivots.neckBase;
  const top = engine.pivots.neckTop;

  const neckLive = drawables.vertexPositions[neckIdx];
  const bodyLive = drawables.vertexPositions[bodyIdx];
  const headLive = drawables.vertexPositions[headIdx];

  let prevM = -1;
  let sawBodyOnly = false;
  let sawHeadBlend = false;
  for (let k = 0; k < neckRest.length; k += 2) {
    const y0 = neckRest[k + 1];
    const u = smoothstep(base.y, top.y, y0);
    const m = TUNING.neckHeadBlend * u;
    const ex = bodyLive[k] + (headLive[k] - bodyLive[k]) * m;
    const ey = bodyLive[k + 1] + (headLive[k + 1] - bodyLive[k + 1]) * m;
    assert.ok(Math.abs(neckLive[k] - ex) < 1e-5, '颈部 x 与桥接公式不一致 @y=' + y0);
    assert.ok(Math.abs(neckLive[k + 1] - ey) < 1e-5, '颈部 y 与桥接公式不一致 @y=' + y0);
    assert.ok(m >= prevM - 1e-9, '桥接权重必须随高度单调不减');
    prevM = m;
    if (u < 1e-6) sawBodyOnly = true;
    if (Math.abs(m - TUNING.neckHeadBlend) < 1e-6) sawHeadBlend = true;
  }
  assert.ok(sawBodyOnly, '领口侧应完全跟随上身');
  assert.ok(sawHeadBlend, '下巴侧应达到 0.7 的头部混合');

  // 连续性：同一列（rest x 相同）相邻顶点之间的输出差必须与 Δy 同阶（无撕裂 / 无跳变）
  const columns = new Map();
  for (let k = 0; k < neckRest.length; k += 2) {
    const key = neckRest[k].toFixed(6);
    if (!columns.has(key)) columns.set(key, []);
    columns.get(key).push({ y: neckRest[k + 1], x: neckLive[k], ly: neckLive[k + 1] });
  }
  assert.ok(columns.size >= 3, '颈部网格应有多列');
  for (const rows of columns.values()) {
    rows.sort((a, b) => a.y - b.y);
    for (let i = 1; i < rows.length; i++) {
      const dy = Math.abs(rows[i].y - rows[i - 1].y);
      if (dy < 1e-6) continue;
      const d = Math.hypot(rows[i].x - rows[i - 1].x, rows[i].ly - rows[i - 1].ly);
      assert.ok(d / dy < 3, '颈部桥接必须连续（Lipschitz）：d/dy=' + d / dy);
    }
  }

  // 极端头部角度下依然有限
  coreModel.setParameterValueById('ParamAngleZ', -30);
  coreModel.setParameterValueById('ParamAngleX', 30);
  engine.applyToDrawables(coreModel, 0);
  assertAllFinite(drawables, '颈部极端角度');
});

test('眨眼：眼白自上而下闭合、上眼睑皮肤盖满、上睫毛整体下移（保住厚度）、下睫毛整体上移', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  const whiteIdx = indexOf(drawables, 'EyeWhite_L');
  const irisIdx = indexOf(drawables, 'Iris_L');
  const lidIdx = indexOf(drawables, 'LidUpper_L');
  const upperLashIdx = indexOf(drawables, 'UpperLash_L');
  const lowerLashIdx = indexOf(drawables, 'LowerLash_L');
  const lidLowerIdx = indexOf(drawables, 'LidLower_L');

  const restWhite = boundsOf(engine.rest.items[whiteIdx].rest);
  const restIris = boundsOf(engine.rest.items[irisIdx].rest);
  const restLid = boundsOf(engine.rest.items[lidIdx].rest);
  const restUpperLash = boundsOf(engine.rest.items[upperLashIdx].rest);
  const restLowerLash = boundsOf(engine.rest.items[lowerLashIdx].rest);
  const restLidLower = boundsOf(engine.rest.items[lidLowerIdx].rest);

  const eye = engine.pivots.eyeL;
  // 闭合线 = 眼白底边起 TUNING.eyeCloseFraction（18%）眼高
  assert.ok(
    Math.abs(eye.yClose - (restWhite.minY + TUNING.eyeCloseFraction * restWhite.height)) < 1e-6,
    'yClose 应为眼白底边起 18%：' + eye.yClose
  );

  // 睁眼基线
  coreModel.setParameterValueById('ParamEyeLOpen', 1);
  coreModel.setParameterValueById('ParamEyeROpen', 1);
  engine.applyToDrawables(coreModel, 0);
  assert.ok(Math.abs(boundsOf(drawables.vertexPositions[whiteIdx]).height - restWhite.height) < 1e-6);

  // 闭眼
  coreModel.setParameterValueById('ParamEyeLOpen', 0);
  coreModel.setParameterValueById('ParamEyeROpen', 0);
  assert.equal(engine.applyToDrawables(coreModel, 0), true);

  const closedWhite = boundsOf(drawables.vertexPositions[whiteIdx]);
  const closedLid = boundsOf(drawables.vertexPositions[lidIdx]);
  const closedUpperLash = boundsOf(drawables.vertexPositions[upperLashIdx]);
  const closedLowerLash = boundsOf(drawables.vertexPositions[lowerLashIdx]);
  const closedLidLower = boundsOf(drawables.vertexPositions[lidLowerIdx]);

  // 1) 眼白自上而下收拢到 yClose 的极薄一片（上缘降到底、下缘只略抬）
  assert.ok(closedWhite.height < 1e-3, '闭眼时眼白应塌成薄片：' + closedWhite.height);
  assert.ok(Math.abs(closedWhite.minY - (eye.yClose - TUNING.eyeSliverHalf)) < 1e-6, '眼白下缘');
  assert.ok(Math.abs(closedWhite.maxY - (eye.yClose + TUNING.eyeSliverHalf)) < 1e-6, '眼白上缘');

  // 2) 上眼睑皮肤：顶边钉住、底边探到 yClose 以下，100% 盖住闭眼
  assert.ok(Math.abs(closedLid.maxY - restLid.maxY) < 1e-6, '上眼睑顶边必须锚定：' + closedLid.maxY);
  assert.ok(closedLid.minY <= eye.yClose + 1e-6, '上眼睑下缘应到达闭合线：' + closedLid.minY);

  // 3) 上睫毛：以 eye.maxY 为锚点精确跟随眼白上缘（零缝隙），外眼角下垂的睫毛尖被抹平
  assert.ok(closedUpperLash.minY < restUpperLash.minY - 1e-3, '上睫毛应下移');
  assert.ok(
    closedUpperLash.minY <= eye.yClose + 1e-6 && closedUpperLash.minY > eye.yClose - 0.014,
    '上睫毛应落在闭合线上：' + closedUpperLash.minY + ' vs ' + eye.yClose
  );
  assert.ok(
    closedUpperLash.maxY > closedWhite.maxY,
    '上睫毛上缘必须盖住眼白上缘（不留缝隙）：' + closedUpperLash.maxY + ' vs ' + closedWhite.maxY
  );
  const upperLashRest = engine.rest.items[upperLashIdx].rest;
  const upperLashLive = drawables.vertexPositions[upperLashIdx];
  // eye.maxY 之上的睫毛顶点只做"纯平移 + 拱形"，同一列内厚度必须保持；
  // eye.maxY 之下的睫毛尖被 droopFlatten 抹平 → 厚度只会变薄，绝不允许被纵向拉伸。
  const columns = new Map();
  for (let k = 0; k < upperLashRest.length; k += 2) {
    const key = upperLashRest[k].toFixed(6);
    if (!columns.has(key)) columns.set(key, { rest: [], live: [], above: [] });
    const col = columns.get(key);
    col.rest.push(upperLashRest[k + 1]);
    col.live.push(upperLashLive[k + 1]);
    if (upperLashRest[k + 1] >= eye.maxY - 1e-9) {
      col.above.push({ rest: upperLashRest[k + 1], live: upperLashLive[k + 1] });
    }
  }
  for (const col of columns.values()) {
    const restSpan = Math.max(...col.rest) - Math.min(...col.rest);
    const liveSpan = Math.max(...col.live) - Math.min(...col.live);
    assert.ok(
      liveSpan <= restSpan + 1e-6,
      '上睫毛绝不能被纵向拉伸：' + liveSpan + ' vs ' + restSpan
    );
    if (col.above.length >= 2) {
      const aboveRest =
        Math.max(...col.above.map((v) => v.rest)) - Math.min(...col.above.map((v) => v.rest));
      const aboveLive =
        Math.max(...col.above.map((v) => v.live)) - Math.min(...col.above.map((v) => v.live));
      assert.ok(
        Math.abs(aboveRest - aboveLive) < 1e-6,
        'eye.maxY 之上的睫毛顶点厚度必须保持：' + aboveRest + ' vs ' + aboveLive
      );
    }
  }

  // 4) 下睫毛：整体上移（绝不钉死下缘）→ 不再留下悬空的 U 形眼窝
  assert.ok(closedLowerLash.minY > restLowerLash.minY + 1e-3, '下睫毛应整体上移');
  assert.ok(
    Math.abs(closedLowerLash.cy - eye.yClose) < 0.006,
    '下睫毛应整体收拢到闭合线：cy=' + closedLowerLash.cy + ' vs ' + eye.yClose
  );
  const lowerLashRest = engine.rest.items[lowerLashIdx].rest;
  const lowerLashLive = drawables.vertexPositions[lowerLashIdx];
  const lowerSpanRest = boundsOf(lowerLashRest).height;
  const lowerSpanLive = boundsOf(lowerLashLive).height;
  assert.ok(Math.abs(lowerSpanRest - lowerSpanLive) < 1e-6, '下睫毛应纯平移');

  // 5) 下眼睑皮肤：下缘钉在脸颊，上缘收到 yClose
  assert.ok(Math.abs(closedLidLower.minY - restLidLower.minY) < 1e-6, '下眼睑下缘必须锚定');
  assert.ok(Math.abs(closedLidLower.maxY - eye.yClose) < 1e-6, '下眼睑上缘应到达闭合线');

  // 6) 所有被改写的部件都置位 VertexPositionsDidChange（bit 32）
  for (let i = 0; i < drawables.dynamicFlags.length; i++) {
    assert.equal(
      drawables.dynamicFlags[i] & DYNAMIC_FLAG.VERTEX_POSITIONS_DID_CHANGE,
      DYNAMIC_FLAG.VERTEX_POSITIONS_DID_CHANGE,
      drawables.ids[i] + ' 必须置位 dynamicFlags bit 32'
    );
  }

  // 7) 睁开后恢复
  coreModel.setParameterValueById('ParamEyeLOpen', 1);
  coreModel.setParameterValueById('ParamEyeROpen', 1);
  engine.applyToDrawables(coreModel, 0);
  assert.ok(Math.abs(boundsOf(drawables.vertexPositions[whiteIdx]).height - restWhite.height) < 1e-6);
  assert.ok(Math.abs(boundsOf(drawables.vertexPositions[irisIdx]).height - restIris.height) < 1e-6);
  assert.ok(maxDisplacement(upperLashRest, drawables.vertexPositions[upperLashIdx]) < 1e-6);
  assert.ok(maxDisplacement(lowerLashRest, drawables.vertexPositions[lowerLashIdx]) < 1e-6);
});

test('half-lid（eyeOpen=0.45）：Iris 纵向 100% 保持圆，绝不被压成煎饼', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  const irisIdx = indexOf(drawables, 'Iris_L');
  const whiteIdx = indexOf(drawables, 'EyeWhite_L');
  const restIris = boundsOf(engine.rest.items[irisIdx].rest);
  const restWhite = boundsOf(engine.rest.items[whiteIdx].rest);

  coreModel.setParameterValueById('ParamEyeLOpen', 0.45);
  coreModel.setParameterValueById('ParamEyeROpen', 0.45);
  engine.applyToDrawables(coreModel, 0);

  const halfIris = boundsOf(drawables.vertexPositions[irisIdx]);
  const halfWhite = boundsOf(drawables.vertexPositions[whiteIdx]);

  // Iris 纵向跨度完全不变（只有视线/下随的纯平移）
  assert.ok(
    Math.abs(halfIris.height - restIris.height) < 1e-6,
    'Iris 纵向必须保持圆（scaleY=1）：' + halfIris.height + ' vs ' + restIris.height
  );
  assert.ok(halfIris.height / restIris.height > 0.99, 'Iris 纵向压缩比应≈1');

  // 裁剪交给原生遮罩：EyeWhite 的上缘已降到 Iris 顶部之下，把圆虹膜从上方干净裁掉
  assert.ok(
    halfWhite.maxY < halfIris.maxY - 1e-4,
    '眼白上缘应降到虹膜顶部之下（原生遮罩负责裁剪）：' + halfWhite.maxY + ' vs ' + halfIris.maxY
  );
  assert.ok(
    halfWhite.maxY < restWhite.maxY - 1e-3 && halfWhite.minY > restWhite.minY + 1e-4,
    'half-lid 时眼白应上缘明显下降、下缘只轻微上抬'
  );
  // 下缘只抬"一点点"：抬起量远小于上缘下降量
  const rise = halfWhite.minY - restWhite.minY;
  const drop = restWhite.maxY - halfWhite.maxY;
  assert.ok(rise < drop, '闭眼应自上而下：下缘抬升 ' + rise + ' < 上缘下降 ' + drop);

  // 闭眼时 Iris 仍然保持圆（不塌缩），由透明度淡出负责隐藏
  coreModel.setParameterValueById('ParamEyeLOpen', 0);
  coreModel.setParameterValueById('ParamEyeROpen', 0);
  engine.applyToDrawables(coreModel, 0);
  const closedIris = boundsOf(drawables.vertexPositions[irisIdx]);
  assert.ok(
    Math.abs(closedIris.height - restIris.height) < 1e-6,
    '闭眼时 Iris 也应保持圆：' + closedIris.height
  );
});

test('眨眼淡出：LowerLash / EyeWhite / Iris 的 drawables.opacities 在闭眼时归 0、睁眼时恢复 1', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  const FADING = ['LowerLash_L', 'LowerLash_R', 'EyeWhite_L', 'EyeWhite_R', 'Iris_L', 'Iris_R'];
  const idxOf = (id) => indexOf(drawables, id);
  const opacityOf = (id) => drawables.opacities[idxOf(id)];

  // 睁眼：全部 1.0（fade = 1 → 无条件重写回原生透明度）
  coreModel.setParameterValueById('ParamEyeLOpen', 1);
  coreModel.setParameterValueById('ParamEyeROpen', 1);
  drawables.dynamicFlags.fill(0);
  engine.applyToDrawables(coreModel, 0);
  for (const id of FADING) {
    assert.equal(opacityOf(id), 1, id + ' 睁眼时透明度应为 1.0');
  }

  // 闭眼：全部 0，并置位 OpacityDidChange | VertexPositionsDidChange
  coreModel.setParameterValueById('ParamEyeLOpen', 0);
  coreModel.setParameterValueById('ParamEyeROpen', 0);
  drawables.dynamicFlags.fill(0);
  engine.applyToDrawables(coreModel, 0);
  for (const id of FADING) {
    const i = idxOf(id);
    assert.equal(opacityOf(id), 0, id + ' 闭眼时透明度应为 0');
    assert.equal(
      drawables.dynamicFlags[i] & DYNAMIC_FLAG.OPACITY_DID_CHANGE,
      DYNAMIC_FLAG.OPACITY_DID_CHANGE,
      id + ' 必须置位 OpacityDidChange（bit 4）'
    );
    assert.equal(
      drawables.dynamicFlags[i] & DYNAMIC_FLAG.VERTEX_POSITIONS_DID_CHANGE,
      DYNAMIC_FLAG.VERTEX_POSITIONS_DID_CHANGE,
      id + ' 必须置位 VertexPositionsDidChange（bit 32）'
    );
  }

  // 淡出区间必须单调，且与 TUNING 的 smoothstep 边界一致
  let prev = { LowerLash: -1, EyeWhite: -1, Iris: -1 };
  for (let open = 0; open <= 1.0001; open += 0.05) {
    coreModel.setParameterValueById('ParamEyeLOpen', open);
    coreModel.setParameterValueById('ParamEyeROpen', open);
    engine.applyToDrawables(coreModel, 0);
    const cur = {
      LowerLash: opacityOf('LowerLash_L'),
      EyeWhite: opacityOf('EyeWhite_L'),
      Iris: opacityOf('Iris_L')
    };
    for (const key of Object.keys(cur)) {
      assert.ok(cur[key] >= prev[key] - 1e-6, key + ' 透明度必须随 eyeOpen 单调不减');
      assert.ok(cur[key] >= 0 && cur[key] <= 1, key + ' 透明度必须在 [0,1]');
    }
    // Iris / EyeWhite 在半睁以上必须完全不透明（否则就是靠淡出而不是靠遮罩）
    if (open >= TUNING.irisFadeHi) assert.equal(cur.Iris, 1, 'Iris 在 fadeHi 之上应完全不透明');
    if (open >= TUNING.eyeWhiteFadeHi) assert.equal(cur.EyeWhite, 1, 'EyeWhite 在 fadeHi 之上应完全不透明');
    if (open >= TUNING.lowerLashFadeHi) assert.equal(cur.LowerLash, 1, 'LowerLash 在 fadeHi 之上应完全不透明');
    prev = cur;
  }

  // half-lid（0.45）：LowerLash 被柔化但仍可见；Iris / EyeWhite 完全不透明
  coreModel.setParameterValueById('ParamEyeLOpen', 0.45);
  coreModel.setParameterValueById('ParamEyeROpen', 0.45);
  engine.applyToDrawables(coreModel, 0);
  const halfLower = opacityOf('LowerLash_L');
  const halfLowerExpected = smoothstep(TUNING.lowerLashFadeLo, TUNING.lowerLashFadeHi, 0.45);
  assert.ok(
    Math.abs(halfLower - halfLowerExpected) < 1e-6,
    'half-lid 时下睫毛透明度应等于 smoothstep 淡出曲线：' + halfLower + ' vs ' + halfLowerExpected
  );
  assert.ok(halfLower > 0 && halfLower < 1, 'half-lid 时下睫毛应被柔化：' + halfLower);
  assert.equal(opacityOf('Iris_L'), 1, 'half-lid 时 Iris 应完全不透明');
  assert.equal(opacityOf('EyeWhite_L'), 1, 'half-lid 时 EyeWhite 应完全不透明');

  // 睁开后完全恢复
  coreModel.setParameterValueById('ParamEyeLOpen', 1);
  coreModel.setParameterValueById('ParamEyeROpen', 1);
  engine.applyToDrawables(coreModel, 0);
  for (const id of FADING) assert.equal(opacityOf(id), 1, id + ' 睁眼后应恢复 1.0');

  // 透明度数组长度必须与部件数一致，且全部有限
  assert.equal(drawables.opacities.length, drawables.ids.length);
  for (let i = 0; i < drawables.opacities.length; i++) {
    assert.ok(Number.isFinite(drawables.opacities[i]), drawables.ids[i] + ' 透明度必须有限');
  }
});

test('上睫毛拱形零缝隙：silent(0.45) 与半闭(0.20) 下睫毛下降量与眼白上缘下降量误差 < 0.003', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  const whiteIdx = indexOf(drawables, 'EyeWhite_L');
  const lashIdx = indexOf(drawables, 'UpperLash_L');
  const restWhite = boundsOf(engine.rest.items[whiteIdx].rest);
  const restLash = boundsOf(engine.rest.items[lashIdx].rest);
  const lashRestPos = engine.rest.items[lashIdx].rest;
  const eye = engine.pivots.eyeL;

  for (const open of [0.45, 0.2]) {
    coreModel.setParameterValueById('ParamEyeLOpen', open);
    coreModel.setParameterValueById('ParamEyeROpen', open);
    engine.applyToDrawables(coreModel, 0);

    const liveWhite = boundsOf(drawables.vertexPositions[whiteIdx]);
    const liveLash = boundsOf(drawables.vertexPositions[lashIdx]);
    const whiteDescent = restWhite.maxY - liveWhite.maxY;
    const lashDescent = restLash.maxY - liveLash.maxY;
    assert.ok(
      Math.abs(lashDescent - whiteDescent) < 0.003,
      'open=' + open + ' 上睫毛上缘应精确跟随眼白上缘：' + lashDescent + ' vs ' + whiteDescent
    );
    assert.ok(
      liveLash.maxY > liveWhite.maxY,
      'open=' + open + ' 上睫毛必须盖住眼白上缘（不留缝隙）：' + liveLash.maxY + ' vs ' + liveWhite.maxY
    );

    // eye.maxY 之上的每个睫毛顶点都按同一个 dyArch 下降（拱形不产生竖向缝隙）
    const live = drawables.vertexPositions[lashIdx];
    let worst = 0;
    let checked = 0;
    for (let k = 0; k < lashRestPos.length; k += 2) {
      if (lashRestPos[k + 1] < eye.maxY - 1e-9) continue;
      const descent = lashRestPos[k + 1] - live[k + 1];
      worst = Math.max(worst, Math.abs(descent - whiteDescent));
      checked += 1;
    }
    assert.ok(checked > 0, '应存在位于 eye.maxY 之上的睫毛顶点');
    assert.ok(
      worst < 0.003,
      'open=' + open + ' 睫毛拱形与眼白上缘的最大偏差应 < 0.003：' + worst
    );
  }

  // 睁眼时完全恢复
  coreModel.setParameterValueById('ParamEyeLOpen', 1);
  coreModel.setParameterValueById('ParamEyeROpen', 1);
  engine.applyToDrawables(coreModel, 0);
  assert.ok(maxDisplacement(lashRestPos, drawables.vertexPositions[lashIdx]) < 1e-6);
});

test('发箍硬戴颅骨：不随 hairFrontSpring 摆动；侧发鬓角根部(t<=0.14)刚性钉在颅骨上', () => {
  // 两个引擎：A 保持静止；B 先用大幅 AngleZ + ParamHairFront 振荡把前发弹簧激发起来，
  // 然后两边用完全相同的参数各跑一帧 dt=0。若某部件依赖弹簧，A/B 必然不同。
  const drawablesA = createSyntheticDrawables();
  const modelA = createSyntheticCoreModel(drawablesA);
  const engineA = createRigEngine();
  engineA.calibrate(modelA);

  const drawablesB = createSyntheticDrawables();
  const modelB = createSyntheticCoreModel(drawablesB);
  const engineB = createRigEngine();
  engineB.calibrate(modelB);

  for (let f = 0; f < 90; f++) {
    modelB.setParameterValueById('ParamAngleZ', f % 2 === 0 ? 30 : -30);
    modelB.setParameterValueById('ParamHairFront', f % 2 === 0 ? 1 : -1);
    modelB.setParameterValueById('ParamHairSide', f % 2 === 0 ? 1 : -1);
    engineB.applyToDrawables(modelB, 1 / 60);
  }
  const excited = engineB.getDebugStats().springs.hairFrontSpring.x;
  assert.ok(Math.abs(excited) > 1e-6, '前发弹簧必须真的被激发：' + excited);

  const POSE = { ParamAngleZ: 0, ParamAngleX: 12, ParamAngleY: 0, ParamHairFront: 0, ParamHairSide: 0 };
  for (const [m, e, d] of [[modelA, engineA, drawablesA], [modelB, engineB, drawablesB]]) {
    for (const id of Object.keys(POSE)) m.setParameterValueById(id, POSE[id]);
    e.applyToDrawables(m, 0);
  }

  const headbandIdx = indexOf(drawablesA, 'Headband');
  const bangIdx = indexOf(drawablesA, 'Bang_C', 1);
  const sideLockIdx = indexOf(drawablesA, 'SideLock_L');
  const faceIdx = indexOf(drawablesA, 'FaceBase');

  const diffOf = (i) => {
    const a = drawablesA.vertexPositions[i];
    const b = drawablesB.vertexPositions[i];
    let worst = 0;
    for (let k = 0; k < a.length; k++) worst = Math.max(worst, Math.abs(a[k] - b[k]));
    return worst;
  };

  // 1) 发箍完全不依赖弹簧（固定在 headbandDepth）
  assert.ok(diffOf(headbandIdx) < 1e-9, '发箍不得随 hairFrontSpring 摆动：' + diffOf(headbandIdx));
  // 对照组：前发确实在摆动，否则上面的断言就是空测
  assert.ok(diffOf(bangIdx) > 1e-6, '前发应受弹簧驱动（对照组）：' + diffOf(bangIdx));
  assert.ok(diffOf(faceIdx) < 1e-9, '脸部同样不应受弹簧影响');

  // 2) 侧发鬓角根部：t <= 0.14 时 w === 0 → 完全不受侧发弹簧影响
  const slRest = engineA.rest.items[sideLockIdx].rest;
  const slBounds = boundsOf(slRest);
  const rootY = slBounds.maxY;
  const span = slBounds.maxY - slBounds.minY;
  const pinned14 = [];
  const pinned05 = [];
  for (let k = 0; k < slRest.length; k += 2) {
    const t = (rootY - slRest[k + 1]) / span;
    if (t <= 0.14) pinned14.push(k);
    if (t <= 0.05) pinned05.push(k);
  }
  assert.ok(pinned14.length > 0 && pinned05.length > 0, '应找到侧发鬓角根部顶点');
  const slLiveA = drawablesA.vertexPositions[sideLockIdx];
  const slLiveB = drawablesB.vertexPositions[sideLockIdx];
  let pinnedWorst = 0;
  for (const k of pinned14) {
    pinnedWorst = Math.max(
      pinnedWorst,
      Math.abs(slLiveA[k] - slLiveB[k]),
      Math.abs(slLiveA[k + 1] - slLiveB[k + 1])
    );
  }
  assert.ok(pinnedWorst < 1e-9, '侧发鬓角根部不得随侧发弹簧摆动：' + pinnedWorst);

  // 3) t <= 0.05 时 depth === headbandDepth → 与发箍经历同一个刚性变换（等距）
  const hbRest = engineA.rest.items[headbandIdx].rest;
  const hbLive = drawablesA.vertexPositions[headbandIdx];
  const hbIdxAll = [];
  for (let k = 0; k < hbRest.length; k += 2) hbIdxAll.push(k);
  for (const ax of [-12, 12]) {
    for (const [m, e, d] of [[modelA, engineA, drawablesA], [modelB, engineB, drawablesB]]) {
      m.setParameterValueById('ParamAngleX', ax);
      e.applyToDrawables(m, 0);
    }
    const live = drawablesA.vertexPositions[sideLockIdx];
    let iso = 0;
    for (const a of pinned05) {
      for (const b of hbIdxAll) {
        const dr = Math.hypot(slRest[a] - hbRest[b], slRest[a + 1] - hbRest[b + 1]);
        const dl = Math.hypot(live[a] - hbLive[b], live[a + 1] - hbLive[b + 1]);
        iso = Math.max(iso, Math.abs(dr - dl));
      }
    }
    assert.ok(iso < 1e-6, 'AngleX=' + ax + ' 侧发根部必须与发箍刚性同动：' + iso);

    // 4) 鬓角根部不得滑出颅骨轮廓：以同处 headbandDepth 的发箍为颅骨参照，
    //    静止时外探多少，live 时最多只允许外探同样多（+ 0.003 的深度过渡余量）
    const skullRest = boundsOf(hbRest);
    const skullLive = boundsOf(drawablesA.vertexPositions[headbandIdx]);
    let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity;
    for (const k of pinned14) {
      pMinX = Math.min(pMinX, live[k]);
      pMaxX = Math.max(pMaxX, live[k]);
      pMinY = Math.min(pMinY, live[k + 1]);
      pMaxY = Math.max(pMaxY, live[k + 1]);
    }
    let rMinX = Infinity, rMaxX = -Infinity, rMinY = Infinity, rMaxY = -Infinity;
    for (const k of pinned14) {
      rMinX = Math.min(rMinX, slRest[k]);
      rMaxX = Math.max(rMaxX, slRest[k]);
      rMinY = Math.min(rMinY, slRest[k + 1]);
      rMaxY = Math.max(rMaxY, slRest[k + 1]);
    }
    const SLACK = 0.003;
    const padX = Math.max(0, rMaxX - skullRest.maxX, skullRest.minX - rMinX) + SLACK;
    const padY = Math.max(0, rMaxY - skullRest.maxY, skullRest.minY - rMinY) + SLACK;
    assert.ok(pMinX >= skullLive.minX - padX, 'AngleX=' + ax + ' 鬓角根部不得滑出颅骨左缘');
    assert.ok(pMaxX <= skullLive.maxX + padX, 'AngleX=' + ax + ' 鬓角根部不得滑出颅骨右缘');
    assert.ok(pMinY >= skullLive.minY - padY, 'AngleX=' + ax + ' 鬓角根部不得滑出颅骨下缘');
    assert.ok(pMaxY <= skullLive.maxY + padY, 'AngleX=' + ax + ' 鬓角根部不得滑出颅骨上缘');
  }
  assertAllFinite(drawablesA, '发箍 / 侧发根部');
});

test('嘴部：闭合时口腔隐藏，张嘴时上下唇分开且口腔展开', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  const insideIdx = indexOf(drawables, 'MouthInside');
  const upperIdx = indexOf(drawables, 'LipUpper');
  const lowerIdx = indexOf(drawables, 'LipLower');
  const restInside = boundsOf(engine.rest.items[insideIdx].rest);
  const restUpper = boundsOf(engine.rest.items[upperIdx].rest);
  const restLower = boundsOf(engine.rest.items[lowerIdx].rest);

  // 闭合
  coreModel.setParameterValueById('ParamMouthOpenY', 0);
  engine.applyToDrawables(coreModel, 0);
  const closedInside = boundsOf(drawables.vertexPositions[insideIdx]);
  const closedRatio = closedInside.height / restInside.height;
  assert.ok(Math.abs(closedRatio - TUNING.mouthClosedScale) < 1e-3, '闭合时口腔应塌缩到 2%：' + closedRatio);
  assert.ok(Math.abs(boundsOf(drawables.vertexPositions[upperIdx]).maxY - restUpper.maxY) < 1e-6);
  assert.ok(Math.abs(boundsOf(drawables.vertexPositions[lowerIdx]).minY - restLower.minY) < 1e-6);

  // 张嘴
  coreModel.setParameterValueById('ParamMouthOpenY', 1);
  engine.applyToDrawables(coreModel, 0);
  const openInside = boundsOf(drawables.vertexPositions[insideIdx]);
  const openUpper = boundsOf(drawables.vertexPositions[upperIdx]);
  const openLower = boundsOf(drawables.vertexPositions[lowerIdx]);
  assert.ok(Math.abs(openInside.height - restInside.height) < 1e-6, '张嘴时口腔应完全展开');
  // 开口靠"上唇下缘上抬 + 下唇上缘下压"形成
  assert.ok(openUpper.minY > restUpper.minY + 1e-4, '上唇下缘应上抬：' + openUpper.minY + ' vs ' + restUpper.minY);
  assert.ok(openLower.maxY < restLower.maxY - 1e-4, '下唇上缘应下压：' + openLower.maxY + ' vs ' + restLower.maxY);
  assert.ok(restLower.maxY - restUpper.minY < openLower.maxY - openUpper.minY + 1, '开口高度应增大');

  // ParamMouthForm 只改变嘴型曲线与宽度，不破坏有限性
  coreModel.setParameterValueById('ParamMouthForm', -1);
  engine.applyToDrawables(coreModel, 0);
  const frownWidth = boundsOf(drawables.vertexPositions[upperIdx]).width;
  coreModel.setParameterValueById('ParamMouthForm', 1);
  engine.applyToDrawables(coreModel, 0);
  const smileWidth = boundsOf(drawables.vertexPositions[upperIdx]).width;
  assert.ok(smileWidth > frownWidth, '正嘴型应比负嘴型更宽');
  assertAllFinite(drawables, '嘴型极端值');
});

test('全部参数取最小/最大值、非法值与任意 dt 组合下顶点始终有限（无 NaN/Infinity）', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  const EXTREMES = [
    ['ParamAngleX', -30, 30],
    ['ParamAngleY', -30, 30],
    ['ParamAngleZ', -30, 30],
    ['ParamBodyAngleX', -10, 10],
    ['ParamBodyAngleY', -10, 10],
    ['ParamBodyAngleZ', -10, 10],
    ['ParamBreath', 0, 1],
    ['ParamEyeLOpen', 0, 1],
    ['ParamEyeROpen', 0, 1],
    ['ParamEyeBallX', -1, 1],
    ['ParamEyeBallY', -1, 1],
    ['ParamBrowLY', -1, 1],
    ['ParamBrowRY', -1, 1],
    ['ParamBrowLAngle', -1, 1],
    ['ParamBrowRAngle', -1, 1],
    ['ParamMouthOpenY', 0, 1],
    ['ParamMouthForm', -1, 1],
    ['ParamHairFront', -1, 1],
    ['ParamHairSide', -1, 1],
    ['ParamHairBack', -1, 1]
  ];

  const dts = [0, 1 / 240, 1 / 60, 1 / 30, 0.05, 5];

  // 单参数极值
  for (const [id, lo, hi] of EXTREMES) {
    for (const v of [lo, hi]) {
      for (const dt of dts) {
        coreModel.setParameterValueById(id, v);
        engine.applyToDrawables(coreModel, dt);
        assertAllFinite(drawables, id + '=' + v + ' dt=' + dt);
      }
    }
    coreModel.setParameterValueById(id, 0);
  }

  // 全最小 / 全最大
  for (const pick of [0, 1]) {
    for (const [id, lo, hi] of EXTREMES) coreModel.setParameterValueById(id, pick === 0 ? lo : hi);
    for (const dt of dts) {
      engine.applyToDrawables(coreModel, dt);
      assertAllFinite(drawables, '全' + (pick === 0 ? '最小' : '最大') + ' dt=' + dt);
    }
  }

  // 确定性伪随机组合 + 连续多帧（驱动弹簧与波纹相位）
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let frame = 0; frame < 400; frame++) {
    for (const [id, lo, hi] of EXTREMES) {
      coreModel.setParameterValueById(id, lo + (hi - lo) * rnd());
    }
    engine.applyToDrawables(coreModel, 1 / 60 + rnd() * 0.05);
    assertAllFinite(drawables, '随机组合 frame=' + frame);
  }

  // 参数读数为 NaN / Infinity / 缺失时也必须安全
  const broken = createSyntheticDrawables();
  const brokenModel = {
    _model: { drawables: broken, parameters: null, update() {} },
    getParameterValueById() {
      return frame0 % 2 === 0 ? NaN : Infinity;
    }
  };
  let frame0 = 0;
  const brokenEngine = createRigEngine();
  assert.equal(brokenEngine.calibrate(brokenModel), true);
  for (frame0 = 0; frame0 < 6; frame0++) {
    assert.equal(brokenEngine.applyToDrawables(brokenModel, 1 / 60), true);
    assertAllFinite(broken, '非法参数读数 frame=' + frame0);
  }
});

test('后发无缝：HairBack_C / _L / _R 共用统一枢轴与纵向跨度，倾斜时重叠顶点零分离', () => {
  const drawables = createSyntheticDrawables();

  // 复现真实模型的错位包围盒：HairBack_C 比 _L / _R 高出一截，且三层 cx 各不相同。
  // 另在三层里塞入完全相同的"探针"顶点，用来直接比对同一 (x0, y0) 的输出。
  const probes = [];
  for (const x of [-0.07, -0.06, 0.06, 0.07]) {
    for (const y of [-0.5, -0.2, 0.1, 0.4, 0.4256]) probes.push(x, y);
  }
  const withProbes = (g) => {
    const out = new Float32Array(g.length + probes.length);
    out.set(g, 0);
    out.set(probes, g.length);
    return out;
  };
  const setPart = (id, g) => {
    const i = drawables.ids.indexOf(id);
    assert.ok(i > -1, '合成模型应包含 ' + id);
    drawables.vertexPositions[i] = withProbes(g);
  };
  setPart('HairBack_C', grid(-0.07, -0.5, 0.07, 0.4993, 5, 7));
  setPart('HairBack_L', grid(0.06, -0.5, 0.2, 0.4256, 5, 7));
  setPart('HairBack_R', grid(-0.2, -0.5, -0.06, 0.4256, 5, 7));

  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  assert.equal(engine.calibrate(coreModel), true);

  // 统一枢轴 / 跨度：跨全部 HAIRBACK 部件取并集，x 取头部枢轴
  const pivots = engine.pivots;
  const idxC = drawables.ids.indexOf('HairBack_C');
  const idxL = drawables.ids.indexOf('HairBack_L');
  const idxR = drawables.ids.indexOf('HairBack_R');
  const restC = engine.rest.items[idxC].rest;
  const liveC = drawables.vertexPositions[idxC];
  const probeStart = restC.length - probes.length;

  // 夹具必须真的复现"三层包围盒错位"，否则本用例会退化成空测
  const bC = boundsOf(restC);
  const bL = boundsOf(engine.rest.items[idxL].rest);
  const bR = boundsOf(engine.rest.items[idxR].rest);
  assert.ok(bC.height > bL.height + 1e-3, 'HairBack_C 应比 _L 高出一截');
  assert.ok(bC.height > bR.height + 1e-3, 'HairBack_C 应比 _R 高出一截');
  assert.ok(Math.abs(bL.cx - bC.cx) > 1e-3 && Math.abs(bR.cx - bC.cx) > 1e-3, '三层 cx 必须各不相同');

  assert.ok(Math.abs(pivots.hairBackMaxY - 0.4993) < 1e-4, '统一顶边应取并集 maxY：' + pivots.hairBackMaxY);
  assert.ok(Math.abs(pivots.hairBackMinY + 0.5) < 1e-4, '统一底边应取并集 minY：' + pivots.hairBackMinY);
  assert.ok(Math.abs(pivots.hairBackPivot.y - pivots.hairBackMaxY) < 1e-9, '枢轴 y 应等于统一顶边');
  assert.ok(Math.abs(pivots.hairBackPivot.x - pivots.head.x) < 1e-9, '枢轴 x 应取头部枢轴');
  assert.ok(Math.abs(pivots.crownY - pivots.hairBackMaxY) < 1e-9, 'crownY 应与统一顶边一致');

  // 极端倾斜 + 连续帧驱动弹簧 / 波纹相位（覆盖 sway、钟摆、波纹、呼吸全部位移项）
  const SCENARIOS = [
    { ParamAngleZ: 30, ParamBodyAngleZ: 10, ParamAngleX: -30, ParamHairBack: 1, ParamBreath: 1 },
    { ParamAngleZ: -30, ParamBodyAngleZ: -10, ParamAngleX: 30, ParamHairBack: -1, ParamBreath: 0 }
  ];
  for (const scenario of SCENARIOS) {
    for (const id of Object.keys(scenario)) coreModel.setParameterValueById(id, scenario[id]);
    for (let f = 0; f < 30; f++) engine.applyToDrawables(coreModel, 1 / 60);

    for (const [name, idx] of [['HairBack_L', idxL], ['HairBack_R', idxR]]) {
      const rest = engine.rest.items[idx].rest;
      const live = drawables.vertexPositions[idx];
      let worst = 0;
      for (let k = probeStart; k < rest.length; k += 2) {
        assert.ok(
          Math.abs(rest[k] - restC[k]) < 1e-7 && Math.abs(rest[k + 1] - restC[k + 1]) < 1e-7,
          '探针静止坐标在三层中应完全一致'
        );
        const dx = Math.abs(live[k] - liveC[k]);
        const dy = Math.abs(live[k + 1] - liveC[k + 1]);
        worst = Math.max(worst, dx, dy);
        assert.ok(
          dx < 1e-6 && dy < 1e-6,
          name + ' 与 HairBack_C 在重叠顶点 (' + rest[k] + ', ' + rest[k + 1] + ') 处分离：' + dx + ' / ' + dy
        );
      }
      assert.ok(worst < 1e-6, name + ' 与 HairBack_C 的最大分离应为零：' + worst);
    }
  }
  assertAllFinite(drawables, '后发倾斜');
});

// ─────────────────────────────────────────────────────────────────────────────
// 真实 Cool_Homura.moc3（经 Cubism Core）
// ─────────────────────────────────────────────────────────────────────────────
const CORE_PATH = fileURLToPath(new URL('../public/vendor/live2dcubismcore.min.js', import.meta.url));
const MOC_PATH = fileURLToPath(
  new URL('../public/assets/live2d/Cool_Homura/Cool_Homura.moc3', import.meta.url)
);

let corePromise = null;

function loadCore() {
  if (corePromise) return corePromise;
  corePromise = (async () => {
    const src = readFileSync(CORE_PATH, 'utf8');
    const sandbox = {
      console,
      Float32Array,
      Int32Array,
      Uint8Array,
      Uint16Array,
      Uint32Array,
      Float64Array,
      WebAssembly,
      Math,
      Date,
      ArrayBuffer,
      DataView,
      TextDecoder,
      performance,
      setTimeout,
      clearTimeout,
      atob: (s) => Buffer.from(s, 'base64').toString('binary'),
      btoa: (s) => Buffer.from(s, 'binary').toString('base64')
    };
    sandbox.self = sandbox;
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.location = { href: 'file:///' };
    sandbox.document = {
      currentScript: { src: 'file:///live2dcubismcore.min.js' },
      createElement: () => ({ setAttribute() {}, style: {} }),
      getElementsByTagName: () => [],
      head: { appendChild() {} },
      body: { appendChild() {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    const core = sandbox.Live2DCubismCore;
    for (let i = 0; i < 250; i++) {
      if (core && core.Moc && core.Model) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    if (!core || !core.Moc || !core.Model) throw new Error('Cubism Core 未在 node 中就绪');
    return core;
  })();
  return corePromise;
}

function wrapNativeModel(model) {
  const params = model.parameters;
  const ids = Array.from(params.ids);
  const index = new Map(ids.map((id, i) => [id, i]));
  return {
    _model: model,
    paramIds: ids,
    getParameterValueById(id) {
      const i = index.get(id);
      return i === undefined ? NaN : params.values[i];
    },
    setParameterValueById(id, v) {
      const i = index.get(id);
      if (i !== undefined) params.values[i] = v;
    }
  };
}

async function loadRealModel() {
  const core = await loadCore();
  const buf = readFileSync(MOC_PATH);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  // wasm 实例化是异步的：Core 的 Moc / Model 命名空间会先于 wasm 就绪出现，
  // 因此这里重试直到真正能建出模型。
  let lastErr = null;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const moc = core.Moc.fromArrayBuffer(ab);
      const model = core.Model.fromMoc(moc);
      if (model && model.drawables && model.parameters) return model;
      lastErr = new Error('Model.fromMoc 返回空');
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw lastErr || new Error('无法从 moc3 建出模型');
}

function drawableIndex(model, id) {
  const ids = Array.from(model.drawables.ids);
  return ids.indexOf(id);
}

test('真实 .moc3：36 个部件、Iris→EyeWhite 原生裁剪遮罩生效、标定后无未识别部件', async (t) => {
  let model;
  try {
    model = await loadRealModel();
  } catch (err) {
    t.skip('Cubism Core 无法在 node 中加载：' + (err && err.message ? err.message : String(err)));
    return;
  }

  const drawables = model.drawables;
  const ids = Array.from(drawables.ids);
  assert.equal(ids.length, 36, '重建后的模型应有 36 个部件');

  // 原生裁剪遮罩：Iris_L -> EyeWhite_L / Iris_R -> EyeWhite_R
  // Cubism 5 Core 的 drawables.masks 是"按部件索引"的 Int32Array 列表。
  const irisL = drawableIndex(model, 'Iris_L');
  const irisR = drawableIndex(model, 'Iris_R');
  const whiteL = drawableIndex(model, 'EyeWhite_L');
  const whiteR = drawableIndex(model, 'EyeWhite_R');
  assert.ok(irisL > -1 && irisR > -1 && whiteL > -1 && whiteR > -1);
  assert.equal(drawables.maskCounts[irisL], 1, 'Iris_L 应有 1 个裁剪遮罩');
  assert.equal(drawables.maskCounts[irisR], 1, 'Iris_R 应有 1 个裁剪遮罩');
  const maskListOf = (i) => {
    const m = drawables.masks[i];
    return m && typeof m.length === 'number' ? Array.from(m) : [];
  };
  assert.deepEqual(maskListOf(irisL), [whiteL], 'Iris_L 的遮罩应为 EyeWhite_L');
  assert.deepEqual(maskListOf(irisR), [whiteR], 'Iris_R 的遮罩应为 EyeWhite_R');
  let maskTotal = 0;
  for (let i = 0; i < drawables.maskCounts.length; i++) maskTotal += drawables.maskCounts[i];
  assert.equal(maskTotal, 2, '全模型只应有这 2 个原生遮罩');

  // 引擎标定
  const coreModel = wrapNativeModel(model);
  const engine = createRigEngine();
  assert.equal(engine.calibrate(coreModel), true);
  const stats = engine.getDebugStats();
  assert.equal(stats.drawableCount, 36);
  assert.deepEqual(stats.unrecognized, [], '36 个部件应全部被识别');
  assert.ok(stats.pivots.waistPivot.y < -0.4, '腰线应在躯干底部：' + stats.pivots.waistPivot.y);
  assert.ok(stats.pivots.eyeCenterL && stats.pivots.eyeCenterR);
  assert.ok(stats.pivots.mouthCenter);
});

test('真实 .moc3：零参数恒等、腰部钉死、眨眼形变/淡出与 dynamicFlags bit 32', async (t) => {
  let model;
  try {
    model = await loadRealModel();
  } catch (err) {
    t.skip('Cubism Core 无法在 node 中加载：' + (err && err.message ? err.message : String(err)));
    return;
  }

  const drawables = model.drawables;
  const coreModel = wrapNativeModel(model);
  const engine = createRigEngine();
  assert.equal(engine.calibrate(coreModel), true);

  // 把全部参数复位到默认值后跑一帧，验证引擎不引入漂移
  const params = model.parameters;
  for (let i = 0; i < params.values.length; i++) params.values[i] = params.defaultValues[i];
  // dynamicFlags 先清零，验证引擎自己置位
  drawables.dynamicFlags.fill(0);
  assert.equal(engine.applyToDrawables(coreModel, 0), true);
  for (let i = 0; i < drawables.ids.length; i++) {
    const id = String(drawables.ids[i]);
    if (IDENTITY_GROUPS.indexOf(id) === -1) continue;
    const d = maxDisplacement(engine.rest.items[i].rest, drawables.vertexPositions[i]);
    assert.ok(d < 1e-6, id + ' 零参数下应保持恒等：' + d);
  }
  for (let i = 0; i < drawables.dynamicFlags.length; i++) {
    assert.equal(drawables.dynamicFlags[i] & 32, 32, String(drawables.ids[i]) + ' 必须置位 bit 32');
  }

  // 腰部钉死（真实躯干底边）
  const torsoIdx = drawableIndex(model, 'Torso');
  const torsoRest = engine.rest.items[torsoIdx].rest;
  const waistY = engine.pivots.waist.y;
  coreModel.setParameterValueById('ParamBodyAngleZ', 10);
  coreModel.setParameterValueById('ParamBodyAngleY', 10);
  coreModel.setParameterValueById('ParamBreath', 1);
  engine.applyToDrawables(coreModel, 0);
  let bottomChecked = 0;
  for (let k = 0; k < torsoRest.length; k += 2) {
    if (Math.abs(torsoRest[k + 1] - waistY) < 1e-5) {
      const dx = Math.abs(drawables.vertexPositions[torsoIdx][k] - torsoRest[k]);
      const dy = Math.abs(drawables.vertexPositions[torsoIdx][k + 1] - torsoRest[k + 1]);
      assert.ok(dx < 1e-5 && dy < 1e-5, '真实模型腰线必须钉死：' + dx + '/' + dy);
      bottomChecked += 1;
    }
  }
  assert.ok(bottomChecked > 0, '应找到真实躯干底边顶点');

  // 眨眼：眼白自上而下闭合、Iris 保持圆、上睫毛整体下移、下睫毛整体上移并淡出
  coreModel.setParameterValueById('ParamBodyAngleZ', 0);
  coreModel.setParameterValueById('ParamBodyAngleY', 0);
  coreModel.setParameterValueById('ParamBreath', 0);
  const whiteL = drawableIndex(model, 'EyeWhite_L');
  const irisL = drawableIndex(model, 'Iris_L');
  const lidL = drawableIndex(model, 'LidUpper_L');
  const upperLashL = drawableIndex(model, 'UpperLash_L');
  const lowerLashL = drawableIndex(model, 'LowerLash_L');
  const restWhite = boundsOf(engine.rest.items[whiteL].rest);
  const restIris = boundsOf(engine.rest.items[irisL].rest);
  const restLid = boundsOf(engine.rest.items[lidL].rest);
  const restUpperLash = boundsOf(engine.rest.items[upperLashL].rest);
  const restLowerLash = boundsOf(engine.rest.items[lowerLashL].rest);
  const eye = engine.pivots.eyeL;

  assert.ok(
    Math.abs(eye.yClose - (restWhite.minY + TUNING.eyeCloseFraction * restWhite.height)) < 1e-6,
    '真实模型 yClose 应为眼白底边起 18%：' + eye.yClose
  );

  // half-lid：Iris 保持圆，靠 EyeWhite 遮罩从上方裁剪
  coreModel.setParameterValueById('ParamEyeLOpen', 0.45);
  coreModel.setParameterValueById('ParamEyeROpen', 0.45);
  engine.applyToDrawables(coreModel, 0);
  const halfIris = boundsOf(drawables.vertexPositions[irisL]);
  const halfWhite = boundsOf(drawables.vertexPositions[whiteL]);
  assert.ok(
    Math.abs(halfIris.height - restIris.height) < 1e-6,
    '真实模型 half-lid 时 Iris 必须保持圆：' + halfIris.height + ' vs ' + restIris.height
  );
  assert.ok(halfWhite.maxY < halfIris.maxY - 1e-4, '真实模型眼白上缘应降到虹膜顶部之下');
  assert.equal(drawables.opacities[irisL], 1, 'half-lid 时 Iris 应完全不透明');
  const halfLowerOpacity = drawables.opacities[lowerLashL];
  const halfLowerExpected = smoothstep(TUNING.lowerLashFadeLo, TUNING.lowerLashFadeHi, 0.45);
  assert.ok(
    Math.abs(halfLowerOpacity - halfLowerExpected) < 1e-6,
    '真实模型 half-lid 时下睫毛透明度应等于 smoothstep 淡出曲线：' + halfLowerOpacity
  );
  assert.ok(halfLowerOpacity > 0 && halfLowerOpacity < 1, 'half-lid 时下睫毛应被柔化：' + halfLowerOpacity);

  // 全闭
  coreModel.setParameterValueById('ParamEyeLOpen', 0);
  coreModel.setParameterValueById('ParamEyeROpen', 0);
  drawables.dynamicFlags.fill(0);
  assert.equal(engine.applyToDrawables(coreModel, 0), true);
  const closedWhite = boundsOf(drawables.vertexPositions[whiteL]);
  const closedIris = boundsOf(drawables.vertexPositions[irisL]);
  const closedLid = boundsOf(drawables.vertexPositions[lidL]);
  const closedUpperLash = boundsOf(drawables.vertexPositions[upperLashL]);
  const closedLowerLash = boundsOf(drawables.vertexPositions[lowerLashL]);

  assert.ok(closedWhite.height < 1e-3, '真实模型闭眼时眼白应塌成薄片：' + closedWhite.height);
  assert.ok(
    Math.abs(closedIris.height - restIris.height) < 1e-6,
    '真实模型闭眼时 Iris 也应保持圆：' + closedIris.height
  );
  assert.ok(closedLid.minY <= eye.yClose + 1e-6, '真实模型上眼睑下缘应到达闭合线');
  assert.ok(Math.abs(closedLid.maxY - restLid.maxY) < 1e-6, '真实模型上眼睑顶边不应上移');
  // 上睫毛：眼白上缘下降多少、睫毛上缘就下降多少（< 0.003），且绝不纵向拉伸
  const closedLashDescent = restUpperLash.maxY - closedUpperLash.maxY;
  const closedWhiteDescent = restWhite.maxY - closedWhite.maxY;
  assert.ok(
    Math.abs(closedLashDescent - closedWhiteDescent) < 0.003,
    '真实模型闭眼时上睫毛拱形应精确跟随眼白上缘：' + closedLashDescent + ' vs ' + closedWhiteDescent
  );
  assert.ok(
    closedUpperLash.maxY > closedWhite.maxY,
    '真实模型上睫毛上缘必须盖住眼白上缘（不留缝隙）：' + closedUpperLash.maxY + ' vs ' + closedWhite.maxY
  );
  assert.ok(
    closedUpperLash.height <= restUpperLash.height + 1e-6,
    '真实模型上睫毛绝不能被纵向拉伸：' + closedUpperLash.height + ' vs ' + restUpperLash.height
  );
  assert.ok(
    closedUpperLash.minY <= eye.yClose + 1e-6 && closedUpperLash.minY > eye.yClose - 0.014,
    '真实模型上睫毛应落在闭合线上：' + closedUpperLash.minY + ' vs ' + eye.yClose
  );
  assert.ok(
    Math.abs(closedLowerLash.height - restLowerLash.height) < 1e-6,
    '真实模型下睫毛应纯平移（不钉死下缘）：' + closedLowerLash.height
  );
  assert.ok(
    closedLowerLash.minY > restLowerLash.minY + 1e-3,
    '真实模型下睫毛应整体上移，不留悬空眼窝'
  );

  // 透明度淡出
  assert.equal(drawables.opacities[irisL], 0, '闭眼时 Iris 透明度应为 0');
  assert.equal(drawables.opacities[whiteL], 0, '闭眼时 EyeWhite 透明度应为 0');
  assert.equal(drawables.opacities[lowerLashL], 0, '闭眼时 LowerLash 透明度应为 0');

  for (let i = 0; i < drawables.dynamicFlags.length; i++) {
    assert.equal(
      drawables.dynamicFlags[i] & DYNAMIC_FLAG.VERTEX_POSITIONS_DID_CHANGE,
      DYNAMIC_FLAG.VERTEX_POSITIONS_DID_CHANGE,
      '闭眼帧也必须置位 bit 32'
    );
  }
  for (const i of [irisL, whiteL, lowerLashL]) {
    assert.equal(
      drawables.dynamicFlags[i] & DYNAMIC_FLAG.OPACITY_DID_CHANGE,
      DYNAMIC_FLAG.OPACITY_DID_CHANGE,
      String(drawables.ids[i]) + ' 闭眼帧必须置位 OpacityDidChange（bit 4）'
    );
  }

  // 睁开后完全恢复
  coreModel.setParameterValueById('ParamEyeLOpen', 1);
  coreModel.setParameterValueById('ParamEyeROpen', 1);
  engine.applyToDrawables(coreModel, 0);
  assert.ok(Math.abs(boundsOf(drawables.vertexPositions[whiteL]).height - restWhite.height) < 1e-6);
  assert.equal(drawables.opacities[irisL], 1, '睁眼后 Iris 透明度应恢复 1.0');
  assert.equal(drawables.opacities[whiteL], 1, '睁眼后 EyeWhite 透明度应恢复 1.0');
  assert.equal(drawables.opacities[lowerLashL], 1, '睁眼后 LowerLash 透明度应恢复 1.0');
});

test('真实 .moc3：上睫毛拱形零缝隙（silent 0.45 / 半闭 0.20）、发箍不随前发弹簧摆动、侧发鬓角根部钉在颅骨上', async (t) => {
  let model;
  let modelB;
  try {
    model = await loadRealModel();
    modelB = await loadRealModel();
  } catch (err) {
    t.skip('Cubism Core 无法在 node 中加载：' + (err && err.message ? err.message : String(err)));
    return;
  }

  const drawables = model.drawables;
  const coreModel = wrapNativeModel(model);
  const engine = createRigEngine();
  assert.equal(engine.calibrate(coreModel), true);

  const params = model.parameters;
  for (let i = 0; i < params.values.length; i++) params.values[i] = params.defaultValues[i];

  const whiteL = drawableIndex(model, 'EyeWhite_L');
  const upperLashL = drawableIndex(model, 'UpperLash_L');
  const restWhite = boundsOf(engine.rest.items[whiteL].rest);
  const restUpperLash = boundsOf(engine.rest.items[upperLashL].rest);
  const lashRestPos = engine.rest.items[upperLashL].rest;
  const eye = engine.pivots.eyeL;

  // ── 1) 上睫毛拱形精确跟随眼白上缘 ─────────────────────────────────────────
  for (const open of [0.45, 0.2]) {
    coreModel.setParameterValueById('ParamEyeLOpen', open);
    coreModel.setParameterValueById('ParamEyeROpen', open);
    engine.applyToDrawables(coreModel, 0);

    const liveWhite = boundsOf(drawables.vertexPositions[whiteL]);
    const liveLash = boundsOf(drawables.vertexPositions[upperLashL]);
    const whiteDescent = restWhite.maxY - liveWhite.maxY;
    const lashDescent = restUpperLash.maxY - liveLash.maxY;
    assert.ok(
      Math.abs(lashDescent - whiteDescent) < 0.003,
      '真实模型 open=' + open + ' 上睫毛上缘应精确跟随眼白上缘：' + lashDescent + ' vs ' + whiteDescent
    );
    assert.ok(
      liveLash.maxY > liveWhite.maxY,
      '真实模型 open=' + open + ' 上睫毛必须盖住眼白上缘（不留缝隙）：' +
        liveLash.maxY + ' vs ' + liveWhite.maxY
    );

    const live = drawables.vertexPositions[upperLashL];
    let worst = 0;
    let checked = 0;
    for (let k = 0; k < lashRestPos.length; k += 2) {
      if (lashRestPos[k + 1] < eye.maxY - 1e-9) continue;
      const descent = lashRestPos[k + 1] - live[k + 1];
      worst = Math.max(worst, Math.abs(descent - whiteDescent));
      checked += 1;
    }
    assert.ok(checked > 0, '真实模型应存在位于 eye.maxY 之上的睫毛顶点');
    assert.ok(
      worst < 0.003,
      '真实模型 open=' + open + ' 睫毛拱形与眼白上缘的最大偏差应 < 0.003：' + worst
    );
  }
  coreModel.setParameterValueById('ParamEyeLOpen', 1);
  coreModel.setParameterValueById('ParamEyeROpen', 1);
  engine.applyToDrawables(coreModel, 0);

  // ── 2) 发箍不随 hairFrontSpring 摆动 / 侧发鬓角根部钉在颅骨上 ─────────────
  const coreModelB = wrapNativeModel(modelB);
  const engineB = createRigEngine();
  assert.equal(engineB.calibrate(coreModelB), true);
  const paramsB = modelB.parameters;
  for (let i = 0; i < paramsB.values.length; i++) paramsB.values[i] = paramsB.defaultValues[i];

  for (let f = 0; f < 90; f++) {
    const sign = f % 2 === 0 ? 1 : -1;
    coreModelB.setParameterValueById('ParamAngleZ', 30 * sign);
    coreModelB.setParameterValueById('ParamHairFront', sign);
    coreModelB.setParameterValueById('ParamHairSide', sign);
    engineB.applyToDrawables(coreModelB, 1 / 60);
  }
  const excited = engineB.getDebugStats().springs.hairFrontSpring.x;
  assert.ok(Math.abs(excited) > 1e-6, '前发弹簧必须真的被激发：' + excited);

  const POSE = ['ParamAngleZ', 'ParamAngleX', 'ParamAngleY', 'ParamHairFront', 'ParamHairSide'];
  for (const id of POSE) {
    coreModel.setParameterValueById(id, 0);
    coreModelB.setParameterValueById(id, 0);
  }
  coreModel.setParameterValueById('ParamAngleX', 12);
  coreModelB.setParameterValueById('ParamAngleX', 12);
  engine.applyToDrawables(coreModel, 0);
  engineB.applyToDrawables(coreModelB, 0);

  const diffOf = (i) => {
    const a = drawables.vertexPositions[i];
    const b = modelB.drawables.vertexPositions[i];
    let worst = 0;
    for (let k = 0; k < a.length; k++) worst = Math.max(worst, Math.abs(a[k] - b[k]));
    return worst;
  };

  const headbandIdx = drawableIndex(model, 'Headband');
  const bangIdx = drawableIndex(model, 'Bang_C');
  const faceIdx = drawableIndex(model, 'FaceBase');
  assert.ok(diffOf(headbandIdx) < 1e-9, '真实模型发箍不得随 hairFrontSpring 摆动：' + diffOf(headbandIdx));
  assert.ok(diffOf(bangIdx) > 1e-6, '真实模型前发应受弹簧驱动（对照组）：' + diffOf(bangIdx));
  assert.ok(diffOf(faceIdx) < 1e-9, '真实模型脸部不应受弹簧影响');

  const hbRest = engine.rest.items[headbandIdx].rest;
  const hbIdxAll = [];
  for (let k = 0; k < hbRest.length; k += 2) hbIdxAll.push(k);

  for (const sideId of ['SideLock_L', 'SideLock_R']) {
    const slIdx = drawableIndex(model, sideId);
    const slRest = engine.rest.items[slIdx].rest;
    const slBounds = boundsOf(slRest);
    const rootY = slBounds.maxY;
    const span = slBounds.maxY - slBounds.minY;
    const pinned14 = [];
    const pinned05 = [];
    for (let k = 0; k < slRest.length; k += 2) {
      const tt = (rootY - slRest[k + 1]) / span;
      if (tt <= 0.14) pinned14.push(k);
      if (tt <= 0.05) pinned05.push(k);
    }
    assert.ok(pinned14.length > 0 && pinned05.length > 0, sideId + ' 应找到鬓角根部顶点');

    for (const ax of [-12, 12]) {
      coreModel.setParameterValueById('ParamAngleX', ax);
      coreModelB.setParameterValueById('ParamAngleX', ax);
      engine.applyToDrawables(coreModel, 0);
      engineB.applyToDrawables(coreModelB, 0);

      const live = drawables.vertexPositions[slIdx];
      const liveB = modelB.drawables.vertexPositions[slIdx];

      // t <= 0.14 → w === 0：完全不受侧发弹簧影响
      let pinnedWorst = 0;
      for (const k of pinned14) {
        pinnedWorst = Math.max(
          pinnedWorst,
          Math.abs(live[k] - liveB[k]),
          Math.abs(live[k + 1] - liveB[k + 1])
        );
      }
      assert.ok(
        pinnedWorst < 1e-9,
        sideId + ' AngleX=' + ax + ' 鬓角根部不得随侧发弹簧摆动：' + pinnedWorst
      );

      // t <= 0.05 → depth === headbandDepth：与发箍经历同一个刚性变换
      const hbLive = drawables.vertexPositions[headbandIdx];
      let iso = 0;
      for (const a of pinned05) {
        for (const b of hbIdxAll) {
          const dr = Math.hypot(slRest[a] - hbRest[b], slRest[a + 1] - hbRest[b + 1]);
          const dl = Math.hypot(live[a] - hbLive[b], live[a + 1] - hbLive[b + 1]);
          iso = Math.max(iso, Math.abs(dr - dl));
        }
      }
      assert.ok(
        iso < 1e-6,
        sideId + ' AngleX=' + ax + ' 鬓角根部必须与发箍刚性同动：' + iso
      );

      // 鬓角根部不得滑出颅骨轮廓：以同处 headbandDepth 的发箍为颅骨参照，
      // 静止时外探多少，live 时最多只允许外探同样多（+ 0.003 的深度过渡余量）
      const skullRest = boundsOf(hbRest);
      const skullLive = boundsOf(drawables.vertexPositions[headbandIdx]);
      let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity;
      for (const k of pinned14) {
        pMinX = Math.min(pMinX, live[k]);
        pMaxX = Math.max(pMaxX, live[k]);
        pMinY = Math.min(pMinY, live[k + 1]);
        pMaxY = Math.max(pMaxY, live[k + 1]);
      }
      let rMinX = Infinity, rMaxX = -Infinity, rMinY = Infinity, rMaxY = -Infinity;
      for (const k of pinned14) {
        rMinX = Math.min(rMinX, slRest[k]);
        rMaxX = Math.max(rMaxX, slRest[k]);
        rMinY = Math.min(rMinY, slRest[k + 1]);
        rMaxY = Math.max(rMaxY, slRest[k + 1]);
      }
      const SLACK = 0.003;
      const padX = Math.max(0, rMaxX - skullRest.maxX, skullRest.minX - rMinX) + SLACK;
      const padY = Math.max(0, rMaxY - skullRest.maxY, skullRest.minY - rMinY) + SLACK;
      assert.ok(
        pMinX >= skullLive.minX - padX && pMaxX <= skullLive.maxX + padX,
        sideId + ' AngleX=' + ax + ' 鬓角根部不得滑出颅骨水平轮廓'
      );
      assert.ok(
        pMinY >= skullLive.minY - padY && pMaxY <= skullLive.maxY + padY,
        sideId + ' AngleX=' + ax + ' 鬓角根部不得滑出颅骨竖直轮廓'
      );
    }
  }
});

test('真实 .moc3：全部参数极值与连续帧下无 NaN/Infinity', async (t) => {
  let model;
  try {
    model = await loadRealModel();
  } catch (err) {
    t.skip('Cubism Core 无法在 node 中加载：' + (err && err.message ? err.message : String(err)));
    return;
  }

  const drawables = model.drawables;
  const coreModel = wrapNativeModel(model);
  const engine = createRigEngine();
  assert.equal(engine.calibrate(coreModel), true);

  const params = model.parameters;
  const ids = Array.from(params.ids);
  const mins = Array.from(params.minimumValues);
  const maxs = Array.from(params.maximumValues);

  for (const pick of [0, 1]) {
    for (let i = 0; i < ids.length; i++) {
      params.values[i] = pick === 0 ? mins[i] : maxs[i];
    }
    for (const dt of [0, 1 / 60, 1 / 30, 0.05]) {
      engine.applyToDrawables(coreModel, dt);
      for (let d = 0; d < drawables.vertexPositions.length; d++) {
        const arr = drawables.vertexPositions[d];
        for (let k = 0; k < arr.length; k++) {
          if (!Number.isFinite(arr[k])) {
            assert.fail(
              '全' + (pick === 0 ? '最小' : '最大') + ' dt=' + dt + '：' + String(drawables.ids[d]) + ' 非有限值'
            );
          }
        }
      }
    }
  }

  // 逐参数极值 + 连续 200 帧随机组合（驱动弹簧 / 波纹相位）
  let seed = 987654321;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let frame = 0; frame < 200; frame++) {
    for (let i = 0; i < ids.length; i++) {
      params.values[i] = mins[i] + (maxs[i] - mins[i]) * rnd();
    }
    engine.applyToDrawables(coreModel, 1 / 60 + rnd() * 0.04);
    for (let d = 0; d < drawables.vertexPositions.length; d++) {
      const arr = drawables.vertexPositions[d];
      for (let k = 0; k < arr.length; k++) {
        if (!Number.isFinite(arr[k])) {
          assert.fail('随机组合 frame=' + frame + '：' + String(drawables.ids[d]) + ' 非有限值');
        }
      }
    }
  }

  // 弹簧状态也必须保持有限
  const springs = engine.getDebugStats().springs;
  for (const key of Object.keys(springs)) {
    assert.ok(Number.isFinite(springs[key].x) && Number.isFinite(springs[key].v), key + ' 状态必须有限');
    assert.ok(Number.isFinite(springs[key].wavePhase));
  }
});

test('UV 越界隐藏：当 HairBack_C 在图集内而某冗余 HairBack 侧片 UV 越界时自动隐藏，UV 全部合法时保持不透明', async (t) => {
  // 1) 合成夹具：全部 UV 合法 -> 三片后发保持 opacity = 1
  const cleanDrawables = createSyntheticDrawables();
  cleanDrawables.vertexUvs = cleanDrawables.vertexPositions.map(() => new Float32Array([0.1, 0.2, 0.5, 0.8]));
  const cleanModel = createSyntheticCoreModel(cleanDrawables);
  const cleanEngine = createRigEngine();
  assert.equal(cleanEngine.calibrate(cleanModel), true);
  cleanDrawables.dynamicFlags.fill(0);
  cleanEngine.applyToDrawables(cleanModel, 0);
  for (const id of ['HairBack_C', 'HairBack_L', 'HairBack_R']) {
    const idx = indexOf(cleanDrawables, id);
    assert.equal(cleanDrawables.opacities[idx], 1, id + ' UV 合法时透明度应保持 1');
  }

  // 2) 合成夹具：HairBack_R UV 越界 -> HairBack_R 自动透明度归 0 且置位 OPACITY_DID_CHANGE，其余两片保持 1
  const oobDrawables = createSyntheticDrawables();
  oobDrawables.vertexUvs = oobDrawables.vertexPositions.map((_, idx) => {
    if (oobDrawables.ids[idx] === 'HairBack_R') {
      return new Float32Array([0.2, 1.15, 0.7, 0.98]);
    }
    return new Float32Array([0.1, 0.2, 0.5, 0.8]);
  });
  const oobModel = createSyntheticCoreModel(oobDrawables);
  const oobEngine = createRigEngine();
  assert.equal(oobEngine.calibrate(oobModel), true);
  oobDrawables.dynamicFlags.fill(0);
  oobEngine.applyToDrawables(oobModel, 0);
  const idxR = indexOf(oobDrawables, 'HairBack_R');
  const idxL = indexOf(oobDrawables, 'HairBack_L');
  const idxC = indexOf(oobDrawables, 'HairBack_C');
  assert.equal(oobDrawables.opacities[idxR], 0, 'UV 越界的 HairBack_R 透明度应归 0');
  assert.equal(
    oobDrawables.dynamicFlags[idxR] & DYNAMIC_FLAG.OPACITY_DID_CHANGE,
    DYNAMIC_FLAG.OPACITY_DID_CHANGE,
    'HairBack_R 必须置位 OpacityDidChange（bit 4）'
  );
  assert.equal(oobDrawables.opacities[idxL], 1, 'HairBack_L 应保持不透明');
  assert.equal(oobDrawables.opacities[idxC], 1, 'HairBack_C 应保持不透明');

  // 3) 真实 Cool_Homura.moc3：HairBack_R 当前 UV 越界，应在 applyToDrawables 后被干净隐藏
  let realModel;
  try {
    realModel = await loadRealModel();
  } catch (err) {
    t.skip('Cubism Core 无法在 node 中加载：' + (err && err.message ? err.message : String(err)));
    return;
  }
  const realCore = wrapNativeModel(realModel);
  const realEngine = createRigEngine();
  assert.equal(realEngine.calibrate(realCore), true);
  realModel.drawables.dynamicFlags.fill(0);
  realEngine.applyToDrawables(realCore, 0);
  const rC = drawableIndex(realModel, 'HairBack_C');
  const rL = drawableIndex(realModel, 'HairBack_L');
  const rR = drawableIndex(realModel, 'HairBack_R');
  assert.equal(realModel.drawables.opacities[rC], 1, '真实模型 HairBack_C 应保持不透明');
  assert.equal(realModel.drawables.opacities[rL], 1, '真实模型 HairBack_L 应保持不透明');
  if (realEngine.rest.byId.HairBack_R.hasOobUv) {
    assert.equal(realModel.drawables.opacities[rR], 0, '真实模型 UV 越界的 HairBack_R 应自动隐藏');
    assert.equal(
      realModel.drawables.dynamicFlags[rR] & DYNAMIC_FLAG.OPACITY_DID_CHANGE,
      DYNAMIC_FLAG.OPACITY_DID_CHANGE
    );
  } else {
    assert.equal(realModel.drawables.opacities[rR], 1, '若 HairBack_R 已重排入图集则应正常显示');
  }
});

test('网格内孔自动缝合：合成夹具 + 真实 Cool_Homura.moc3 SideLock_R 补面 + installRigHook 转发', async (t) => {
  // 1) 合成夹具：外框 0..3 (-1..1)，内孔 4..7 (-0.4..0.4)，8 个三角形构成带方孔的环
  const ringPos = new Float32Array([
    -1, -1, 1, -1, 1, 1, -1, 1,
    -0.4, -0.4, 0.4, -0.4, 0.4, 0.4, -0.4, 0.4
  ]);
  const ringIdx = new Uint16Array([
    0, 1, 4, 1, 5, 4,
    1, 2, 5, 2, 6, 5,
    2, 3, 6, 3, 7, 6,
    3, 0, 7, 0, 4, 7
  ]);
  const sealedRing = sealInteriorMeshHoles(ringPos, ringIdx);
  assert.ok(sealedRing instanceof Uint16Array, '带内孔的环形网格应返回缝合后的 Uint16Array');
  assert.equal(sealedRing.length, ringIdx.length + 6, '方形内孔应正好补充 2 个三角形（6 个索引）');
  for (let i = ringIdx.length; i < sealedRing.length; i += 3) {
    const a = sealedRing[i];
    const b = sealedRing[i + 1];
    const c = sealedRing[i + 2];
    const area2 =
      (ringPos[b * 2] - ringPos[a * 2]) * (ringPos[c * 2 + 1] - ringPos[a * 2 + 1]) -
      (ringPos[b * 2 + 1] - ringPos[a * 2 + 1]) * (ringPos[c * 2] - ringPos[a * 2]);
    assert.ok(area2 > 1e-6, '补面三角形必须保持 Y-up 逆时针正向绕序');
  }
  assert.equal(sealInteriorMeshHoles(ringPos, sealedRing), null, '已缝合网格再次检测应返回 null');

  // 无内孔的正方形双三角形网格应返回 null
  const solidPos = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const solidIdx = new Uint16Array([0, 1, 2, 0, 2, 3]);
  assert.equal(sealInteriorMeshHoles(solidPos, solidIdx), null, '完整网格应返回 null');

  // 2) 真实 Cool_Homura.moc3：仅 SideLock_R 有 1 处内裂缺口（+4 个三角形 / +12 索引）
  let realModel;
  try {
    realModel = await loadRealModel();
  } catch (err) {
    t.skip('Cubism Core 无法在 node 中加载：' + (err && err.message ? err.message : String(err)));
    return;
  }
  const d = realModel.drawables;
  const sealedNames = [];
  for (let i = 0; i < d.count; i++) {
    const name = String(d.ids[i]);
    const res = sealInteriorMeshHoles(d.vertexPositions[i], d.indices[i]);
    if (res) {
      sealedNames.push(name);
      assert.equal(name, 'SideLock_R', '36 个部件中只应修补存在缺口的 SideLock_R');
      const origLen = d.indices[i].length;
      assert.equal(res.length, origLen + 12, 'SideLock_R 应补充 4 个三角形（12 个索引）');
      const pos = d.vertexPositions[i];
      const triSet = new Set();
      for (let t = 0; t < res.length; t += 3) {
        const tri = [res[t], res[t + 1], res[t + 2]].sort((x, y) => x - y).join(',');
        assert.equal(triSet.has(tri), false, '不得产生重复三角形: ' + tri);
        triSet.add(tri);
      }
      for (let t = origLen; t < res.length; t += 3) {
        const a = res[t];
        const b = res[t + 1];
        const c = res[t + 2];
        const area2 =
          (pos[b * 2] - pos[a * 2]) * (pos[c * 2 + 1] - pos[a * 2 + 1]) -
          (pos[b * 2 + 1] - pos[a * 2 + 1]) * (pos[c * 2] - pos[a * 2]);
        assert.ok(area2 > 1e-6, 'SideLock_R 补面三角形应为正向逆时针面积');
      }
      assert.equal(sealInteriorMeshHoles(pos, res), null, '补面后 SideLock_R 不得残留内孔');
    }
  }
  assert.deepEqual(sealedNames, ['SideLock_R']);

  // 3) installRigHook 应包装 coreModel.getDrawableVertexIndexCount / getDrawableVertexIndices
  const core = wrapNativeModel(realModel);
  const sideRIdx = drawableIndex(realModel, 'SideLock_R');
  const sideLIdx = drawableIndex(realModel, 'SideLock_L');
  const origCountR = d.indexCounts[sideRIdx];
  const origCountL = d.indexCounts[sideLIdx];
  core.update = () => {};
  core.getDrawableVertexIndexCount = (idx) => d.indexCounts[idx];
  core.getDrawableVertexIndices = (idx) => d.indices[idx];
  const fakeInternal = {
    coreModel: core,
    update() {}
  };
  const engine = createRigEngine();
  assert.equal(engine.calibrate(d), true);
  assert.equal(installRigHook(fakeInternal, engine), true);
  assert.equal(core.getDrawableVertexIndexCount(sideRIdx), origCountR + 12, 'SideLock_R 索引数量应增加 12');
  assert.equal(core.getDrawableVertexIndices(sideRIdx).length, origCountR + 12);
  assert.equal(core.getDrawableVertexIndexCount(sideLIdx), origCountL, 'SideLock_L 索引数量应保持不变');
  assert.equal(core.getDrawableVertexIndices(sideLIdx), d.indices[sideLIdx], '完整部件应直接透传原始索引数组');
});

// ─────────────────────────────────────────────────────────────────────────────
// 任务 A：全身扩展分组（SKIRT / LEG / HAND）+ skirtSpring 二阶弹簧
// ─────────────────────────────────────────────────────────────────────────────

test('全身分组：SKIRT / LEG / HAND 被 classifyDrawable 正确识别（含左右后缀）', () => {
  assert.equal(classifyDrawable('Skirt').group, GROUP.SKIRT);
  assert.equal(classifyDrawable('Legs').group, GROUP.LEG);
  assert.equal(classifyDrawable('Leg').group, GROUP.LEG);
  assert.equal(classifyDrawable('Hand_L').group, GROUP.HAND);
  assert.equal(classifyDrawable('Hand_R').group, GROUP.HAND);
  assert.equal(classifyDrawable('Hand_L').side, 1);
  assert.equal(classifyDrawable('Hand_R').side, -1);
  // 现有 36 个半身部件的分组不得被新分组影响
  assert.equal(classifyDrawable('Torso').group, GROUP.TORSO);
  assert.equal(classifyDrawable('HairBack_C').group, GROUP.HAIRBACK);
  assert.equal(classifyDrawable('LipUpper').group, GROUP.LIP_UPPER);
  assert.equal(classifyDrawable('Nope').group, GROUP.UNKNOWN);
  // GROUP 必须冻结（只读导出）
  assert.throws(() => {
    'use strict';
    GROUP.SKIRT = 99;
  });
});

test('skirtSpring：作为独立二阶弹簧存在、随上身侧倾摆动、状态始终有限', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  assert.equal(engine.calibrate(coreModel), true);

  // 引擎必须暴露全部 10 条弹簧（含新增的 skirt / hip / wrist 弹簧）
  const springNames = Object.keys(engine.springs).sort();
  assert.deepEqual(springNames, [
    'armSpringL',
    'armSpringR',
    'bowSpring',
    'hairBackSpring',
    'hairFrontSpring',
    'hairSideSpring',
    'hipSpring',
    'skirtSpring',
    'wristSpringL',
    'wristSpringR'
  ]);
  const skirt = engine.springs.skirtSpring;
  assert.equal(skirt.name, 'skirtSpring');
  assert.equal(skirt.omega, TUNING.skirtOmega);
  assert.equal(skirt.zeta, TUNING.skirtZeta);
  assert.ok(skirt.omega > 0 && skirt.zeta > 0);

  // 静止：弹簧保持 0
  engine.applyToDrawables(coreModel, 0);
  assert.equal(skirt.x, 0);

  // 持续上身侧倾 → 裙子弹簧必须被真正激发（否则就是空测）
  for (let f = 0; f < 60; f++) {
    coreModel.setParameterValueById('ParamBodyAngleZ', 10);
    engine.applyToDrawables(coreModel, 1 / 60);
  }
  assert.ok(Math.abs(skirt.x) > 1e-6, '裙子弹簧应随上身侧倾摆动：' + skirt.x);
  assert.ok(Math.abs(skirt.x) <= TUNING.springPositionLimit);
  assert.ok(Number.isFinite(skirt.x) && Number.isFinite(skirt.v));

  // 快速甩动后必须带过冲并最终阻尼收敛（证明是二阶弹簧而不是一阶平滑）
  let peak = 0;
  coreModel.setParameterValueById('ParamBodyAngleZ', -10);
  for (let f = 0; f < 30; f++) {
    engine.applyToDrawables(coreModel, 1 / 60);
    peak = Math.max(peak, Math.abs(skirt.x));
  }
  assert.ok(peak > 0, '甩动应产生可见摆幅：' + peak);
  coreModel.setParameterValueById('ParamBodyAngleZ', 0);
  for (let f = 0; f < 600; f++) engine.applyToDrawables(coreModel, 1 / 60);
  assert.ok(Math.abs(skirt.x) < 1e-3, '释放后应收敛回静止：' + skirt.x);

  // 极端 dt / 参数组合下弹簧状态必须有限
  for (const dt of [0, 1 / 240, 1 / 60, 0.05, 5]) {
    for (const v of [-10, 0, 10, NaN, Infinity]) {
      coreModel.setParameterValueById('ParamBodyAngleZ', v);
      engine.applyToDrawables(coreModel, dt);
      assert.ok(Number.isFinite(skirt.x) && Number.isFinite(skirt.v), 'dt=' + dt + ' v=' + v);
    }
  }

  // 诊断快照必须包含 skirtSpring
  assert.ok(engine.getDebugStats().springs.skirtSpring);
  assert.equal(engine.getDebugStats().springs.skirtSpring.name, 'skirtSpring');
});

// ─────────────────────────────────────────────────────────────────────────────
// 全身扩展：hipSpring / wristSpringL / wristSpringR 的方向一致性与耦合
// ─────────────────────────────────────────────────────────────────────────────

test('全身弹簧：hipSpring 方向一致、wBodyX 激励裙/手臂、wrist 滞后跟随且全程有限', () => {
  function fresh() {
    const drawables = createSyntheticDrawables();
    const coreModel = createSyntheticCoreModel(drawables);
    const engine = createRigEngine();
    assert.equal(engine.calibrate(coreModel), true);
    return { engine, coreModel };
  }

  // (a) 右手倾：ParamBodyAngleX > 0 与 ParamBodyAngleZ < 0 必须同向叠加而不是相消。
  {
    const { engine, coreModel } = fresh();
    const hip = engine.springs.hipSpring;
    assert.equal(hip.name, 'hipSpring');
    assert.equal(hip.omega, TUNING.hipOmega);
    assert.equal(hip.zeta, TUNING.hipZeta);

    coreModel.setParameterValueById('ParamBodyAngleX', 10);
    coreModel.setParameterValueById('ParamBodyAngleZ', -10);
    for (let f = 0; f < 120; f++) engine.applyToDrawables(coreModel, 1 / 60);
    assert.ok(hip.target > 0, '右手倾时 hip 目标应为正（两路输入同号）：' + hip.target);
    assert.ok(hip.x > 0.02, '右手倾时 hipSpring.x 应为正：' + hip.x);
    assert.ok(hip.x <= TUNING.springPositionLimit);
    assert.ok(Number.isFinite(hip.x) && Number.isFinite(hip.v));

    // 极端 dt / 非有限参数组合下必须始终有限
    for (const dt of [0, 1 / 240, 1 / 60, 0.05, 5]) {
      for (const bx of [-10, 0, 10, NaN, Infinity, -Infinity]) {
        for (const bz of [-10, 0, 10, NaN, Infinity, -Infinity]) {
          coreModel.setParameterValueById('ParamBodyAngleX', bx);
          coreModel.setParameterValueById('ParamBodyAngleZ', bz);
          engine.applyToDrawables(coreModel, dt);
          assert.ok(
            Number.isFinite(hip.x) && Number.isFinite(hip.v) && Number.isFinite(hip.target),
            `hipSpring dt=${dt} bx=${bx} bz=${bz}`
          );
        }
      }
    }
  }

  // (b) 快速水平甩动 wBodyX：应直接给裙 / 左右臂设置反号外激励，
  //     产生可见摆幅，并让 skirtSpring.wavePhase 逐帧单调推进。
  {
    const { engine, coreModel } = fresh();
    const { skirtSpring: skirt, armSpringL: armL, armSpringR: armR } = engine.springs;
    for (let f = 0; f < 10; f++) engine.applyToDrawables(coreModel, 1 / 60);

    // 一帧内把 ParamBodyAngleX 从 0 拉到 10 → wBodyX = 400（被角速度上限钳住）
    coreModel.setParameterValueById('ParamBodyAngleX', 10);
    engine.applyToDrawables(coreModel, 1 / 60);
    assert.ok(Math.abs(skirt.external) > 0.1, 'wBodyX 应激发裙摆外激励：' + skirt.external);
    assert.ok(armL.external < -0.1, '左臂外激励应为负：' + armL.external);
    assert.ok(armR.external > 0.1, '右臂外激励应为正：' + armR.external);

    let peakSkirt = 0;
    let peakArmL = 0;
    let peakArmR = 0;
    let prevPhase = skirt.wavePhase;
    for (let f = 0; f < 30; f++) {
      engine.applyToDrawables(coreModel, 1 / 60);
      peakSkirt = Math.max(peakSkirt, Math.abs(skirt.x));
      peakArmL = Math.max(peakArmL, Math.abs(armL.x));
      peakArmR = Math.max(peakArmR, Math.abs(armR.x));
      assert.ok(skirt.wavePhase > prevPhase, 'skirtSpring.wavePhase 应逐帧单调推进');
      prevPhase = skirt.wavePhase;
    }
    assert.ok(peakSkirt > 1e-3, '裙摆应产生可见摆幅：' + peakSkirt);
    assert.ok(peakArmL > 1e-3 && peakArmR > 1e-3, '左右臂应被 wBodyX 激发：' + peakArmL + ' / ' + peakArmR);
    assert.ok(Math.abs(peakArmL - peakArmR) < 1e-3, '左右臂摆幅应接近（仅左右不对称微调）');
    for (const s of [skirt, armL, armR]) {
      assert.ok(Number.isFinite(s.x) && Number.isFinite(s.v) && Number.isFinite(s.wavePhase));
    }
  }

  // (c) wristSpring 以 armSpring 位移为目标做二阶滞后：先滞后、再平滑收敛到 0.85 倍。
  {
    const { engine, coreModel } = fresh();
    const { armSpringL: armL, armSpringR: armR, wristSpringL: wristL, wristSpringR: wristR } = engine.springs;
    assert.equal(wristL.name, 'wristSpringL');
    assert.equal(wristR.name, 'wristSpringR');
    assert.equal(wristL.omega, TUNING.wristOmega);
    assert.equal(wristR.zeta, TUNING.wristZeta);

    coreModel.setParameterValueById('ParamBodyAngleZ', 10);
    const trace = { armL: [], armR: [], wristL: [], wristR: [] };
    for (let f = 0; f < 8; f++) {
      engine.applyToDrawables(coreModel, 1 / 60);
      trace.armL.push(armL.x);
      trace.armR.push(armR.x);
      trace.wristL.push(wristL.x);
      trace.wristR.push(wristR.x);
    }
    for (let f = 0; f < 8; f++) {
      assert.ok(Math.abs(trace.wristL[f]) < Math.abs(trace.armL[f]), '左手腕应滞后于左臂');
      assert.ok(Math.abs(trace.wristR[f]) < Math.abs(trace.armR[f]), '右手腕应滞后于右臂');
      assert.ok(trace.wristL[f] < 0 && trace.armL[f] < 0, '左臂/腕应同向');
      assert.ok(trace.wristR[f] < 0 && trace.armR[f] < 0, '右臂/腕应同向');
      if (f > 0) {
        assert.ok(trace.armL[f] <= trace.armL[f - 1], '左臂应平滑推进');
        assert.ok(trace.wristL[f] <= trace.wristL[f - 1], '左手腕应平滑推进');
        assert.ok(trace.armR[f] <= trace.armR[f - 1], '右臂应平滑推进');
        assert.ok(trace.wristR[f] <= trace.wristR[f - 1], '右手腕应平滑推进');
      }
    }
    for (let f = 0; f < 172; f++) engine.applyToDrawables(coreModel, 1 / 60);
    assert.ok(
      Math.abs(wristL.x - armL.x * TUNING.wristFollow) < 1e-4,
      '左手腕应收敛到 0.85 倍左臂：' + wristL.x + ' vs ' + armL.x * TUNING.wristFollow
    );
    assert.ok(
      Math.abs(wristR.x - armR.x * TUNING.wristFollow) < 1e-4,
      '右手腕应收敛到 0.85 倍右臂：' + wristR.x + ' vs ' + armR.x * TUNING.wristFollow
    );
    for (const s of [armL, armR, wristL, wristR]) {
      assert.ok(Number.isFinite(s.x) && Number.isFinite(s.v), s.name);
    }
  }

  // 三条新弹簧必须进入诊断快照
  const { engine } = fresh();
  const snap = engine.getDebugStats().springs;
  for (const name of ['hipSpring', 'wristSpringL', 'wristSpringR']) {
    assert.ok(snap[name], '诊断快照缺少 ' + name);
    assert.equal(snap[name].name, name);
  }
});

test('只读访问器：springs / params / frame 暴露给 stage.js 且随帧推进', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  assert.equal(engine.calibrate(coreModel), true);

  assert.equal(typeof engine.springs, 'object');
  assert.equal(typeof engine.params, 'object');
  assert.equal(typeof engine.frame, 'object');
  // params 快照必须包含 stage.js 需要的全部键
  for (const key of [
    'ParamAngleX', 'ParamAngleY', 'ParamAngleZ',
    'ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ',
    'ParamBreath', 'ParamEyeLOpen', 'ParamEyeROpen',
    'ParamEyeLSmile', 'ParamEyeRSmile',
    'ParamBrowLForm', 'ParamBrowRForm', 'ParamCheek',
    'ParamMouthOpenY', 'ParamMouthForm', 'ParamMouthWidth',
    'ParamHairFront', 'ParamHairSide', 'ParamHairBack'
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(engine.params, key), 'params 缺少 ' + key);
  }

  // params 随 coreModel 每帧更新
  coreModel.setParameterValueById('ParamBodyAngleZ', 7);
  coreModel.setParameterValueById('ParamBreath', 0.75);
  engine.applyToDrawables(coreModel, 0);
  assert.equal(engine.params.ParamBodyAngleZ, 7);
  assert.equal(engine.params.ParamBreath, 0.75);
  assert.equal(engine.frame.breath, 0.75);
  // 缺失参数安全回落（0），眼睛回落到 1
  assert.equal(engine.params.ParamCheek, 0);
  assert.equal(engine.params.ParamMouthWidth, 0);
  assert.equal(engine.params.ParamEyeLOpen, 1);
});

test('未来原生全身 .moc3：Skirt / Legs / Hand 部件被接管且不产生未识别项', () => {
  const drawables = createSyntheticDrawables();
  // 在合成模型末尾追加三个全身部件（腰线以下 y < -0.5）
  drawables.ids.push('Skirt', 'Legs', 'Hand_L', 'Hand_R');
  drawables.vertexPositions.push(
    grid(-0.16, -0.72, 0.16, -0.5, 5, 5),
    grid(-0.1, -1.3, 0.1, -0.7, 5, 7),
    grid(0.14, -0.62, 0.24, -0.5, 4, 4),
    grid(-0.24, -0.62, -0.14, -0.5, 4, 4)
  );
  drawables.dynamicFlags = new Uint8Array(drawables.ids.length);
  drawables.opacities = new Float32Array(drawables.ids.length).fill(1);
  drawables.maskCounts = new Uint8Array(drawables.ids.length);

  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  assert.equal(engine.calibrate(coreModel), true);
  assert.deepEqual(engine.getDebugStats().unrecognized, [], '全身部件不应落入 UNKNOWN');

  const skirtIdx = indexOf(drawables, 'Skirt');
  const legIdx = indexOf(drawables, 'Legs');
  const handLIdx = indexOf(drawables, 'Hand_L');
  assert.ok(skirtIdx > -1 && legIdx > -1 && handLIdx > -1);

  // 零参数下保持恒等
  engine.applyToDrawables(coreModel, 0);
  for (const i of [skirtIdx, legIdx, handLIdx]) {
    assert.ok(maxDisplacement(engine.rest.items[i].rest, drawables.vertexPositions[i]) < 1e-6);
  }

  // 「腰顶绝不露缝」的正确不变量：裙子顶边必须与躯干底边经历完全相同的变换。
  // 在 Skirt 与 Torso 中放入同一批腰线探针顶点，任何倾角 / 呼吸下都不得分离。
  const waistY = engine.pivots.waist.y;
  const probes = [];
  for (const x of [-0.15, -0.08, 0, 0.08, 0.15]) probes.push(x, waistY);
  const torsoIdx = indexOf(drawables, 'Torso', 1);
  const withProbes = (i) => {
    const base = drawables.vertexPositions[i];
    const out = new Float32Array(base.length + probes.length);
    out.set(base, 0);
    out.set(probes, base.length);
    drawables.vertexPositions[i] = out;
  };
  withProbes(skirtIdx);
  withProbes(torsoIdx);
  const engine2 = createRigEngine();
  assert.equal(engine2.calibrate(coreModel), true);

  const SCENARIOS = [
    { ParamBodyAngleZ: 10, ParamBodyAngleX: 10, ParamBreath: 1 },
    { ParamBodyAngleZ: -10, ParamBodyAngleX: -10, ParamBreath: 0 },
    { ParamBodyAngleZ: 10, ParamBodyAngleY: 10, ParamBreath: 0.5 }
  ];
  for (const scenario of SCENARIOS) {
    for (const id of Object.keys(scenario)) coreModel.setParameterValueById(id, scenario[id]);
    for (let f = 0; f < 30; f++) engine2.applyToDrawables(coreModel, 1 / 60);
    const skirtRest = engine2.rest.items[skirtIdx].rest;
    const torsoRest = engine2.rest.items[torsoIdx].rest;
    const skirtLive = drawables.vertexPositions[skirtIdx];
    const torsoLive = drawables.vertexPositions[torsoIdx];
    const skirtProbeStart = skirtRest.length - probes.length;
    const torsoProbeStart = torsoRest.length - probes.length;
    let worst = 0;
    for (let k = 0; k < probes.length; k += 2) {
      const sx = skirtLive[skirtProbeStart + k];
      const sy = skirtLive[skirtProbeStart + k + 1];
      const tx = torsoLive[torsoProbeStart + k];
      const ty = torsoLive[torsoProbeStart + k + 1];
      worst = Math.max(worst, Math.abs(sx - tx), Math.abs(sy - ty));
    }
    assert.ok(worst < 1e-6, '裙腰顶边必须与躯干底边零分离（绝不露缝）：' + worst);
  }
  assertAllFinite(drawables, '全身部件腰线');

  // 下摆确实被带动（否则上面的"零分离"就是空测）
  let hemMoved = 0;
  const skirtRest = engine2.rest.items[skirtIdx].rest;
  const skirtLive = drawables.vertexPositions[skirtIdx];
  for (let k = 0; k < skirtRest.length - probes.length; k += 2) {
    hemMoved = Math.max(hemMoved, Math.abs(skirtLive[k] - skirtRest[k]));
  }
  assert.ok(hemMoved > 1e-4, '裙摆应随弹簧摆动：' + hemMoved);

  // 双脚钉死：腿部件底边在极端参数下不飘移
  const legRest = engine.rest.items[legIdx].rest;
  const legLive = drawables.vertexPositions[legIdx];
  let footMoved = 0;
  let minY = Infinity;
  for (let k = 0; k < legRest.length; k += 2) minY = Math.min(minY, legRest[k + 1]);
  for (let k = 0; k < legRest.length; k += 2) {
    if (Math.abs(legRest[k + 1] - minY) < 1e-6) {
      footMoved = Math.max(
        footMoved,
        Math.abs(legLive[k] - legRest[k]),
        Math.abs(legLive[k + 1] - legRest[k + 1])
      );
    }
  }
  assert.ok(footMoved < 1e-4, '双脚必须稳稳立住：' + footMoved);

  assertAllFinite(drawables, '全身部件');
});

// ─────────────────────────────────────────────────────────────────────────────
// 任务 B：ParamEyeLSmile/RSmile、ParamBrowLForm/RForm 真正产生顶点形变
// ─────────────────────────────────────────────────────────────────────────────

test('ParamEyeLSmile/RSmile：下眼睑与下睫毛微扬（soft 一眼可辨），闭眼时收敛且不破坏既有眨眼', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  const lidIdx = indexOf(drawables, 'LidLower_L');
  const lashIdx = indexOf(drawables, 'LowerLash_L');
  const whiteIdx = indexOf(drawables, 'EyeWhite_L');
  const restLid = engine.rest.items[lidIdx].rest;
  const restLash = engine.rest.items[lashIdx].rest;
  const restWhite = engine.rest.items[whiteIdx].rest;

  // 睁眼基线（smile = 0 → 恒等）
  engine.applyToDrawables(coreModel, 0);
  assert.ok(maxDisplacement(restLash, drawables.vertexPositions[lashIdx]) < 1e-6);
  assert.ok(maxDisplacement(restLid, drawables.vertexPositions[lidIdx]) < 1e-6);
  assert.ok(maxDisplacement(restWhite, drawables.vertexPositions[whiteIdx]) < 1e-6);

  // soft：ParamEyeLSmile = 0.35 → 下睫毛与下眼睑上缘必须真实上移
  coreModel.setParameterValueById('ParamEyeLSmile', 0.35);
  coreModel.setParameterValueById('ParamEyeRSmile', 0.35);
  engine.applyToDrawables(coreModel, 0);
  const smileLash = boundsOf(drawables.vertexPositions[lashIdx]);
  const smileLid = boundsOf(drawables.vertexPositions[lidIdx]);
  const smileWhite = boundsOf(drawables.vertexPositions[whiteIdx]);
  const baseLash = boundsOf(restLash);
  const baseLid = boundsOf(restLid);
  const baseWhite = boundsOf(restWhite);

  assert.ok(smileLash.maxY > baseLash.maxY + 5e-4, '下睫毛应上拱：' + smileLash.maxY + ' vs ' + baseLash.maxY);
  assert.ok(smileLid.maxY > baseLid.maxY + 5e-4, '下眼睑上缘应上拱：' + smileLid.maxY + ' vs ' + baseLid.maxY);
  assert.ok(smileWhite.minY > baseWhite.minY + 5e-4, '眼白下缘应上拱：' + smileWhite.minY + ' vs ' + baseWhite.minY);
  // 下眼睑下缘必须钉死在脸颊上（不整块平移）
  assert.ok(Math.abs(smileLid.minY - baseLid.minY) < 1e-6, '下眼睑下缘必须锚定');
  // 下睫毛厚度保持（纯平移 + 弧度，不纵向拉伸）
  assert.ok(smileLash.height <= baseLash.height + 1e-6, '下睫毛不得被纵向拉伸');
  // 上缘不得越过眼白上缘（不破坏眼型）
  assert.ok(smileWhite.maxY <= baseWhite.maxY + 1e-6, '微笑不得抬高眼白上缘');
  assert.ok(smileWhite.minY < smileWhite.maxY - 1e-4, '微笑时眼白仍须有开口');

  // 单调性：smile 越大上拱越多
  let prev = -Infinity;
  for (const s of [0, 0.1, 0.2, 0.35, 0.6, 1]) {
    coreModel.setParameterValueById('ParamEyeLSmile', s);
    engine.applyToDrawables(coreModel, 0);
    const cur = boundsOf(drawables.vertexPositions[lashIdx]).maxY;
    assert.ok(cur >= prev - 1e-7, '下睫毛上拱必须随 smile 单调不减：' + s);
    prev = cur;
  }

  // 闭眼时微笑拱起必须收敛到 0（闭眼线不被顶出缝隙）
  coreModel.setParameterValueById('ParamEyeLSmile', 1);
  coreModel.setParameterValueById('ParamEyeRSmile', 1);
  coreModel.setParameterValueById('ParamEyeLOpen', 0);
  coreModel.setParameterValueById('ParamEyeROpen', 0);
  engine.applyToDrawables(coreModel, 0);
  const eye = engine.pivots.eyeL;
  const closedWhite = boundsOf(drawables.vertexPositions[whiteIdx]);
  assert.ok(closedWhite.height < 1e-3, '闭眼 + 微笑时眼白仍应塌成薄片：' + closedWhite.height);
  assert.ok(Math.abs(closedWhite.minY - (eye.yClose - TUNING.eyeSliverHalf)) < 1e-6, '闭眼线不得被微笑顶偏');

  // 恢复：smile = 0 且睁眼 → 完全回到静止姿态
  coreModel.setParameterValueById('ParamEyeLSmile', 0);
  coreModel.setParameterValueById('ParamEyeRSmile', 0);
  coreModel.setParameterValueById('ParamEyeLOpen', 1);
  coreModel.setParameterValueById('ParamEyeROpen', 1);
  engine.applyToDrawables(coreModel, 0);
  for (const [i, rest] of [[lidIdx, restLid], [lashIdx, restLash], [whiteIdx, restWhite]]) {
    assert.ok(maxDisplacement(rest, drawables.vertexPositions[i]) < 1e-6, 'smile=0 应完全复原');
  }
  assertAllFinite(drawables, '眼睑微笑');
});

test('ParamBrowLForm/RForm：uneasy 八字弯折与 resolve 平直凌厉产生真实顶点形变', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  const idxL = indexOf(drawables, 'Brow_L');
  const idxR = indexOf(drawables, 'Brow_R');
  const restL = engine.rest.items[idxL].rest;
  const restR = engine.rest.items[idxR].rest;

  // 眉心（内侧）与眉尾（外侧）的平均高度差：tilt > 0 = 八字（眉心高于眉尾）
  // 取"内侧三分之一"与"外侧三分之一"顶点的平均 y，避免跨行取值造成的假读数。
  const tiltOf = (positions, side) => {
    const b = boundsOf(positions);
    const halfW = b.width > 1e-6 ? b.width * 0.5 : 1;
    let innerSum = 0;
    let innerN = 0;
    let outerSum = 0;
    let outerN = 0;
    for (let k = 0; k < positions.length; k += 2) {
      const inward = side > 0 ? b.cx - positions[k] : positions[k] - b.cx;
      const u = inward / halfW;
      if (u > 0.4) {
        innerSum += positions[k + 1];
        innerN += 1;
      } else if (u < -0.4) {
        outerSum += positions[k + 1];
        outerN += 1;
      }
    }
    if (innerN === 0 || outerN === 0) return 0;
    return innerSum / innerN - outerSum / outerN;
  };

  // 零参数恒等
  engine.applyToDrawables(coreModel, 0);
  assert.ok(maxDisplacement(restL, drawables.vertexPositions[idxL]) < 1e-6);
  assert.ok(maxDisplacement(restR, drawables.vertexPositions[idxR]) < 1e-6);
  const baseTilt = tiltOf(restL, 1);

  // uneasy：Form = -0.35 + Angle = +0.42 → 八字（眉心高于眉尾）
  coreModel.setParameterValueById('ParamBrowLForm', -0.35);
  coreModel.setParameterValueById('ParamBrowRForm', -0.35);
  coreModel.setParameterValueById('ParamBrowLAngle', 0.42);
  coreModel.setParameterValueById('ParamBrowRAngle', 0.42);
  engine.applyToDrawables(coreModel, 0);
  const uneasyTiltL = tiltOf(drawables.vertexPositions[idxL], 1);
  const uneasyTiltR = tiltOf(drawables.vertexPositions[idxR], -1);
  assert.ok(
    uneasyTiltL > baseTilt + 2e-3,
    'uneasy 应把眉毛掰成八字（眉心高于眉尾）：' + uneasyTiltL + ' vs ' + baseTilt
  );
  // 左右镜像对称
  assert.ok(Math.abs(uneasyTiltL - uneasyTiltR) < 1e-5, '左右眉必须镜像对称');
  // Form 必须真的产生位移（与 Angle=0 的纯旋转区分开）
  const uneasyMoved = maxDisplacement(restL, drawables.vertexPositions[idxL]);
  assert.ok(uneasyMoved > 1e-3, 'uneasy 应产生可见顶点位移：' + uneasyMoved);

  // resolve：Form = -0.25 + Angle = -0.38 → 平直凌厉（眉心低于眉尾 + 眉体压平）
  coreModel.setParameterValueById('ParamBrowLForm', -0.25);
  coreModel.setParameterValueById('ParamBrowRForm', -0.25);
  coreModel.setParameterValueById('ParamBrowLAngle', -0.38);
  coreModel.setParameterValueById('ParamBrowRAngle', -0.38);
  engine.applyToDrawables(coreModel, 0);
  const resolveTilt = tiltOf(drawables.vertexPositions[idxL], 1);
  assert.ok(resolveTilt < baseTilt - 2e-3, 'resolve 应压眉（眉心低于眉尾）：' + resolveTilt + ' vs ' + baseTilt);
  // 眉体高度被压平（比纯 Angle 旋转更扁）
  const resolveHeight = boundsOf(drawables.vertexPositions[idxL]).height;
  coreModel.setParameterValueById('ParamBrowLForm', 0);
  coreModel.setParameterValueById('ParamBrowRForm', 0);
  engine.applyToDrawables(coreModel, 0);
  const plainHeight = boundsOf(drawables.vertexPositions[idxL]).height;
  assert.ok(resolveHeight < plainHeight, 'resolve 的 Form 应把眉体压得更扁：' + resolveHeight + ' vs ' + plainHeight);

  // 7 个表情的眉形两两不同（Form / Angle 组合）
  const BROW_CASES = [
    ['neutral', 0, 0],
    ['silent', 0, -0.12],
    ['serious', 0, -0.45],
    ['soft', 0, 0.2],
    ['uneasy', -0.35, 0.42],
    ['resolve', -0.25, -0.38]
  ];
  const seen = new Map();
  for (const [name, form, angle] of BROW_CASES) {
    coreModel.setParameterValueById('ParamBrowLForm', form);
    coreModel.setParameterValueById('ParamBrowRForm', form);
    coreModel.setParameterValueById('ParamBrowLAngle', angle);
    coreModel.setParameterValueById('ParamBrowRAngle', angle);
    engine.applyToDrawables(coreModel, 0);
    const live = drawables.vertexPositions[idxL];
    const sig = Array.from(live).map((v) => v.toFixed(5)).join(',');
    for (const [other, otherSig] of seen) {
      assert.notEqual(sig, otherSig, name + ' 与 ' + other + ' 的眉形必须不同');
    }
    seen.set(name, sig);
    assertAllFinite(drawables, '眉形 ' + name);
  }

  // Form = 0 时完全复原
  coreModel.setParameterValueById('ParamBrowLForm', 0);
  coreModel.setParameterValueById('ParamBrowRForm', 0);
  coreModel.setParameterValueById('ParamBrowLAngle', 0);
  coreModel.setParameterValueById('ParamBrowRAngle', 0);
  engine.applyToDrawables(coreModel, 0);
  assert.ok(maxDisplacement(restL, drawables.vertexPositions[idxL]) < 1e-6);
  assert.ok(maxDisplacement(restR, drawables.vertexPositions[idxR]) < 1e-6);
});

// ─────────────────────────────────────────────────────────────────────────────
// 任务 C：mouthWidth 五元音口型形变
// ─────────────────────────────────────────────────────────────────────────────

test('mouthWidth：sil/A/I/U/E/O 五元音口型在真实顶点上两两可区分', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  const upperIdx = indexOf(drawables, 'LipUpper');
  const lowerIdx = indexOf(drawables, 'LipLower');
  const insideIdx = indexOf(drawables, 'MouthInside');
  const restUpper = engine.rest.items[upperIdx].rest;
  const restLower = engine.rest.items[lowerIdx].rest;
  const restInside = engine.rest.items[insideIdx].rest;

  // 零参数：口型宽窄为 0 时上下唇必须与原有行为完全一致（恒等）；
  // MouthInside 例外 —— 闭嘴时它按设计纵向塌缩到 2%（不在 IDENTITY_GROUPS 内）。
  engine.setMouthWidth(0);
  engine.applyToDrawables(coreModel, 0);
  assert.ok(maxDisplacement(restUpper, drawables.vertexPositions[upperIdx]) < 1e-6);
  assert.ok(maxDisplacement(restLower, drawables.vertexPositions[lowerIdx]) < 1e-6);
  const closedInside = boundsOf(drawables.vertexPositions[insideIdx]);
  assert.ok(
    Math.abs(closedInside.height / boundsOf(restInside).height - TUNING.mouthClosedScale) < 1e-3,
    '闭嘴时口腔仍应塌缩到 2%'
  );
  assert.equal(engine.mouthWidthOverride, 0);

  const VISEMES = {
    sil: { open: 0, form: 0, width: 0 },
    A: { open: 0.82, form: 0.06, width: 0 },
    I: { open: 0.24, form: 0.34, width: 0.85 },
    U: { open: 0.2, form: -0.12, width: -0.85 },
    E: { open: 0.5, form: 0.3, width: 0.5 },
    O: { open: 0.68, form: -0.06, width: -0.6 }
  };

  const shape = {};
  for (const [name, v] of Object.entries(VISEMES)) {
    coreModel.setParameterValueById('ParamMouthOpenY', v.open);
    coreModel.setParameterValueById('ParamMouthForm', v.form);
    engine.setMouthWidth(v.width);
    engine.applyToDrawables(coreModel, 0);
    const upper = boundsOf(drawables.vertexPositions[upperIdx]);
    const lower = boundsOf(drawables.vertexPositions[lowerIdx]);
    const inside = boundsOf(drawables.vertexPositions[insideIdx]);
    shape[name] = {
      lipWidth: upper.width,
      gap: upper.minY - lower.maxY,
      insideHeight: inside.height,
      insideWidth: inside.width,
      aspect: inside.height / (inside.width || 1)
    };
    assertAllFinite(drawables, '口型 ' + name);
  }

  // sil：完全闭嘴（口腔塌缩）
  assert.ok(shape.sil.insideHeight < 1e-3, 'sil 必须闭嘴：' + shape.sil.insideHeight);

  // A：张得最开、宽窄居中
  for (const name of ['I', 'U', 'E', 'O']) {
    assert.ok(shape.A.insideHeight > shape[name].insideHeight, 'A 应张得最开：' + name);
  }

  // I / E 横展，U / O 收圆
  assert.ok(shape.I.lipWidth > shape.A.lipWidth * 1.1, 'I 应明显横展：' + shape.I.lipWidth);
  assert.ok(shape.E.lipWidth > shape.A.lipWidth * 1.05, 'E 应横展：' + shape.E.lipWidth);
  assert.ok(shape.U.lipWidth < shape.A.lipWidth * 0.9, 'U 应明显收圆：' + shape.U.lipWidth);
  assert.ok(shape.O.lipWidth < shape.A.lipWidth * 0.95, 'O 应收圆：' + shape.O.lipWidth);

  // I 比 E 更扁，O 比 U 更开
  assert.ok(shape.I.insideHeight < shape.E.insideHeight, 'I 应比 E 扁');
  assert.ok(shape.O.insideHeight > shape.U.insideHeight, 'O 应比 U 开');
  // U 最"圆"：宽高比最大（纵向相对最饱满）
  assert.ok(shape.U.aspect > shape.I.aspect, 'U 应比 I 更圆');

  // 6 档口型两两不同（真实顶点签名）
  const sigs = new Map();
  for (const name of Object.keys(VISEMES)) {
    const v = VISEMES[name];
    coreModel.setParameterValueById('ParamMouthOpenY', v.open);
    coreModel.setParameterValueById('ParamMouthForm', v.form);
    engine.setMouthWidth(v.width);
    engine.applyToDrawables(coreModel, 0);
    const sig = ['LipUpper', 'LipLower', 'MouthInside']
      .map((id) => Array.from(drawables.vertexPositions[indexOf(drawables, id)]).map((x) => x.toFixed(5)).join(','))
      .join('#');
    for (const [other, otherSig] of sigs) {
      assert.notEqual(sig, otherSig, name + ' 与 ' + other + ' 的口型必须不同');
    }
    sigs.set(name, sig);
  }

  // 保持动漫少女嘴部比例：宽窄变化被钳制，绝不超出下巴边界
  const chinY = engine.pivots.faceBounds.minY;
  for (const w of [-1, -0.5, 0, 0.5, 1]) {
    coreModel.setParameterValueById('ParamMouthOpenY', 1);
    coreModel.setParameterValueById('ParamMouthForm', 0);
    engine.setMouthWidth(w);
    engine.applyToDrawables(coreModel, 0);
    const upper = boundsOf(drawables.vertexPositions[upperIdx]);
    const lower = boundsOf(drawables.vertexPositions[lowerIdx]);
    const restW = boundsOf(restUpper).width;
    assert.ok(upper.width > restW * 0.45 && upper.width < restW * 1.75, '嘴宽必须保持精致比例：' + upper.width);
    assert.ok(lower.minY > chinY, '下唇绝不能超出下巴边界：' + lower.minY + ' vs ' + chinY);
    assert.ok(upper.maxY <= boundsOf(restUpper).maxY + 1e-3, '上唇不得上移出界');
  }

  // setMouthWidth 覆盖与清除
  engine.setMouthWidth(null);
  assert.equal(engine.mouthWidthOverride, null);
  engine.setMouthWidth(NaN);
  assert.equal(engine.mouthWidthOverride, null);
  engine.setMouthWidth(9);
  assert.equal(engine.mouthWidthOverride, 1, '越界值应被钳制');
  engine.setMouthWidth(-9);
  assert.equal(engine.mouthWidthOverride, -1);
  engine.setMouthWidth(0);
});

test('mouthWidth 极值与任意组合下顶点始终有限，且不破坏原有张嘴 / 闭嘴不变量', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  engine.calibrate(coreModel);

  const insideIdx = indexOf(drawables, 'MouthInside');
  const upperIdx = indexOf(drawables, 'LipUpper');
  const lowerIdx = indexOf(drawables, 'LipLower');
  const restInside = boundsOf(engine.rest.items[insideIdx].rest);
  const restUpper = boundsOf(engine.rest.items[upperIdx].rest);
  const restLower = boundsOf(engine.rest.items[lowerIdx].rest);

  // 闭嘴不变量：任何 width 下口腔都必须塌缩（width 不得把嘴"撑开"）
  for (const w of [-1, -0.5, 0, 0.5, 1]) {
    coreModel.setParameterValueById('ParamMouthOpenY', 0);
    coreModel.setParameterValueById('ParamMouthForm', 0);
    engine.setMouthWidth(w);
    engine.applyToDrawables(coreModel, 0);
    const closed = boundsOf(drawables.vertexPositions[insideIdx]);
    assert.ok(
      closed.height / restInside.height < TUNING.mouthClosedScale + 1e-3,
      'width=' + w + ' 闭嘴时口腔必须塌缩：' + closed.height / restInside.height
    );
    assert.ok(Math.abs(boundsOf(drawables.vertexPositions[upperIdx]).maxY - restUpper.maxY) < 1e-6);
    assert.ok(Math.abs(boundsOf(drawables.vertexPositions[lowerIdx]).minY - restLower.minY) < 1e-6);
  }

  // 张嘴不变量：任何 width 下上下唇都必须分开
  for (const w of [-1, -0.5, 0, 0.5, 1]) {
    coreModel.setParameterValueById('ParamMouthOpenY', 1);
    engine.setMouthWidth(w);
    engine.applyToDrawables(coreModel, 0);
    const upper = boundsOf(drawables.vertexPositions[upperIdx]);
    const lower = boundsOf(drawables.vertexPositions[lowerIdx]);
    assert.ok(upper.minY > restUpper.minY + 1e-4, 'width=' + w + ' 上唇下缘应上抬');
    assert.ok(lower.maxY < restLower.maxY - 1e-4, 'width=' + w + ' 下唇上缘应下压');
  }

  // 全部组合下顶点有限
  engine.setMouthWidth(0);
  for (const open of [0, 0.25, 0.5, 0.75, 1]) {
    for (const form of [-1, -0.5, 0, 0.5, 1]) {
      for (const w of [-1, -0.5, 0, 0.5, 1]) {
        coreModel.setParameterValueById('ParamMouthOpenY', open);
        coreModel.setParameterValueById('ParamMouthForm', form);
        engine.setMouthWidth(w);
        for (const dt of [0, 1 / 60, 0.05]) {
          engine.applyToDrawables(coreModel, dt);
          assertAllFinite(drawables, 'open=' + open + ' form=' + form + ' w=' + w);
        }
      }
    }
  }
  engine.setMouthWidth(0);
});

test('全身分件投影锁：projectBackHairPoint / projectBodyPoint / projectArmPoint 与网格形变严格一致', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  assert.equal(engine.calibrate(coreModel), true);

  // 施加极端转头、身倾、呼吸与后发/手臂弹簧激发
  const pose = {
    ParamAngleX: 28,
    ParamAngleY: -18,
    ParamAngleZ: 22,
    ParamBodyAngleX: -9,
    ParamBodyAngleY: 7,
    ParamBodyAngleZ: -8,
    ParamBreath: 0.85,
    ParamHairBack: 1
  };
  for (const [k, v] of Object.entries(pose)) coreModel.setParameterValueById(k, v);
  for (let f = 0; f < 25; f++) engine.applyToDrawables(coreModel, 1 / 60);

  // 1) projectBackHairPoint 与 HairBack_C 每个顶点位移完全一致（零残留滞后）
  const hbIdx = indexOf(drawables, 'HairBack_C');
  const hbRest = engine.rest.items[hbIdx].rest;
  const hbLive = drawables.vertexPositions[hbIdx];
  const out = { x: 0, y: 0 };
  let worstHair = 0;
  for (let k = 0; k < hbRest.length; k += 2) {
    engine.projectBackHairPoint(hbRest[k], hbRest[k + 1], out);
    worstHair = Math.max(worstHair, Math.abs(out.x - hbLive[k]), Math.abs(out.y - hbLive[k + 1]));
  }
  assert.ok(worstHair < 1e-6, 'projectBackHairPoint 必须与 HairBack_C 顶点完全重合：' + worstHair);

  // 2) projectBodyPoint 与 Torso 顶点完全一致
  const torsoIdx = indexOf(drawables, 'Torso');
  const torsoRest = engine.rest.items[torsoIdx].rest;
  const torsoLive = drawables.vertexPositions[torsoIdx];
  let worstTorso = 0;
  for (let k = 0; k < torsoRest.length; k += 2) {
    engine.projectBodyPoint(torsoRest[k], torsoRest[k + 1], out);
    worstTorso = Math.max(worstTorso, Math.abs(out.x - torsoLive[k]), Math.abs(out.y - torsoLive[k + 1]));
  }
  assert.ok(worstTorso < 1e-6, 'projectBodyPoint 必须与 Torso 顶点完全重合：' + worstTorso);

  // 3) projectArmPoint 与 ShoulderArm_L / ShoulderArm_R 顶点完全一致
  for (const [id, side] of [['ShoulderArm_L', 1], ['ShoulderArm_R', -1]]) {
    const idx = indexOf(drawables, id);
    const rest = engine.rest.items[idx].rest;
    const live = drawables.vertexPositions[idx];
    let worstArm = 0;
    for (let k = 0; k < rest.length; k += 2) {
      engine.projectArmPoint(side, rest[k], rest[k + 1], out);
      worstArm = Math.max(worstArm, Math.abs(out.x - live[k]), Math.abs(out.y - live[k + 1]));
    }
    assert.ok(worstArm < 1e-6, id + ' projectArmPoint 必须与手臂顶点完全重合：' + worstArm);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 统一全身模型：setHiddenDrawables（只关渲染，标定 / 枢轴 / 投影 100% 保持）
// ─────────────────────────────────────────────────────────────────────────────

test('统一全身模型：setHiddenDrawables 隐藏指定 .moc3 部件的渲染，但标定 / 投影照常工作，解除后完全恢复', () => {
  const drawables = createSyntheticDrawables();
  const coreModel = createSyntheticCoreModel(drawables);
  const engine = createRigEngine();
  assert.equal(engine.calibrate(coreModel), true);

  // 默认空集合：既有行为 100% 不变
  assert.equal(engine.hiddenDrawableCount, 0);
  assert.deepEqual(engine.getDebugStats().hiddenDrawables, []);

  const pose = {
    ParamAngleX: 26,
    ParamAngleY: -14,
    ParamAngleZ: 21,
    ParamBodyAngleX: -8,
    ParamBodyAngleY: 6,
    ParamBodyAngleZ: -7,
    ParamBreath: 0.8,
    ParamHairBack: 1
  };
  for (const [k, v] of Object.entries(pose)) coreModel.setParameterValueById(k, v);
  for (let f = 0; f < 25; f++) engine.applyToDrawables(coreModel, 1 / 60);

  const hideIds = ['Torso', 'ShoulderArm_L', 'ShoulderArm_R', 'HairBack_C'];
  const keepIds = ['Collar_L', 'Bow', 'Neck', 'FaceBase', 'SideLock_L'];

  // 1) 隐藏：opacity = 0 + OpacityDidChange
  engine.setHiddenDrawables(hideIds);
  assert.equal(engine.hiddenDrawableCount, hideIds.length);
  assert.deepEqual(engine.getDebugStats().hiddenDrawables.slice().sort(), hideIds.slice().sort());
  drawables.dynamicFlags.fill(0);
  engine.applyToDrawables(coreModel, 1 / 60);
  for (const id of hideIds) {
    for (let occ = 0; occ < drawables.ids.length; occ++) {
      const i = indexOf(drawables, id, occ);
      if (i < 0) break;
      assert.equal(drawables.opacities[i], 0, id + ' 应被隐藏');
      assert.ok(
        (drawables.dynamicFlags[i] & DYNAMIC_FLAG.OPACITY_DID_CHANGE) !== 0,
        id + ' 必须置位 OpacityDidChange'
      );
    }
  }
  for (const id of keepIds) {
    const i = indexOf(drawables, id);
    assert.equal(drawables.opacities[i], 1, id + ' 不应被隐藏');
  }

  // 2) 隐藏期间：标定 / 枢轴 / project*Point 仍然 100% 生效（投影锁 < 1e-6）
  const out = { x: 0, y: 0 };
  const torsoIdx = indexOf(drawables, 'Torso', 1); // 第二次出现的是真实 Torso
  const torsoRest = engine.rest.items[torsoIdx].rest;
  const torsoLive = drawables.vertexPositions[torsoIdx];
  let worstTorso = 0;
  for (let k = 0; k < torsoRest.length; k += 2) {
    engine.projectBodyPoint(torsoRest[k], torsoRest[k + 1], out);
    worstTorso = Math.max(worstTorso, Math.abs(out.x - torsoLive[k]), Math.abs(out.y - torsoLive[k + 1]));
  }
  assert.ok(worstTorso < 1e-6, '隐藏后 projectBodyPoint 仍须与 Torso 顶点重合：' + worstTorso);

  for (const [id, side] of [['ShoulderArm_L', 1], ['ShoulderArm_R', -1]]) {
    const idx = indexOf(drawables, id);
    const rest = engine.rest.items[idx].rest;
    const live = drawables.vertexPositions[idx];
    let worst = 0;
    for (let k = 0; k < rest.length; k += 2) {
      engine.projectArmPoint(side, rest[k], rest[k + 1], out);
      worst = Math.max(worst, Math.abs(out.x - live[k]), Math.abs(out.y - live[k + 1]));
    }
    assert.ok(worst < 1e-6, '隐藏后 projectArmPoint 仍须与 ' + id + ' 重合：' + worst);
  }

  const hbIdx = indexOf(drawables, 'HairBack_C');
  const hbRest = engine.rest.items[hbIdx].rest;
  const hbLive = drawables.vertexPositions[hbIdx];
  let worstHair = 0;
  for (let k = 0; k < hbRest.length; k += 2) {
    engine.projectBackHairPoint(hbRest[k], hbRest[k + 1], out);
    worstHair = Math.max(worstHair, Math.abs(out.x - hbLive[k]), Math.abs(out.y - hbLive[k + 1]));
  }
  assert.ok(worstHair < 1e-6, '隐藏后 projectBackHairPoint 仍须与 HairBack_C 重合：' + worstHair);

  // 被隐藏的部件依旧在逐帧形变（位移场没有停摆）
  assert.ok(maxDisplacement(torsoRest, torsoLive) > 1e-3, '隐藏只关渲染，顶点形变必须继续');
  assertAllFinite(drawables, '隐藏期间');

  // 3) 解除隐藏：原生透明度必须被写回（否则 opacity = 0 会永久留在缓冲里）
  engine.setHiddenDrawables(null);
  assert.equal(engine.hiddenDrawableCount, 0);
  drawables.dynamicFlags.fill(0);
  engine.applyToDrawables(coreModel, 1 / 60);
  for (const id of hideIds) {
    for (let occ = 0; occ < drawables.ids.length; occ++) {
      const i = indexOf(drawables, id, occ);
      if (i < 0) break;
      assert.equal(drawables.opacities[i], 1, id + ' 解除隐藏后应恢复原生透明度');
      assert.ok(
        (drawables.dynamicFlags[i] & DYNAMIC_FLAG.OPACITY_DID_CHANGE) !== 0,
        id + ' 恢复时必须置位 OpacityDidChange'
      );
    }
  }

  // 4) setHiddenDrawables(true) 使用默认的半身部件清单
  engine.setHiddenDrawables(true);
  for (const id of ['HairBack_C', 'HairBack_L', 'HairBack_R', 'Torso', 'ShoulderArm_L', 'ShoulderArm_R']) {
    assert.ok(engine.hiddenDrawables.has(id), '默认清单应包含 ' + id);
  }
  // 非法输入一律清空
  for (const bad of [false, null, undefined, 0, 'Torso', NaN, {}]) {
    engine.setHiddenDrawables(bad);
    assert.equal(engine.hiddenDrawableCount, 0, '非法输入应清空：' + String(bad));
  }
});
