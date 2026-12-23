import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createMeshGrid,
  computeFullbodyHipMotion,
  deformLegsMesh,
  deformSkirtMesh,
  deformHandMesh,
  deformHairBackLowerMesh,
  FULLBODY_TUNING as T
} from './fullbody_mesh.js';

// ─────────────────────────────────────────────────────────────────────────────
// 工具
// ─────────────────────────────────────────────────────────────────────────────

function assertAllFinite(out, label) {
  for (let k = 0; k < out.length; k++) {
    assert.ok(Number.isFinite(out[k]), `${label}: 第 ${k} 个分量非有限 (${out[k]})`);
  }
}

function maxRestDelta(grid, out) {
  let m = 0;
  for (let i = 0; i < grid.vertexCount; i++) {
    m = Math.max(
      m,
      Math.abs(out[i * 2] - grid.restX[i]),
      Math.abs(out[i * 2 + 1] - grid.restY[i])
    );
  }
  return m;
}

const identityBody = (x, y, out) => {
  out.x = x;
  out.y = y;
  return out;
};
const identityArm = (side, x, y, out) => {
  out.x = x;
  out.y = y;
  return out;
};

// ─────────────────────────────────────────────────────────────────────────────
// 网格
// ─────────────────────────────────────────────────────────────────────────────

test('createMeshGrid：顶点数、四角坐标、u/v 范围', () => {
  const box = { x: 100, y: 2000, w: 400, h: 300 };
  const segsX = 4;
  const segsY = 6;
  const g = createMeshGrid(box, segsX, segsY);

  assert.equal(g.vertexCount, (segsX + 1) * (segsY + 1));
  assert.equal(g.cols, segsX + 1);
  assert.equal(g.rows, segsY + 1);
  assert.equal(g.restX.length, g.vertexCount);
  assert.equal(g.restY.length, g.vertexCount);
  assert.equal(g.u.length, g.vertexCount);
  assert.equal(g.v.length, g.vertexCount);

  // 行主序：i = row * cols + col
  const last = g.vertexCount - 1;
  assert.equal(g.restX[0], box.x);
  assert.equal(g.restY[0], box.y);
  assert.equal(g.restX[segsX], box.x + box.w);
  assert.equal(g.restY[segsX], box.y);
  assert.equal(g.restX[segsY * g.cols], box.x);
  assert.equal(g.restY[segsY * g.cols], box.y + box.h);
  assert.equal(g.restX[last], box.x + box.w);
  assert.equal(g.restY[last], box.y + box.h);
  assert.equal(g.u[0], 0);
  assert.equal(g.v[0], 0);
  assert.equal(g.u[last], 1);
  assert.equal(g.v[last], 1);
  for (let i = 0; i < g.vertexCount; i++) {
    assert.ok(g.u[i] >= 0 && g.u[i] <= 1, 'u 越界：' + g.u[i]);
    assert.ok(g.v[i] >= 0 && g.v[i] <= 1, 'v 越界：' + g.v[i]);
  }

  // 退化输入仍生成最小可用网格
  const d = createMeshGrid(null, NaN, -5);
  assert.equal(d.vertexCount, 4);
  assert.equal(d.cols, 2);
  assert.equal(d.rows, 2);
});

// ─────────────────────────────────────────────────────────────────────────────
// 零参数恒等
// ─────────────────────────────────────────────────────────────────────────────

test('零参数恒等：五个形变函数逐顶点严格回到静止坐标 (<1e-6)', () => {
  const g = createMeshGrid({ x: 100, y: 2000, w: 400, h: 300 }, 4, 6);

  const m = computeFullbodyHipMotion({}, {}, 2300, 2048);
  for (const key of ['hipShiftX', 'hipShiftY', 'hipRoll', 'kneeFlex', 'contrapposto', 'hipVelocity']) {
    assert.ok(Math.abs(m[key]) < 1e-6, key + ' 应静止，实际 ' + m[key]);
  }
  assert.ok(Math.abs(m.legHeight - Math.max(400, 2300 - 2048)) < 1e-6);

  const legs = deformLegsMesh(g, {});
  assert.ok(maxRestDelta(g, legs) < 1e-6, 'deformLegsMesh 零参数应恒等：' + maxRestDelta(g, legs));
  assertAllFinite(legs, 'legs');

  const skirt = deformSkirtMesh(g, {}, identityBody);
  assert.ok(maxRestDelta(g, skirt) < 1e-6, 'deformSkirtMesh 零参数应恒等：' + maxRestDelta(g, skirt));
  assertAllFinite(skirt, 'skirt');

  const hand = deformHandMesh(g, 1, {}, identityArm);
  assert.ok(maxRestDelta(g, hand) < 1e-6, 'deformHandMesh 零参数应恒等：' + maxRestDelta(g, hand));
  assertAllFinite(hand, 'hand');

  const hair = deformHairBackLowerMesh(g, {}, identityBody);
  assert.ok(maxRestDelta(g, hair) < 1e-6, 'deformHairBackLowerMesh 零参数应恒等：' + maxRestDelta(g, hair));
  assertAllFinite(hair, 'hair');
});

// ─────────────────────────────────────────────────────────────────────────────
// 方向一致性与归一化
// ─────────────────────────────────────────────────────────────────────────────

test('髋部方向一致性：hipSpring.x 同号驱动 hipShiftX / hipRoll，ParamBodyAngleY 按 /10 归一化', () => {
  const soleY = 2300;
  const waistY = 2048;

  const right = computeFullbodyHipMotion({}, { hipSpring: { x: 0.05, v: 0 } }, soleY, waistY);
  assert.ok(right.hipShiftX > 0, 'hip.x>0 → hipShiftX>0：' + right.hipShiftX);
  assert.ok(right.hipRoll > 0, 'hip.x>0 → hipRoll>0（PIXI Y 向下，正为顺时针右倾）：' + right.hipRoll);

  const left = computeFullbodyHipMotion({}, { hipSpring: { x: -0.05, v: 0 } }, soleY, waistY);
  assert.ok(left.hipShiftX < 0, 'hip.x<0 → hipShiftX<0：' + left.hipShiftX);
  assert.ok(left.hipRoll < 0, 'hip.x<0 → hipRoll<0：' + left.hipRoll);

  const sat = computeFullbodyHipMotion({}, { hipSpring: { x: 10, v: 0 } }, soleY, waistY);
  assert.ok(Math.abs(sat.hipShiftX - T.hipShiftMax) < 1e-9);
  assert.ok(Math.abs(sat.hipRoll - T.hipRollMax) < 1e-9);

  // ParamBodyAngleY = 5 → 归一化到 0.5 → 只下沉 7px，而不是饱和到 24px
  const m5 = computeFullbodyHipMotion({ ParamBodyAngleY: 5 }, {}, soleY, waistY);
  const m10 = computeFullbodyHipMotion({ ParamBodyAngleY: 10 }, {}, soleY, waistY);
  assert.ok(Math.abs(m5.hipShiftY) < 15, 'ParamBodyAngleY=5 应为中度下沉：' + m5.hipShiftY);
  assert.ok(Math.abs(m10.hipShiftY) < 15, 'ParamBodyAngleY=10 应为中度下沉：' + m10.hipShiftY);
  assert.ok(
    Math.abs(m10.hipShiftY - 2 * m5.hipShiftY) < 1e-6,
    '5→10 应线性翻倍，证明 /10 归一化且未提前饱和'
  );
  const m100 = computeFullbodyHipMotion({ ParamBodyAngleY: 100 }, {}, soleY, waistY);
  assert.ok(Math.abs(m100.hipShiftY - m10.hipShiftY) < 1e-6, '超范围应钳到 10');
  const mNeg = computeFullbodyHipMotion({ ParamBodyAngleY: -5 }, {}, soleY, waistY);
  assert.ok(Math.abs(mNeg.hipShiftY + m5.hipShiftY) < 1e-6, 'Y 轴应上下对称');
});

// ─────────────────────────────────────────────────────────────────────────────
// 鞋底钉死
// ─────────────────────────────────────────────────────────────────────────────

test('鞋底钉死：极端髋部位移下鞋底零滑移，髋顶平滑随动，膝部呈 S 形与 contrapposto', () => {
  const box = { x: 800, y: 2000, w: 448, h: 300 };
  // 纵向步长 50px：鞋底带 (soleY-25, soleY] 内没有中间顶点，底部只有钉死的那一行
  const g = createMeshGrid(box, 8, 6);
  const soleY = box.y + box.h; // 2300
  const hipShiftX = 72;
  const hipRoll = 0.085;
  const contra = 1;
  const base = {
    hipShiftX,
    hipShiftY: 0,
    hipRoll,
    kneeFlex: hipShiftX * T.kneeGain,
    contrapposto: contra,
    waistX: 1024,
    waistY: 2048,
    soleY,
    centerX: 1024,
    bodyYaw: 0
  };
  const flexed = deformLegsMesh(g, base);
  const neutral = deformLegsMesh(g, { ...base, contrapposto: 0 });
  assertAllFinite(flexed, 'legs flexed');

  // (1) 鞋底带 y >= soleY - 25 完全钉死
  let bottomCount = 0;
  for (let i = 0; i < g.vertexCount; i++) {
    if (g.restY[i] >= soleY - T.legPlantBand) {
      bottomCount++;
      assert.ok(Math.abs(flexed[i * 2] - g.restX[i]) < 0.01, '鞋底 x 滑移：' + i);
      assert.ok(Math.abs(flexed[i * 2 + 1] - g.restY[i]) < 0.01, '鞋底 y 滑移：' + i);
    }
  }
  assert.ok(bottomCount > 0, '样本应包含鞋底带顶点');

  // (2) 髋顶随髋右移，且随 x 单调平滑（绕腰线旋转）
  const topShift = [];
  for (let c = 0; c < g.cols; c++) {
    const d = flexed[c * 2] - g.restX[c];
    assert.ok(d > 20, '髋顶应随髋明显右移：' + d);
    topShift.push(d);
  }
  for (let c = 1; c < topShift.length; c++) {
    assert.ok(topShift[c] <= topShift[c - 1] + 1e-4, '髋顶位移应平滑单调');
  }

  // (3) 膝部（t=0.5, y=2150）：contrapposto 使左右膝反向让位，形成 S 曲线
  const kneeRow = 3; // y=2150 → t=(2300-2150)/300=0.5
  let leftFound = false;
  let rightFound = false;
  for (let c = 0; c < g.cols; c++) {
    const i = kneeRow * g.cols + c;
    const dx = flexed[i * 2] - neutral[i * 2];
    const dy = flexed[i * 2 + 1] - neutral[i * 2 + 1];
    if (g.u[i] < 0.5) {
      leftFound = true;
      assert.ok(dx < -1, '放松腿膝盖应反向让位：' + dx);
      assert.ok(dy > 1, '放松腿膝盖应下沉：' + dy);
    } else {
      rightFound = true;
      assert.ok(dx > 1, '承重腿膝盖应外展：' + dx);
      assert.ok(dy > 0.5, '承重腿膝盖应有轻微下沉：' + dy);
    }
  }
  assert.ok(leftFound && rightFound, '膝行应同时包含左右腿顶点');

  // (4) S 曲线两端归零：髋顶与鞋底的 contrapposto 差异必须消失
  for (const r of [0, g.rows - 1]) {
    for (let c = 0; c < g.cols; c++) {
      const i = r * g.cols + c;
      assert.ok(Math.abs(flexed[i * 2] - neutral[i * 2]) < 0.01, 'S 曲线髋顶端未归零');
      assert.ok(Math.abs(flexed[i * 2 + 1] - neutral[i * 2 + 1]) < 0.01, 'S 曲线髋顶端未归零');
    }
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 接缝焊接
// ─────────────────────────────────────────────────────────────────────────────

test('裙摆接缝：腰线以上逐顶点等于 projectBodyCanvasFn', () => {
  // 整数网格步长，避免 Float32 输出与双精度期望值之间出现 >1e-5 的舍入差
  const g = createMeshGrid({ x: 800, y: 2000, w: 448, h: 300 }, 8, 12);
  const waistY = 2150;
  const project = (x, y, out) => {
    out.x = x + 3.25;
    out.y = y - 7.75;
    return out;
  };
  const out = deformSkirtMesh(g, { waistX: 1024, waistY }, project);
  let seen = 0;
  for (let i = 0; i < g.vertexCount; i++) {
    if (g.restY[i] <= waistY) {
      seen++;
      assert.ok(Math.abs(out[i * 2] - (g.restX[i] + 3.25)) < 1e-5, '裙摆接缝 x 缝隙：' + i);
      assert.ok(Math.abs(out[i * 2 + 1] - (g.restY[i] - 7.75)) < 1e-5, '裙摆接缝 y 缝隙：' + i);
    }
  }
  assert.ok(seen > 0, '样本应包含腰线以上顶点');
  assertAllFinite(out, 'skirt seam');
});

test('手部接缝：袖口以上逐顶点等于 projectArmCanvasFn(side, ...)', () => {
  // 整数网格步长，避免 Float32 输出与双精度期望值之间出现 >1e-5 的舍入差
  const g = createMeshGrid({ x: 900, y: 1950, w: 248, h: 300 }, 8, 12);
  const cuffY = 2050;
  for (const side of [1, -1]) {
    const project = (s, x, y, out) => {
      out.x = x + s * 2.5;
      out.y = y + 5.25;
      return out;
    };
    const out = deformHandMesh(g, side, { cuffY }, project);
    let seen = 0;
    for (let i = 0; i < g.vertexCount; i++) {
      if (g.restY[i] <= cuffY) {
        seen++;
        assert.ok(Math.abs(out[i * 2] - (g.restX[i] + side * 2.5)) < 1e-5, '手部接缝 x 缝隙：' + i);
        assert.ok(Math.abs(out[i * 2 + 1] - (g.restY[i] + 5.25)) < 1e-5, '手部接缝 y 缝隙：' + i);
      }
    }
    assert.ok(seen > 0, '样本应包含袖口以上顶点');
    assertAllFinite(out, 'hand seam side=' + side);
  }
});

test('后发下段接缝：接缝以上逐顶点焊接，且零位移时接缝以下 0 拉伸', () => {
  const g = createMeshGrid({ x: 700, y: 2000, w: 648, h: 300 }, 6, 12);
  const seamY = 2150;
  const project = (x, y, out) => {
    out.x = x + 1.5;
    out.y = y - 2.25;
    return out;
  };
  const out = deformHairBackLowerMesh(g, { seamY }, project);
  let seen = 0;
  for (let i = 0; i < g.vertexCount; i++) {
    if (g.restY[i] <= seamY) {
      seen++;
      assert.ok(Math.abs(out[i * 2] - (g.restX[i] + 1.5)) < 1e-5, '后发接缝 x 缝隙：' + i);
      assert.ok(Math.abs(out[i * 2 + 1] - (g.restY[i] - 2.25)) < 1e-5, '后发接缝 y 缝隙：' + i);
    }
  }
  assert.ok(seen > 0, '样本应包含接缝以上顶点');
  assertAllFinite(out, 'hair seam');

  // 零位移场（identity project）：接缝以下不得被切线外推拉伸
  const still = deformHairBackLowerMesh(g, { seamY }, identityBody);
  let below = 0;
  for (let i = 0; i < g.vertexCount; i++) {
    if (g.restY[i] > seamY) {
      below++;
      assert.ok(Math.abs(still[i * 2] - g.restX[i]) < 1e-5, '零位移下段 x 拉伸：' + i);
      assert.ok(Math.abs(still[i * 2 + 1] - g.restY[i]) < 1e-5, '零位移下段 y 拉伸：' + i);
    }
  }
  assert.ok(below > 0, '样本应包含接缝以下顶点');
});

// ─────────────────────────────────────────────────────────────────────────────
// 极端 / NaN / Infinity 安全
// ─────────────────────────────────────────────────────────────────────────────

test('极端 / NaN / Infinity 安全：所有输出保持有限', () => {
  const g = createMeshGrid({ x: 800, y: 2000, w: 448, h: 300 }, 4, 8);

  for (const v of [0, 1e12, -1e12, NaN, Infinity, -Infinity]) {
    const m = computeFullbodyHipMotion(
      { ParamBodyAngleY: v, ParamBreath: v },
      { hipSpring: { x: v, v } },
      2300,
      2048
    );
    for (const key of ['hipShiftX', 'hipShiftY', 'hipRoll', 'kneeFlex', 'contrapposto', 'hipVelocity', 'legHeight']) {
      assert.ok(Number.isFinite(m[key]), `hipMotion.${key} 应有限，v=${v}`);
    }
  }

  const extremeLegs = {
    hipShiftX: 1e18, hipShiftY: -1e18, hipRoll: 1e18, kneeFlex: 1e18,
    contrapposto: 99, bodyYaw: 1e18, waistX: NaN, waistY: Infinity,
    soleY: -Infinity, centerX: 1e18
  };
  const nonFiniteLegs = {
    hipShiftX: NaN, hipShiftY: Infinity, hipRoll: NaN, kneeFlex: Infinity,
    contrapposto: NaN, bodyYaw: Infinity
  };
  const extremeSkirt = {
    skirtSwing: 1e18, skirtVel: NaN, wavePhase: Infinity, motion: NaN,
    breath: Infinity, bodyYaw: NaN, waistX: 1e18, waistY: -1e18, skirtDrop: 0
  };
  const extremeHand = {
    wristSwing: 1e18, armSwing: NaN, motion: Infinity, breath: NaN,
    cuffY: 1e18, cuffX: -1e18, handDrop: 0
  };
  const extremeHair = {
    wavePhase: 1e18, motion: NaN, whip: Infinity, seamY: NaN, hairDrop: 0, probe: NaN
  };

  assertAllFinite(deformLegsMesh(g, extremeLegs), 'legs extreme');
  assertAllFinite(deformLegsMesh(g, nonFiniteLegs), 'legs non-finite');
  assertAllFinite(deformSkirtMesh(g, extremeSkirt, identityBody), 'skirt extreme');
  assertAllFinite(deformSkirtMesh(g, extremeSkirt), 'skirt no-project');
  assertAllFinite(deformHandMesh(g, 1, extremeHand, identityArm), 'hand extreme');
  assertAllFinite(deformHandMesh(g, -1, extremeHand), 'hand no-project');
  assertAllFinite(deformHairBackLowerMesh(g, extremeHair, identityBody), 'hair extreme');
  assertAllFinite(deformHairBackLowerMesh(g, extremeHair), 'hair no-project');
});

// ─────────────────────────────────────────────────────────────────────────────
// 统一全身模型（v2）：躯干 / 手臂 / 后发 三条全尺寸形变
// ─────────────────────────────────────────────────────────────────────────────

import {
  deformTorsoFullMesh,
  deformArmFullMesh,
  deformHairBackFullMesh
} from './fullbody_mesh.js';

test('统一全身：三条全尺寸形变在零参数下逐顶点严格恒等 (<1e-6)', () => {
  const g = createMeshGrid({ x: 500, y: 960, w: 1048, h: 1550 }, 8, 16);

  const torso = deformTorsoFullMesh(g, {}, identityBody);
  assert.ok(maxRestDelta(g, torso) < 1e-6, 'deformTorsoFullMesh 零参数应恒等：' + maxRestDelta(g, torso));
  assertAllFinite(torso, 'torso_full');

  const arm = deformArmFullMesh(g, 1, {}, identityArm);
  assert.ok(maxRestDelta(g, arm) < 1e-6, 'deformArmFullMesh 零参数应恒等：' + maxRestDelta(g, arm));
  assertAllFinite(arm, 'arm_full');

  const hair = deformHairBackFullMesh(g, {}, identityBody);
  assert.ok(maxRestDelta(g, hair) < 1e-6, 'deformHairBackFullMesh 零参数应恒等：' + maxRestDelta(g, hair));
  assertAllFinite(hair, 'hairback_full');
});

test('统一躯干：腰线以上逐顶点等于 projectBodyCanvasFn，腰线以下零台阶连续过渡', () => {
  const waistY = 2050;
  const g = createMeshGrid({ x: 800, y: 2000, w: 448, h: 150 }, 8, 15); // 步长 10px，含 y = 2050
  const project = (x, y, out) => {
    out.x = x + 3.25;
    out.y = y - 7.75;
    return out;
  };
  const out = deformTorsoFullMesh(g, { waistX: 1024, waistY, tipSwing: 12, breath: 0.5 }, project);

  let above = 0;
  let below = 0;
  let minBelow = Infinity;
  let maxBelow = 0;
  for (let i = 0; i < g.vertexCount; i++) {
    if (g.restY[i] <= waistY) {
      above++;
      assert.ok(Math.abs(out[i * 2] - (g.restX[i] + 3.25)) < 1e-5, '躯干接缝 x 缝隙：' + i);
      assert.ok(Math.abs(out[i * 2 + 1] - (g.restY[i] - 7.75)) < 1e-5, '躯干接缝 y 缝隙：' + i);
    } else {
      below++;
      const dx = Math.abs(out[i * 2] - (g.restX[i] + 3.25));
      minBelow = Math.min(minBelow, dx);
      maxBelow = Math.max(maxBelow, dx);
    }
  }
  assert.ok(above > 0 && below > 0, '样本应同时包含腰线上下顶点');
  assert.ok(minBelow < 2, '紧贴腰线的那一行偏移必须趋近 0（零台阶）：' + minBelow);
  assert.ok(maxBelow > minBelow, '下摆尖角应随 t 逐渐展开');

  // 零位移场（identity project）下腰线以下不得被拉伸
  const still = deformTorsoFullMesh(g, { waistX: 1024, waistY }, identityBody);
  for (let i = 0; i < g.vertexCount; i++) {
    if (g.restY[i] > waistY) {
      assert.ok(Math.abs(still[i * 2] - g.restX[i]) < 1e-5, '零位移下摆 x 拉伸：' + i);
      assert.ok(Math.abs(still[i * 2 + 1] - g.restY[i]) < 1e-5, '零位移下摆 y 拉伸：' + i);
    }
  }
  assertAllFinite(out, 'torso_full seam');
});

test('统一手臂：肩 → 袖口 → 指尖一条连续曲线，袖口以上逐顶点等于 projectArmCanvasFn', () => {
  // 整数网格步长，避免 Float32 输出与双精度期望值之间出现 >1e-5 的舍入差
  const cuffY = 2050;
  const g = createMeshGrid({ x: 900, y: 960, w: 248, h: 1550 }, 8, 31); // 步长 50px，覆盖肩到指尖
  for (const side of [1, -1]) {
    const project = (s, x, y, out) => {
      out.x = x + s * 2.5;
      out.y = y + 5.25;
      return out;
    };
    const out = deformArmFullMesh(g, side, { cuffY, wristSwing: 0.2, armSwing: -0.05, breath: 0.6, motion: 0.5 }, project);
    let above = 0;
    let below = 0;
    for (let i = 0; i < g.vertexCount; i++) {
      if (g.restY[i] <= cuffY) {
        above++;
        assert.ok(Math.abs(out[i * 2] - (g.restX[i] + side * 2.5)) < 1e-5, '手臂接缝 x 缝隙：' + i);
        assert.ok(Math.abs(out[i * 2 + 1] - (g.restY[i] + 5.25)) < 1e-5, '手臂接缝 y 缝隙：' + i);
      } else {
        below++;
      }
    }
    assert.ok(above > 0 && below > 0, '样本应同时包含袖口上下顶点');
    assertAllFinite(out, 'arm_full side=' + side);
  }

  // 无投影回调时退化为静止坐标
  const plain = deformArmFullMesh(g, 1, { cuffY });
  assert.ok(maxRestDelta(g, plain) < 1e-6, '无投影回调时应保持静止：' + maxRestDelta(g, plain));
});

test('统一后发：接缝以上逐顶点等于 projectBackHairCanvasFn，以下零拉伸且连续', () => {
  const seamY = 2150;
  const g = createMeshGrid({ x: 700, y: 2000, w: 648, h: 300 }, 6, 12);
  const project = (x, y, out) => {
    out.x = x + 1.5;
    out.y = y - 2.25;
    return out;
  };
  const out = deformHairBackFullMesh(g, { seamY, motion: 1, wavePhase: 1.25, whip: 8 }, project);
  let above = 0;
  for (let i = 0; i < g.vertexCount; i++) {
    if (g.restY[i] <= seamY) {
      above++;
      assert.ok(Math.abs(out[i * 2] - (g.restX[i] + 1.5)) < 1e-5, '后发接缝 x 缝隙：' + i);
      assert.ok(Math.abs(out[i * 2 + 1] - (g.restY[i] - 2.25)) < 1e-5, '后发接缝 y 缝隙：' + i);
    }
  }
  assert.ok(above > 0, '样本应包含接缝以上顶点');
  assertAllFinite(out, 'hairback_full seam');

  const still = deformHairBackFullMesh(g, { seamY }, identityBody);
  for (let i = 0; i < g.vertexCount; i++) {
    if (g.restY[i] > seamY) {
      assert.ok(Math.abs(still[i * 2] - g.restX[i]) < 1e-5, '零位移下段 x 拉伸：' + i);
      assert.ok(Math.abs(still[i * 2 + 1] - g.restY[i]) < 1e-5, '零位移下段 y 拉伸：' + i);
    }
  }
});

test('统一全身：极端 / NaN / Infinity 输入下三条全尺寸形变保持有限', () => {
  const g = createMeshGrid({ x: 500, y: 960, w: 1048, h: 1550 }, 6, 10);
  const extremeTorso = {
    breath: Infinity, tipSwing: 1e18, waistX: NaN, waistY: -1e18,
    torsoDrop: 0, probe: NaN
  };
  const extremeArm = {
    wristSwing: 1e18, armSwing: NaN, motion: Infinity, breath: NaN,
    cuffY: 1e18, cuffX: -1e18, handDrop: 0
  };
  const extremeHair = {
    wavePhase: 1e18, motion: NaN, whip: Infinity, seamY: NaN, hairDrop: 0, probe: NaN
  };

  assertAllFinite(deformTorsoFullMesh(g, extremeTorso, identityBody), 'torso_full extreme');
  assertAllFinite(deformTorsoFullMesh(g, extremeTorso), 'torso_full no-project');
  assertAllFinite(deformArmFullMesh(g, 1, extremeArm, identityArm), 'arm_full extreme');
  assertAllFinite(deformArmFullMesh(g, -1, extremeArm), 'arm_full no-project');
  assertAllFinite(deformHairBackFullMesh(g, extremeHair, identityBody), 'hairback_full extreme');
  assertAllFinite(deformHairBackFullMesh(g, extremeHair), 'hairback_full no-project');
});
