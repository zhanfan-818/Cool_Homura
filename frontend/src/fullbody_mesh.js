// 全身分件网格：纯数学模块（零 PIXI / DOM 依赖，可在 Node 里 100% 单测）。
//
// 坐标约定：全部输入 / 输出都是 **全身体画布像素坐标**（Y 轴向下，与
// fullbody_rig.json 的 x / y / width / height 完全同一坐标系）。
// 上身容器（upperBodyContainer）内的分件输出的是 **容器局部画布坐标**，
// 由 stage.js 统一减去 box 原点后写入 SimplePlane 的顶点缓冲。

export const FULLBODY_TUNING = Object.freeze({
  // ── 髋部重心（由 hipSpring.x 归一化位移放大而来）────────────────────────
  hipShiftGain: 960, // px / 归一化髋位移
  hipShiftMax: 78,
  hipRollGain: 0.72, // rad / 归一化髋位移（PIXI Y 向下：正值 = 顺时针向右倾）
  hipRollMax: 0.068,
  hipSinkY: 10, // ParamBodyAngleY → 髋部上下（负值 = 上提）
  hipBreathSink: 5,
  hipArcGain: 6, // 重心横移时腿长守恒带来的弧形下沉
  hipVelocitySink: 0.6, // 髋弹簧速度 → 下沉（重心落位时的缓冲）
  hipSinkMax: 16,
  kneeGain: 0.34, // 髋横移 → 膝盖侧向让位（px）
  kneeMax: 30,

  // ── 腿 ────────────────────────────────────────────────────────────────
  legPlantBand: 25, // 鞋底完全钉死的带宽（px）
  legContraOut: 18, // contrapposto：放松腿膝盖外展（px）
  legContraDown: 10, // contrapposto：放松腿膝盖下沉（px）
  legContraCarrier: 0.35, // 承重腿只保留 35% 的反向让位

  // ── 裙 ────────────────────────────────────────────────────────────────
  skirtBendExp: 1.35,
  skirtBodyFollow: 0.6, // 上身侧倾 → 裙摆跟随（与原生 deformSkirt 一致）
  skirtFlare: 26, // 摆动速度 → 裙摆外扩（px / (rad/s)）
  skirtPleats: 4, // 裙摆褶数
  skirtHemAmp: 9, // 褶边行波振幅（px，静止时为 0）
  skirtHemExp: 1.6,
  skirtBreath: 0.012, // 呼吸：裙摆横向外扩比例
  skirtYawFlare: 0.55, // 转身时 (1 - cos(yaw)) 带来的额外外扩
  skirtMotionX: 42, // 运动量 = |x| * gain + |v| * gainV（决定行波振幅）
  skirtMotionV: 10,

  // ── 手 ────────────────────────────────────────────────────────────────
  handBendExp: 1.25,
  // (wristSpring.x - armSpring.x) * armSpringGain * 该系数 → 手腕相对前臂的滞后弯曲
  handWristLagGain: 1.5,
  // -armSpring.v * 该系数 → 手掌速度拖尾（rad / (单位/秒)）
  handArmVelGain: 0.08,
  handBreathFloat: 4.5, // 呼吸：手掌向外飘（px）
  handGravity: 5, // 甩动时的下垂（px，按运动量缩放）
  handCuffY: 2035, // 袖口缝：此线以上 100% 走 projectArmCanvasFn
  handMotionX: 30,
  handMotionV: 6,

  // ── 后发下段 ──────────────────────────────────────────────────────────
  hairProbe: 48, // 切线探针长度（px）
  hairTangentGain: 0.9,
  hairTangentMax: 60,
  hairWaveK: 3.2,
  hairWaveAmp: 10, // 行波振幅（px，静止时为 0）
  hairWhip: 20, // 发梢甩动上限（px）
  hairWhipGain: 32, // hairBackSpring.v → 发梢甩动
  hairExp: 1.4,
  hairMotionX: 22,
  hairMotionV: 4,

  // ── 统一全身：躯干下摆尖角（腰线以下的 V 形下摆）───────────────────────
  torsoTipExp: 1.2,
  torsoProbe: 48,
  torsoTangentGain: 0.6,
  torsoTangentMax: 24,
  torsoBreath: 0.006 // 呼吸：下摆横向外扩比例
});

function num(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

function clamp(v, min, max) {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smooth01(t) {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

function rotateAbout(px, py, cx, cy, angle, out) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dx = px - cx;
  const dy = py - cy;
  out.x = cx + dx * c - dy * s;
  out.y = cy + dx * s + dy * c;
  return out;
}

const _p = { x: 0, y: 0 };
const _q = { x: 0, y: 0 };
const _r = { x: 0, y: 0 };

function identityProject(x, y, out) {
  out.x = x;
  out.y = y;
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 网格：与 PIXI PlaneGeometry 完全一致的 row-major 顶点顺序
// （i = row * cols + col，x = col * sizeX，y = row * sizeY）
// ─────────────────────────────────────────────────────────────────────────────

export function createMeshGrid(box, segsX, segsY) {
  const b = box || {};
  const x0 = num(b.x, 0);
  const y0 = num(b.y, 0);
  const w = num(b.w, 0);
  const h = num(b.h, 0);
  const sx = Math.max(1, Math.floor(num(segsX, 1)));
  const sy = Math.max(1, Math.floor(num(segsY, 1)));
  const cols = sx + 1;
  const rows = sy + 1;
  const vertexCount = cols * rows;

  const restX = new Float64Array(vertexCount);
  const restY = new Float64Array(vertexCount);
  const u = new Float64Array(vertexCount);
  const v = new Float64Array(vertexCount);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const uu = c / sx;
      const vv = r / sy;
      u[i] = uu;
      v[i] = vv;
      restX[i] = x0 + w * uu;
      restY[i] = y0 + h * vv;
    }
  }

  return {
    box: { x: x0, y: y0, w, h },
    segsX: sx,
    segsY: sy,
    cols,
    rows,
    vertexCount,
    restX,
    restY,
    u,
    v
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 髋部重心运动：把 hipSpring 的归一化位移翻译成容器变换 + 腿部形变参数
// ─────────────────────────────────────────────────────────────────────────────

export function computeFullbodyHipMotion(params, springs, soleY, waistY, out) {
  const T = FULLBODY_TUNING;
  const o = out || {};
  const p = params || {};

  const by = clamp(num(p.ParamBodyAngleY, 0), -10, 10) / 10;
  const breath = clamp(num(p.ParamBreath, 0), 0, 1);
  const sole = num(soleY, 4172.3);
  const waist = num(waistY, 2048);
  const legHeight = Math.max(400, sole - waist);

  const hip = springs && springs.hipSpring ? springs.hipSpring : null;
  const h = hip ? num(hip.x, 0) : 0;
  const hv = hip ? num(hip.v, 0) : 0;

  // 方向一致性：ParamBodyAngleX 与 -ParamBodyAngleZ 在 hipSpring 里同号叠加，
  // 因此鼠标向右（bx > 0、bz < 0）时 hipShiftX 与 hipRoll 都为正。
  const hipShiftX = clamp(h * T.hipShiftGain, -T.hipShiftMax, T.hipShiftMax);
  const hipRoll = clamp(h * T.hipRollGain, -T.hipRollMax, T.hipRollMax);

  const arcDrop = (hipShiftX * hipShiftX) / (2 * legHeight);
  const hipShiftY = clamp(
    -by * T.hipSinkY -
      breath * T.hipBreathSink +
      arcDrop * T.hipArcGain +
      Math.abs(hv) * T.hipVelocitySink,
    -T.hipSinkMax,
    T.hipSinkMax
  );

  o.hipShiftX = hipShiftX;
  o.hipShiftY = hipShiftY;
  o.hipRoll = hipRoll;
  o.kneeFlex = clamp(hipShiftX * T.kneeGain, -T.kneeMax, T.kneeMax);
  o.contrapposto = clamp(hipShiftX / T.hipShiftMax, -1, 1);
  o.hipVelocity = hv;
  o.legHeight = legHeight;
  return o;
}

// ─────────────────────────────────────────────────────────────────────────────
// 腿：鞋底 100% 钉死 → 踝 → 小腿 → 膝 → 大腿 的 S 形过渡到运动中的髋顶
// ─────────────────────────────────────────────────────────────────────────────

export function deformLegsMesh(grid, state, outVerts) {
  const T = FULLBODY_TUNING;
  const st = state || {};
  const n = grid.vertexCount;
  const out = outVerts && outVerts.length >= n * 2 ? outVerts : new Float32Array(n * 2);

  const hipShiftX = num(st.hipShiftX, 0);
  const hipShiftY = num(st.hipShiftY, 0);
  const hipRoll = num(st.hipRoll, 0);
  const kneeFlex = num(st.kneeFlex, 0);
  const contra = clamp(num(st.contrapposto, 0), -1, 1);
  const yawCos = Math.cos(num(st.bodyYaw, 0));
  const waistX = num(st.waistX, 1024);
  const waistY = num(st.waistY, 2048);
  const soleY = num(st.soleY, grid.box.y + grid.box.h);
  const centerX = num(st.centerX, waistX);
  const topY = grid.box.y;
  const span = soleY - topY;

  const cosR = Math.cos(hipRoll);
  const sinR = Math.sin(hipRoll);

  // contrapposto：重心在右腿（contra > 0）时左腿放松，反之右腿放松
  const relaxL = contra > 0 ? contra : -contra * T.legContraCarrier;
  const relaxR = contra < 0 ? -contra : contra * T.legContraCarrier;

  for (let i = 0; i < n; i++) {
    const x0 = grid.restX[i];
    const y0 = grid.restY[i];
    const k = i * 2;

    // lift：鞋底带内恒为 0（零滑移），向上 25px 内平滑放开
    const lift = smooth01((soleY - y0) / T.legPlantBand);
    if (lift <= 0) {
      out[k] = x0;
      out[k + 1] = y0;
      continue;
    }

    const t = span > 1 ? clamp01((soleY - y0) / span) : 0; // 0 = 鞋底, 1 = 髋顶
    // 兼顾踝部柔顺起步与髋顶严丝合缝（t=0→0, t=1→1），让小腿与膝盖更有灵动重心转移
    const w = (0.45 * t + 0.55 * smooth01(t)) * lift;

    // 上身容器把该静止点带到哪里（刚性：平移 + 绕腰线旋转）
    const dx = x0 - waistX;
    const dy = y0 - waistY;
    const ax = waistX + hipShiftX + dx * cosR - dy * sinR;
    const ay = waistY + hipShiftY + dx * sinR + dy * cosR;

    let px = x0 + (ax - x0) * w;
    let py = y0 + (ay - y0) * w;

    // 膝盖让位：S 形弯曲，鞋底与髋顶两端都归零
    const kneeW = Math.sin(Math.PI * t) * lift;
    const legU = grid.u[i] < 0.5 ? -1 : 1;
    const relax = legU < 0 ? relaxL : relaxR;
    px += (kneeFlex * (0.55 + 0.45 * legU) + legU * relax * T.legContraOut) * kneeW;
    py += relax * T.legContraDown * kneeW;

    // 2.5D：转身时以身体中轴做 cos 压缩（鞋底权重为 0，保持钉死）
    px = centerX + (px - centerX) * (1 + (yawCos - 1) * w);

    out[k] = px;
    out[k + 1] = py;
  }

  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 裙：腰线以上逐顶点跟随上身（0px 缝隙），腰线以下布料摆动 + 褶边行波
// ─────────────────────────────────────────────────────────────────────────────

export function deformSkirtMesh(grid, state, projectBodyCanvasFn, outVerts) {
  const T = FULLBODY_TUNING;
  const st = state || {};
  const n = grid.vertexCount;
  const out = outVerts && outVerts.length >= n * 2 ? outVerts : new Float32Array(n * 2);
  const project = typeof projectBodyCanvasFn === 'function' ? projectBodyCanvasFn : identityProject;

  const swing = num(st.skirtSwing, 0);
  const swingVel = num(st.skirtVel, 0);
  const phase = num(st.wavePhase, 0);
  const motion = clamp01(num(st.motion, 0));
  const breath = clamp(num(st.breath, 0), 0, 1);
  const yaw = num(st.bodyYaw, 0);
  const waistX = num(st.waistX, 1024);
  const waistY = num(st.waistY, 2048);
  const skirtDrop = Math.max(1, num(st.skirtDrop, grid.box.y + grid.box.h - waistY));

  const hemAmp = T.skirtHemAmp * motion;
  const flare = Math.abs(swingVel) * T.skirtFlare;
  const yawFlare = (1 - Math.cos(yaw)) * T.skirtYawFlare;

  for (let i = 0; i < n; i++) {
    const x0 = grid.restX[i];
    const y0 = grid.restY[i];
    const k = i * 2;

    const t = clamp01((y0 - waistY) / skirtDrop);
    if (t <= 0) {
      // 腰线以上：与 .moc3 躯干逐顶点焊接
      project(x0, y0, _p);
      out[k] = _p.x;
      out[k + 1] = _p.y;
      continue;
    }

    const w = Math.pow(t, T.skirtBendExp);
    rotateAbout(x0, y0, waistX, waistY, swing * w, _p);
    project(_p.x, _p.y, _q);

    const sideSign = x0 >= waistX ? 1 : -1;
    const spread = 0.45 + 0.55 * Math.abs(grid.u[i] - 0.5) * 2;
    const wave = Math.sin(grid.u[i] * Math.PI * T.skirtPleats + phase) * hemAmp * Math.pow(t, T.skirtHemExp);

    let px = _q.x + (x0 - waistX) * (breath * T.skirtBreath + yawFlare) * w;
    px += sideSign * flare * spread * w + wave;
    const py = _q.y + wave * 0.35;

    out[k] = px;
    out[k + 1] = py;
  }

  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 手（v1 分件）：袖口以上逐顶点跟随手臂（0px 缝隙），袖口以下延续切线 + 腕部拖尾
// 统一全身（v2）的 deformArmFullMesh 与它共用同一实现：袖口只是手腕枢轴，
// 肩 → 肘 → 袖口 → 腕 → 指尖是一条连续曲线，没有任何切割缝。
// ─────────────────────────────────────────────────────────────────────────────

export function deformHandMesh(grid, side, state, projectArmCanvasFn, outVerts) {
  return deformArmFullMesh(grid, side, state, projectArmCanvasFn, outVerts);
}

export function deformArmFullMesh(grid, side, state, projectArmCanvasFn, outVerts) {
  const T = FULLBODY_TUNING;
  const st = state || {};
  const n = grid.vertexCount;
  const out = outVerts && outVerts.length >= n * 2 ? outVerts : new Float32Array(n * 2);
  const project = typeof projectArmCanvasFn === 'function' ? projectArmCanvasFn : null;
  const s = side >= 0 ? 1 : -1;

  const wristSwing = num(st.wristSwing, 0);
  const armSwing = num(st.armSwing, 0);
  const motion = clamp01(num(st.motion, 0));
  const breath = clamp(num(st.breath, 0), 0, 1);
  const cuffY = num(st.cuffY, T.handCuffY);
  const cuffX = num(st.cuffX, grid.box.x + grid.box.w / 2);
  const handDrop = Math.max(1, num(st.handDrop, grid.box.y + grid.box.h - cuffY));

  const bend = wristSwing + armSwing;

  for (let i = 0; i < n; i++) {
    const x0 = grid.restX[i];
    const y0 = grid.restY[i];
    const k = i * 2;

    if (y0 <= cuffY) {
      if (project) {
        project(s, x0, y0, _p);
        out[k] = _p.x;
        out[k + 1] = _p.y;
      } else {
        out[k] = x0;
        out[k + 1] = y0;
      }
      continue;
    }

    const t = clamp01((y0 - cuffY) / handDrop);
    const w = Math.pow(t, T.handBendExp);
    rotateAbout(x0, y0, cuffX, cuffY, bend * w, _p);
    if (project) {
      project(s, _p.x, _p.y, _q);
    } else {
      _q.x = _p.x;
      _q.y = _p.y;
    }

    // 呼吸：手掌向外轻飘；甩动：按运动量下垂
    const px = _q.x + s * breath * T.handBreathFloat * w;
    const py = _q.y + motion * T.handGravity * w;

    out[k] = px;
    out[k + 1] = py;
  }

  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 后发下段（v1 分件）/ 后发全段（v2 统一）：接缝以上逐顶点跟随 HairBack_C（0px 缝隙），
// 以下按位移梯度外推 + 行波 + 发梢甩动。两者共用同一实现：
// 统一全身的后发从头顶（y≈11）一路连续到发梢（y≈2250），接缝只是"发梢摆动"的起点。
// ─────────────────────────────────────────────────────────────────────────────

export function deformHairBackLowerMesh(grid, state, projectBackHairCanvasFn, outVerts) {
  return deformHairBackFullMesh(grid, state, projectBackHairCanvasFn, outVerts);
}

export function deformHairBackFullMesh(grid, state, projectBackHairCanvasFn, outVerts) {
  const T = FULLBODY_TUNING;
  const st = state || {};
  const n = grid.vertexCount;
  const out = outVerts && outVerts.length >= n * 2 ? outVerts : new Float32Array(n * 2);
  const project =
    typeof projectBackHairCanvasFn === 'function' ? projectBackHairCanvasFn : identityProject;

  const phase = num(st.wavePhase, 0);
  const motion = clamp01(num(st.motion, 0));
  const whip = num(st.whip, 0);
  const seamY = num(st.seamY, 2048);
  const hairDrop = Math.max(1, num(st.hairDrop, grid.box.y + grid.box.h - seamY));
  const probe = Math.max(1, num(st.probe, T.hairProbe));

  const waveAmp = T.hairWaveAmp * motion;

  for (let i = 0; i < n; i++) {
    const x0 = grid.restX[i];
    const y0 = grid.restY[i];
    const k = i * 2;

    if (y0 <= seamY) {
      // 接缝以上：与 .moc3 后发逐顶点焊接
      project(x0, y0, _p);
      out[k] = _p.x;
      out[k + 1] = _p.y;
      continue;
    }

    const t = clamp01((y0 - seamY) / hairDrop);
    const w = Math.pow(t, T.hairExp);

    // 接缝处的位移场切线（仅取位移增量梯度，零参数时严格为 0 绝不拉伸）
    project(x0, seamY, _p);
    project(x0, seamY - probe, _r);
    const dpx = _p.x - x0;
    const dpy = _p.y - seamY;
    const drx = _r.x - x0;
    const dry = _r.y - (seamY - probe);
    const reach = (y0 - seamY) / probe;
    const tx = clamp((dpx - drx) * reach * T.hairTangentGain, -T.hairTangentMax, T.hairTangentMax);
    const ty = clamp((dpy - dry) * reach * T.hairTangentGain, -T.hairTangentMax, T.hairTangentMax);

    project(x0, y0, _q);
    const wave = Math.sin(phase + t * T.hairWaveK) * waveAmp * w;

    const px = _q.x + tx * w + wave + whip * Math.pow(t, 1.8);
    const py = _q.y + ty * w + wave * 0.3;

    out[k] = px;
    out[k + 1] = py;
  }

  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 统一全身躯干：腰线以上逐顶点焊在 .moc3 上身位移场上（领口 / 蝴蝶结 / 脖子 / 侧发
// 与它 0.000px 对齐），腰线以下的 V 形下摆尖角连续延续同一位移场 + 位移梯度外推，
// 在 y = waistY 处零台阶、零接缝。
// ─────────────────────────────────────────────────────────────────────────────

export function deformTorsoFullMesh(grid, state, projectBodyCanvasFn, outVerts) {
  const T = FULLBODY_TUNING;
  const st = state || {};
  const n = grid.vertexCount;
  const out = outVerts && outVerts.length >= n * 2 ? outVerts : new Float32Array(n * 2);
  const project = typeof projectBodyCanvasFn === 'function' ? projectBodyCanvasFn : identityProject;

  const breath = clamp(num(st.breath, 0), 0, 1);
  const tipSwing = num(st.tipSwing, 0);
  const waistX = num(st.waistX, 1024);
  const waistY = num(st.waistY, 2048);
  const torsoDrop = Math.max(1, num(st.torsoDrop, grid.box.y + grid.box.h - waistY));
  const probe = Math.max(1, num(st.probe, T.torsoProbe));

  for (let i = 0; i < n; i++) {
    const x0 = grid.restX[i];
    const y0 = grid.restY[i];
    const k = i * 2;

    if (y0 <= waistY) {
      project(x0, y0, _p);
      out[k] = _p.x;
      out[k + 1] = _p.y;
      continue;
    }

    const t = clamp01((y0 - waistY) / torsoDrop);
    const w = Math.pow(t, T.torsoTipExp);

    // 位移梯度外推（只取"位移增量"的梯度，零参数时严格为 0 → 绝不拉伸下摆）
    project(x0, waistY, _p);
    project(x0, waistY - probe, _r);
    const dpx = _p.x - x0;
    const dpy = _p.y - waistY;
    const drx = _r.x - x0;
    const dry = _r.y - (waistY - probe);
    const reach = (y0 - waistY) / probe;
    const tx = clamp((dpx - drx) * reach * T.torsoTangentGain, -T.torsoTangentMax, T.torsoTangentMax);
    const ty = clamp((dpy - dry) * reach * T.torsoTangentGain, -T.torsoTangentMax, T.torsoTangentMax);

    project(x0, y0, _q);
    const px = _q.x + tx * w + (x0 - waistX) * breath * T.torsoBreath * w + tipSwing * w;
    const py = _q.y + ty * w;

    out[k] = px;
    out[k + 1] = py;
  }

  return out;
}
