// rig_engine.js — 零依赖的层级 Live2D 网格形变 + 二阶弹簧次级物理引擎。
//
// 设计要点
// ─────────
// 1. 纯逻辑：不引用 DOM / PIXI / Live2D 框架，只操作 Cubism Core 暴露的
//    `drawables.vertexPositions[i]`（Float32Array，交错 [x0, y0, x1, y1, ...]）。
// 2. 坐标系（已用 node + live2dcubismcore.min.js 直接读取 Cool_Homura.moc3 核实）：
//      * Y 轴向上：Torso 触底 y ≈ -0.512，头顶 y ≈ +0.509。
//      * +X 是画面右侧；`_L` 部件位于 +X（例如 SideLock_L x ∈ [0.070, 0.173]）。
//      * vertexPositions[i] 是 wasm 内存上的稳定视图，原地改写即可被每帧上传。
// 3. 重建后的 moc3 已带原生参数形变（ParamAngleX/Y/Z、ParamBodyAngle*、ParamBreath、
//    眉/嘴/眼全部为 Cubism 原生干净关键形），并且 Iris_L -> EyeWhite_L、
//    Iris_R -> EyeWhite_R 的原生裁剪遮罩已生效（maskCounts = 1）。
//    但为了让"重网格 + 零预烘焙头部变形器"的 36 个部件在眨眼 / 转头时保持无缝，
//    本引擎仍在标定时抓取"全参数回默认值"的静止姿态，之后每帧完全接管顶点。
// 4. 因为 Iris 依赖 EyeWhite 的裁剪遮罩，写顶点时必须同时置位
//    `drawables.dynamicFlags[i] |= 32`（VertexPositionsDidChange），
//    否则 pixi-live2d-display 的 setupClippingContext() 会跳过遮罩缓冲重绘，
//    眨眼 / 转头时遮罩会停留在上一帧。
//    改写 `drawables.opacities[i]` 时同理要置位 OpacityDidChange（bit 4）。
// 5. dynamicFlags 位值已直接读取 public/vendor/live2dcubismcore.min.js 的
//    `Live2DCubismCore.Utils` 核实（注意不是文档常说的 8）：
//      hasVisibilityDidChangeBit      = 1<<1 = 2
//      hasOpacityDidChangeBit         = 1<<2 = 4   ← 眨眼淡出必须用这个
//      hasDrawOrderDidChangeBit       = 1<<3 = 8
//      hasRenderOrderDidChangeBit     = 1<<4 = 16
//      hasVertexPositionsDidChangeBit = 1<<5 = 32
// 6. 调用顺序很关键：必须在 `coreModel.update()` 之后、`draw()` 之前调用
//    `applyToDrawables()`。pixi-live2d-display@0.4.0 的 `CubismModel.update()` 是
//    `this._model.update(); this._model.drawables.resetDynamicFlags();`，所以我们
//    包装在它之后的写入（顶点 / 透明度 / dynamicFlags）不会被复位，且
//    `doDrawModel()` 每帧直接读 `drawables.opacities[i]` 与 `vertexPositions[i]`，
//    `setupClippingContext()` 读 `getDrawableDynamicFlagVertexPositionsDidChange`。

// ─────────────────────────────────────────────────────────────────────────────
// 分组
// ─────────────────────────────────────────────────────────────────────────────

// Cubism Core `drawables.dynamicFlags` 的位定义（已对照 live2dcubismcore.min.js 的
// Live2DCubismCore.Utils 核实；`hasOpacityDidChangeBit` 是 4，不是常被误写的 8）。
export const DYNAMIC_FLAG = Object.freeze({
  VISIBILITY_DID_CHANGE: 2,
  OPACITY_DID_CHANGE: 4,
  DRAW_ORDER_DID_CHANGE: 8,
  RENDER_ORDER_DID_CHANGE: 16,
  VERTEX_POSITIONS_DID_CHANGE: 32,
  BLEND_COLOR_DID_CHANGE: 64
});

// 统一全身模型（fullbody_rig.json v2）默认接管的 .moc3 部件：
// 这些部件的位移场仍然 100% 参与标定与 project*Point，只是渲染被同名全尺寸分件取代。
export const UNIFIED_FULLBODY_HIDE = Object.freeze([
  'HairBack_C',
  'HairBack_L',
  'HairBack_R',
  'Torso',
  'ShoulderArm_L',
  'ShoulderArm_R'
]);

export const GROUP = Object.freeze({
  UNKNOWN: 0,
  TORSO: 1,
  ARM: 2,
  COLLAR: 3,
  BOW: 4,
  NECK: 5,
  FACE: 6,
  EAR: 7,
  EYE_WHITE: 8,
  IRIS: 9,
  LID_UPPER: 10,
  LID_LOWER: 11,
  LASH_UPPER: 12,
  LASH_LOWER: 13,
  BROW: 14,
  MOUTH_INSIDE: 15,
  LIP_UPPER: 16,
  LIP_LOWER: 17,
  BANG: 18,
  HEADBAND: 19,
  SIDELOCK: 20,
  HAIRBACK: 21,
  // 全身扩展分组：当前半身 .moc3 不含这些部件，由 stage.js 的透明分件精灵承担；
  // 一旦将来 Cubism 5.3 导出原生全身 .moc3（含 Skirt / Legs / Hand 部件），引擎可直接接管。
  SKIRT: 22,
  LEG: 23,
  HAND: 24
});

// 去掉 `_L` / `_R` 后缀后的基名 → 分组。允许后缀缺失或被改名。
const GROUP_BY_BASE = Object.freeze({
  torso: GROUP.TORSO,
  shoulderarm: GROUP.ARM,
  collar: GROUP.COLLAR,
  bow: GROUP.BOW,
  neck: GROUP.NECK,
  facebase: GROUP.FACE,
  ear: GROUP.EAR,
  eyebwhite: GROUP.EYE_WHITE,
  eyewhite: GROUP.EYE_WHITE,
  iris: GROUP.IRIS,
  lidupper: GROUP.LID_UPPER,
  lidlower: GROUP.LID_LOWER,
  upperlash: GROUP.LASH_UPPER,
  lowerlash: GROUP.LASH_LOWER,
  brow: GROUP.BROW,
  mouthinside: GROUP.MOUTH_INSIDE,
  lipupper: GROUP.LIP_UPPER,
  liplower: GROUP.LIP_LOWER,
  headband: GROUP.HEADBAND,
  bang: GROUP.BANG,
  sidelock: GROUP.SIDELOCK,
  hairback: GROUP.HAIRBACK,
  // 全身扩展部件（未来原生全身 .moc3）
  skirt: GROUP.SKIRT,
  leg: GROUP.LEG,
  legs: GROUP.LEG,
  hand: GROUP.HAND
});

// ─────────────────────────────────────────────────────────────────────────────
// 调参常量（全部集中在此，便于整体调整表现力）
// ─────────────────────────────────────────────────────────────────────────────

export const TUNING = Object.freeze({
  // 物理积分
  dtMin: 0,
  dtMax: 0.05,
  substepMax: 1 / 240,
  angularVelocityLimit: 400, // 度/秒，防止切表情时的速度尖峰
  springPositionLimit: 0.25,
  springVelocityLimit: 6,
  coordinateLimit: 3, // 顶点安全钳位（模型整体约 ±0.6）

  // 弹簧：固有频率 ω（rad/s）与阻尼比 ζ
  hairBackOmega: 5.2,
  hairBackZeta: 0.42,
  hairSideOmega: 7.4,
  hairSideZeta: 0.55,
  hairFrontOmega: 11.0,
  hairFrontZeta: 0.34,
  bowOmega: 8.6,
  bowZeta: 0.48,
  // 手臂左右不对称：左臂略沉、右臂略轻，避免"双胞胎"式的机械同步摆动
  armOmega: 6.2,
  armOmegaL: 5.8,
  armOmegaR: 6.3,
  armZeta: 0.58,
  // 裙子：比后发更沉、阻尼更高（布料），避免与后发同频共振
  skirtOmega: 4.6,
  skirtZeta: 0.56,
  // 髋部重心弹簧：全身最慢的一环（重心转移的惯性），把脊柱 → 髋 → 膝 → 鞋底串成一条波
  hipOmega: 3.9,
  hipZeta: 0.64,
  // 手腕拖尾弹簧：跟随对应手臂弹簧，滞后一拍形成"甩腕"
  wristOmega: 7.6,
  wristZeta: 0.5,

  // 弹簧驱动：重力/角度目标（模型单位 / 度）与角速度外激励（模型单位 / (度/秒)）
  hairBackTilt: 0.003,
  hairBackBreeze: 0.0024,
  hairBackExternal: 0.0007,
  hairBackExternalX: 0.00038,
  hairSideTilt: 0.00216,
  hairSideBreeze: 0.00168,
  hairSideExternal: 0.0006,
  hairSideExternalX: 0.00024,
  hairFrontTilt: 0.0012,
  hairFrontBreeze: 0.001,
  hairFrontExternal: 0.0004,
  hairFrontExternalX: 0.00025,
  bowTilt: 0.00144,
  bowBreeze: 0.00096,
  bowExternal: 0.0005,
  bowExternalX: 0.0002,
  armTilt: 0.0014,
  armExternal: 0.0006,
  armExternalX: 0.00055,
  armBreeze: 0.00075,
  // 左右臂对转身的差分响应：一侧随上身甩出，另一侧被甩在后面
  armYawAsym: 0.022,
  // 裙子（全身扩展）
  skirtSpringGain: 5.6,
  skirtBreath: 0.0032,
  // 裙子弹簧：重力/角度目标与外激励（腰线以下，比后发更克制）
  skirtTilt: 0.0028,
  skirtBreeze: 0.0016,
  skirtExternal: 0.0008,
  skirtExternalX: 0.0003,
  skirtExternalBodyX: 0.00058,
  // 髋部：ParamBodyAngleX 与 -ParamBodyAngleZ 同向叠加（绝不相消），
  // 外激励让髋部在上身启动时滞后一拍再追上
  hipTiltX: 0.058,
  hipTiltZ: 0.05,
  hipBreeze: 0.0045,
  hipIdleAmp: 0.008,
  hipIdlePeriodA: 7.1,
  hipIdlePeriodB: 3.3,
  hipExternalX: 0.0004,
  hipExternalZ: 0.00045,
  // 手腕：目标 = 对应手臂弹簧的位移，滞后一拍
  wristFollow: 0.85,
  wristExternal: 0.00035,

  // 后发波纹相位推进
  waveBaseSpeed: 1.6,
  waveVelocityGain: 55,
  waveExternalGain: 40,

  // 脊柱 / 上身
  spineExponent: 1.35,
  bodyRollGain: 0.88,
  bodyYawDepth: 0.062,
  bodyLean: 0.01,
  bodyPitchScale: 0.0216,
  breathScaleX: 0.0168,
  breathScaleY: 0.0144,
  breathLift: 0.0072,
  collarDepth: 1.25,
  collarLift: 0.0048,
  // 负值：让重力垂坠与 armSpring 同向叠加（绝不在稳态下互相抵消）
  armBodyFollow: -0.18,
  armSpringGain: 9.2,
  armYawSwing: 0.072,
  armAbduct: 0.0115,
  armExponent: 1.2,
  bowSpringGain: 7,
  bowExponent: 1.3,
  bowBreath: 0.0036,

  // 头部 2.5D
  faceShiftX: 0.03,
  faceShiftY: 0.024,
  headRollGain: 0.85,
  faceCheekWarp: 0.07,
  faceJawTilt: 0.012,
  facePitchSquash: 0.05,
  facialPlaneDepth: 1.32,
  // 发箍：硬戴在颅骨上（深度 ≈ 头骨本身），绝不能被前发弹簧带着晃
  headbandDepth: 0.55,
  frontHairDepth: 0.98,
  frontHairDepthY: 1,
  sideLockDepth: 0.9,
  earDepthX: 0.5,
  earDepthY: -0.42,
  earTuck: 0.012,
  earStep: 0.01,
  backHairDepth: -0.22,
  eyePerspective: 0.06,
  eyePerspectiveShift: 0.003,

  // 颈部桥接
  neckHeadBlend: 0.7,
  neckTwist: 0.006,
  neckTwistSqueeze: 0.05,

  // 头发
  sideLockHang: 0.85,
  sideLockSpringGain: 6,
  sideLockCurve: 0.0096,
  sideLockExponent: 1.4,
  bangExponent: 1.4,
  bangSwayLift: 0.15,
  backHairHang: 0.8,
  backHairCrownEnd: 0.55,
  backHairHangStart: 0.12,
  backHairHangExponent: 1.15,
  backHairWaveK: 5.2,
  backHairWaveAmp: 0.0048,
  backHairWaveSwayGain: 0.42,
  backHairBreath: 0.0036,
  hairParamGain: 0.02,

  // 眼睛
  // 闭合线高度（Y 轴向上）：从 EyeWhite 底边起 18% 眼高 —— 动画上睫毛自然落点。
  eyeCloseFraction: 0.18,
  // 眼白上下缘闭合到 yClose 时保留的半厚度（避免零面积退化三角形）
  eyeSliverHalf: 0.0004,
  // 上眼睑皮肤底边闭合时探到 yClose 以下多少（保证 100% 盖住闭眼）
  upperLidOverreach: 0.002,
  // 虹膜：保持 100% 圆（scaleY = 1），只做视线平移 + 闭眼时极轻微的下随
  irisGazeX: 0.135,
  irisGazeY: 0.105,
  irisFollow: 0.06,
  // 上睫毛：以 eye.maxY 为起点精确跟随眼白上缘的拱形下落（1.0 = 零缝隙）
  upperLashFollow: 1.0,
  upperLashWiden: 0.04,
  blinkArch: 0.06,
  // 下睫毛：整体上移到 yClose（绝不钉死下缘，避免闭眼时留下悬空的 U 形眼窝）
  lowerLashFollow: 0.85,
  // 眨眼淡出区间（smoothstep 边界，单位：eyeOpen）
  irisFadeLo: 0.04,
  irisFadeHi: 0.15,
  eyeWhiteFadeLo: 0.03,
  eyeWhiteFadeHi: 0.12,
  lowerLashFadeLo: 0.18,
  lowerLashFadeHi: 0.55,

  // 眉毛
  browShift: 0.012,
  browMaxRotationDeg: 12,
  // ParamBrowLForm / ParamBrowRForm（-1..1）。与 ParamBrow*Angle 组合出两种差分：
  //   Form < 0 + Angle > 0（uneasy）→ 八字忧虑弯折：眉心上挑、眉尾下压、中段微凹
  //   Form < 0 + Angle ≤ 0（resolve）→ 平直凌厉：眉体压平、横向收紧
  browFormBend: 0.0072,
  browFormSag: 0.0024,
  browFormPress: 0.0048,
  browFormFlatten: 0.42,
  browFormSharpen: 0.06,

  // 眼睑微笑（ParamEyeLSmile / ParamEyeRSmile，0..1）：
  // 下眼睑与下睫毛整体微微上拱 —— 让 soft 的"轻柔"一眼可辨，同时不破坏闭眼形态。
  eyeSmileLift: 0.2,
  eyeSmileLashLift: 1.15,

  // 嘴
  mouthClosedScale: 0.02,
  mouthUpperShare: 0.2,
  mouthLowerShare: 0.8,
  mouthCurve: 0.005,
  mouthWiden: 0.08,
  mouthInsideWiden: 0.1,
  // 口型宽窄 mouthWidth（-1..1）：负值收圆做 U / O，正值横展做 I / E
  mouthWidthNarrow: 0.34, // width = -1 时横向收拢比例
  mouthWidthWide: 0.26, // width = +1 时横向展开比例
  mouthWidthRoundHeight: 0.22, // 收圆时纵向略微加高（O / U 的"圆"）
  mouthWidthFlatHeight: 0.16, // 横展时纵向略微压扁（I / E 的"扁"）
  mouthWidthCornerPucker: 0.0034, // 收圆时嘴角向中线内收
  mouthWidthCornerSpread: 0.0026, // 横展时嘴角向外拉
  mouthMaxOpenScale: 1.18 // 外部 TTS / 手动口型允许的最大开合放大
});

// ─────────────────────────────────────────────────────────────────────────────
// 纯数学工具（导出便于单测）
// ─────────────────────────────────────────────────────────────────────────────

export function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

// 支持 edge0 > edge1（反向区间），返回 0..1 的平滑阶跃。
export function smoothstep(edge0, edge1, x) {
  const span = edge1 - edge0;
  if (span === 0) return x >= edge1 ? 1 : 0;
  let t = (x - edge0) / span;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return t * t * (3 - 2 * t);
}

export function degToRad(deg) {
  return (deg * Math.PI) / 180;
}

// 表现力曲线：在 ±1 处精确，中段略放大，让 ±12° 的常用范围也有明显反馈。
// 单调递增（导数 1.35 - 1.05a² > 0），无畸变。
export function expressiveRange(t) {
  const a = t < -1 ? 1 : t > 1 ? 1 : t < 0 ? -t : t;
  const e = a * (1.35 - 0.35 * a * a);
  return t < 0 ? -e : e;
}

// 精确包围盒。忽略非有限顶点；全非法时返回全零。
export function computeBounds(positions, out) {
  const o = out || { minX: 0, maxX: 0, minY: 0, maxY: 0, cx: 0, cy: 0, width: 0, height: 0 };
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let k = 0; k + 1 < positions.length; k += 2) {
    const x = positions[k];
    const y = positions[k + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (minX === Infinity) {
    o.minX = 0;
    o.maxX = 0;
    o.minY = 0;
    o.maxY = 0;
  } else {
    o.minX = minX;
    o.maxX = maxX;
    o.minY = minY;
    o.maxY = maxY;
  }
  o.cx = (o.minX + o.maxX) * 0.5;
  o.cy = (o.minY + o.maxY) * 0.5;
  o.width = o.maxX - o.minX;
  o.height = o.maxY - o.minY;
  return o;
}

function unionBoundsOf(items) {
  const o = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, cx: 0, cy: 0, width: 0, height: 0 };
  for (let i = 0; i < items.length; i++) {
    const b = items[i].bounds;
    if (b.minX < o.minX) o.minX = b.minX;
    if (b.maxX > o.maxX) o.maxX = b.maxX;
    if (b.minY < o.minY) o.minY = b.minY;
    if (b.maxY > o.maxY) o.maxY = b.maxY;
  }
  if (o.minX === Infinity) {
    o.minX = 0;
    o.maxX = 0;
    o.minY = 0;
    o.maxY = 0;
  }
  o.cx = (o.minX + o.maxX) * 0.5;
  o.cy = (o.minY + o.maxY) * 0.5;
  o.width = o.maxX - o.minX;
  o.height = o.maxY - o.minY;
  return o;
}

// 拆出基名与左右后缀。`_C`（居中，如 Bang_C / HairBack_C）或无后缀时 side 为 0。
export function splitDrawableId(id) {
  const raw = String(id == null ? '' : id);
  const m = /^(.*)_([LRC])$/i.exec(raw);
  if (m) {
    const s = m[2].toUpperCase();
    return { base: m[1].toLowerCase(), side: s === 'L' ? 1 : s === 'R' ? -1 : 0 };
  }
  return { base: raw.toLowerCase(), side: 0 };
}

export function classifyDrawable(id) {
  const { base, side } = splitDrawableId(id);
  const group = Object.prototype.hasOwnProperty.call(GROUP_BY_BASE, base)
    ? GROUP_BY_BASE[base]
    : GROUP.UNKNOWN;
  return { group, side };
}

// ─────────────────────────────────────────────────────────────────────────────
// 静止姿态快照
// ─────────────────────────────────────────────────────────────────────────────

// 读取 drawables.ids / drawables.vertexPositions，克隆静止顶点并计算精确包围盒。
// 不修改传入对象；返回的 rest 数组与 live 缓冲区完全独立。
export function captureRestPose(drawables) {
  const ids = drawables && drawables.ids ? drawables.ids : [];
  const positions = drawables && drawables.vertexPositions ? drawables.vertexPositions : [];
  const uvs = drawables && drawables.vertexUvs ? drawables.vertexUvs : null;
  const opacities = drawables && drawables.opacities ? drawables.opacities : null;
  const items = [];
  const byId = Object.create(null);
  const byBase = Object.create(null);

  for (let i = 0; i < ids.length; i++) {
    const src = positions[i];
    if (!src || src.length < 2) continue;
    const rest = new Float32Array(src.length);
    for (let k = 0; k < src.length; k++) {
      const v = src[k];
      rest[k] = Number.isFinite(v) ? v : 0;
    }
    const id = String(ids[i]);
    const { group, side } = classifyDrawable(id);
    // 原生透明度基准：眨眼淡出是"基准 × 淡出系数"，每帧无条件重写，
    // 因此不依赖 wasm 是否在本帧重算过 opacities（帧序无关、可单测）。
    const rawOpacity = opacities && i < opacities.length ? opacities[i] : 1;
    const opacity = Number.isFinite(rawOpacity) ? clamp(rawOpacity, 0, 1) : 1;
    // 检测 UV 是否越界（如贴图集未排入的冗余 HairBack 侧片，越界会采样到邻近部件）
    let hasOobUv = false;
    const uvArr = uvs && i < uvs.length ? uvs[i] : null;
    if (uvArr && uvArr.length >= 2) {
      for (let k = 0; k < uvArr.length; k++) {
        const uv = uvArr[k];
        if (!Number.isFinite(uv) || uv < -0.005 || uv > 1.005) {
          hasOobUv = true;
          break;
        }
      }
    }
    const item = { id, index: i, rest, bounds: computeBounds(rest), group, side, opacity, hasOobUv };
    items.push(item);
    byId[id] = item;
    const { base } = splitDrawableId(id);
    // 同基名多部件（如 Bang_L / Bang_C / Bang_R）时保留第一个，供兜底查找。
    if (!byBase[base]) byBase[base] = item;
  }

  return {
    source: drawables,
    count: items.length,
    items,
    byId,
    byBase,
    union: unionBoundsOf(items)
  };
}

// 蝴蝶结的结：上半部最窄的那一条带（环与飘带之间的收束处）。
function findBowKnot(item) {
  const p = item.rest;
  const b = item.bounds;
  if (!(b.height > 1e-6)) return { x: b.cx, y: b.cy };

  const BANDS = 16;
  const lo = new Float64Array(BANDS).fill(Infinity);
  const hi = new Float64Array(BANDS).fill(-Infinity);
  const sumX = new Float64Array(BANDS);
  const counts = new Int32Array(BANDS);

  for (let k = 0; k + 1 < p.length; k += 2) {
    let t = (p[k + 1] - b.minY) / b.height;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    let bi = Math.floor(t * BANDS);
    if (bi > BANDS - 1) bi = BANDS - 1;
    if (p[k] < lo[bi]) lo[bi] = p[k];
    if (p[k] > hi[bi]) hi[bi] = p[k];
    sumX[bi] += p[k];
    counts[bi] += 1;
  }

  let best = -1;
  let bestWidth = Infinity;
  const from = Math.floor(BANDS * 0.35);
  const to = Math.floor(BANDS * 0.92);
  for (let i = from; i <= to; i++) {
    if (counts[i] === 0) continue;
    const w = hi[i] - lo[i];
    if (w < bestWidth) {
      bestWidth = w;
      best = i;
    }
  }

  if (best < 0) return { x: b.cx, y: lerp(b.minY, b.maxY, 0.75) };
  return {
    x: sumX[best] / counts[best],
    y: b.minY + ((best + 0.5) / BANDS) * b.height
  };
}

// 由静止包围盒自动推导全部解剖学枢轴。缺失部件时逐级兜底，绝不抛错。
export function derivePivots(rest) {
  const items = rest && rest.items ? rest.items : [];
  const byId = (rest && rest.byId) || Object.create(null);
  const byBase = (rest && rest.byBase) || Object.create(null);
  const all = (rest && rest.union) || { minX: 0, maxX: 0, minY: 0, maxY: 0, cx: 0, cy: 0, width: 0, height: 0 };

  const pick = (...ids) => {
    for (let i = 0; i < ids.length; i++) {
      if (byId[ids[i]]) return byId[ids[i]];
    }
    return null;
  };
  const pickBase = (...bases) => {
    for (let i = 0; i < bases.length; i++) {
      if (byBase[bases[i]]) return byBase[bases[i]];
    }
    return null;
  };
  const unionOf = (...ids) => {
    const found = [];
    for (let i = 0; i < ids.length; i++) {
      if (byId[ids[i]]) found.push(byId[ids[i]]);
    }
    return found.length ? unionBoundsOf(found) : null;
  };

  // ── 躯干 / 脊柱 ────────────────────────────────────────────────────────────
  const torsoItem = pick('Torso') || pickBase('torso');
  const armLItem = pick('ShoulderArm_L') || pickBase('shoulderarm');
  const armRItem = pick('ShoulderArm_R') || null;
  const torso =
    (torsoItem && torsoItem.bounds) ||
    unionOf('Torso', 'ShoulderArm_L', 'ShoulderArm_R') ||
    all;

  const waist = { x: torso.cx, y: torso.minY };
  const spineTopY = torso.maxY;
  const chest = { x: torso.cx, y: lerp(torso.minY, torso.maxY, 0.8) };

  // ── 肩关节：手臂顶部偏内，躯干与手臂的交界处 ────────────────────────────────
  const shoulderFrom = (item, side) => {
    if (!item) return { x: chest.x + side * 0.15, y: spineTopY - 0.06 };
    const b = item.bounds;
    const inner = side > 0 ? lerp(b.minX, b.maxX, 0.28) : lerp(b.maxX, b.minX, 0.28);
    return { x: inner, y: b.maxY - 0.1 * b.height };
  };
  const shoulderL = shoulderFrom(armLItem, 1);
  const shoulderR = shoulderFrom(armRItem, -1);

  // ── 颈部 ──────────────────────────────────────────────────────────────────
  const neckItem = pick('Neck') || pickBase('neck');
  const neckBounds = (neckItem && neckItem.bounds) || {
    minX: chest.x - 0.05,
    maxX: chest.x + 0.05,
    minY: spineTopY,
    maxY: spineTopY + 0.1,
    cx: chest.x,
    cy: spineTopY + 0.05,
    width: 0.1,
    height: 0.1
  };
  const neckBase = { x: neckBounds.cx, y: neckBounds.minY };
  const neckTop = { x: neckBounds.cx, y: neckBounds.maxY };

  // ── 头部 ──────────────────────────────────────────────────────────────────
  const faceItem = pick('FaceBase') || pickBase('facebase');
  const face =
    (faceItem && faceItem.bounds) ||
    unionOf('FaceBase', 'Ear_L', 'Ear_R') || {
      minX: chest.x - 0.13,
      maxX: chest.x + 0.13,
      minY: neckTop.y,
      maxY: neckTop.y + 0.28,
      cx: chest.x,
      cy: neckTop.y + 0.14,
      width: 0.26,
      height: 0.28
    };

  // 头枢轴：下巴 / 上颈交界
  const head = { x: neckTop.x, y: lerp(neckTop.y, face.minY, 0.45) };
  const headCenter = {
    x: face.cx,
    y: face.cy,
    halfWidth: face.width > 1e-6 ? face.width * 0.5 : 1
  };

  // ── 眼 / 眉 / 嘴 ──────────────────────────────────────────────────────────
  const eyeSpecFrom = (item) => {
    if (!item) return null;
    const b = item.bounds;
    const height = b.height;
    // Y 轴向上：闭合线取眼白底边起 30% 眼高（下三分之一），动画上睫毛自然落在这里。
    const yClose = b.minY + TUNING.eyeCloseFraction * height;
    return {
      cx: b.cx,
      cy: b.cy,
      minX: b.minX,
      maxX: b.maxX,
      minY: b.minY,
      maxY: b.maxY,
      width: b.width,
      height,
      yClose
    };
  };
  const eyeL = eyeSpecFrom(pick('EyeWhite_L')) || eyeSpecFrom(pickBase('eyewhite'));
  const eyeR = eyeSpecFrom(pick('EyeWhite_R')) || eyeL;

  const browCenterFrom = (item) => (item ? { x: item.bounds.cx, y: item.bounds.cy } : null);
  const browL = browCenterFrom(pick('Brow_L')) || browCenterFrom(pickBase('brow'));
  const browR = browCenterFrom(pick('Brow_R')) || browL;

  const lipUpperItem = pick('LipUpper') || pickBase('lipupper');
  const lipLowerItem = pick('LipLower') || pickBase('liplower');
  const mouthInsideItem = pick('MouthInside') || pickBase('mouthinside');
  const mouthUnion = unionOf('LipUpper', 'LipLower', 'MouthInside') || {
    cx: face.cx,
    cy: face.minY + 0.05,
    width: 0.05,
    height: 0.03
  };
  const mouth = {
    x: mouthUnion.cx,
    // 唇线：MouthInside 的中心与上下唇交界一致，用作闭合时的塌缩中心
    y: mouthInsideItem ? mouthInsideItem.bounds.cy : mouthUnion.cy,
    halfWidth: mouthUnion.width > 1e-6 ? mouthUnion.width * 0.5 : 1,
    openHeight: mouthInsideItem ? mouthInsideItem.bounds.height : mouthUnion.height,
    lipUpperHeight: lipUpperItem ? lipUpperItem.bounds.height : mouthUnion.height,
    lipLowerHeight: lipLowerItem ? lipLowerItem.bounds.height : mouthUnion.height
  };

  // ── 蝴蝶结 ────────────────────────────────────────────────────────────────
  const bowItem = pick('Bow') || pickBase('bow');
  const bowKnot = bowItem
    ? findBowKnot(bowItem)
    : { x: chest.x, y: lerp(chest.y, spineTopY, 0.5) };

  // ── 头发根部 ──────────────────────────────────────────────────────────────
  let hairRootY = -Infinity;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.group === GROUP.BANG || it.group === GROUP.HEADBAND) {
      if (it.bounds.maxY > hairRootY) hairRootY = it.bounds.maxY;
    }
  }
  if (!Number.isFinite(hairRootY)) hairRootY = face.maxY;
  // 后发三层（HairBack_C / _L / _R）必须共用同一个枢轴与同一段纵向跨度：
  // 三张互相重叠的发片若各自绕自己的包围盒中心旋转、各自按自己的高度归一化 t，
  // 头部 / 上身倾斜时层间就会出现竖向裂缝。统一之后所有顶点 (x0, y0) 无论属于哪一层，
  // 都走完全相同的连续位移场 f(x0, y0)，因此任意倾角 / 摆角下都像一张无缝的发片。
  let hairBackMinY = Infinity;
  let hairBackMaxY = -Infinity;
  for (let i = 0; i < items.length; i++) {
    if (items[i].group !== GROUP.HAIRBACK) continue;
    const b = items[i].bounds;
    if (b.minY < hairBackMinY) hairBackMinY = b.minY;
    if (b.maxY > hairBackMaxY) hairBackMaxY = b.maxY;
  }
  if (!Number.isFinite(hairBackMaxY)) {
    hairBackMaxY = hairRootY;
    hairBackMinY = face.minY;
  }
  const crownY = hairBackMaxY;
  // 旋转中心取头部枢轴的 x（而不是各层自己的 cx），保证左右发片不会被"各自甩开"
  const hairBackPivot = { x: head.x, y: hairBackMaxY };

  return {
    waist,
    spineTopY,
    chest,
    shoulderL,
    shoulderR,
    neckBase,
    neckTop,
    head,
    headCenter,
    faceBounds: face,
    eyeL,
    eyeR,
    browL,
    browR,
    mouth,
    bowKnot,
    hairRootY,
    crownY,
    hairBackPivot,
    hairBackMinY,
    hairBackMaxY,
    // 头部整体骑在上身之上：用头枢轴高度处的脊柱权重做刚性继承
    wHead: (() => {
      const span = spineTopY - waist.y;
      if (!(span > 1e-6)) return 1;
      const t = clamp((head.y - waist.y) / span, 0, 1);
      return Math.pow(t, TUNING.spineExponent);
    })()
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 二阶弹簧
// ─────────────────────────────────────────────────────────────────────────────

export function createSpring(name, omega, zeta) {
  return {
    name,
    omega,
    zeta,
    x: 0,
    v: 0,
    target: 0,
    external: 0,
    wavePhase: 0
  };
}

// 基座激励模型：x'' = -ω²(x - target) - 2ζω(x' - vExternal)
// 用 dt 的整数细分做半隐式欧拉，既稳定又与帧率无关（不引入累加器抖动）。
export function stepSpring(spring, target, externalVelocity, dtSec) {
  const dt = clamp(Number.isFinite(dtSec) ? dtSec : 0, TUNING.dtMin, TUNING.dtMax);
  spring.target = Number.isFinite(target) ? target : 0;
  spring.external = Number.isFinite(externalVelocity) ? externalVelocity : 0;
  if (dt <= 0) return spring;

  const steps = Math.max(1, Math.ceil(dt / TUNING.substepMax));
  const h = dt / steps;
  const omega = spring.omega;
  const k = omega * omega;
  const c = 2 * spring.zeta * omega;

  let x = spring.x;
  let v = spring.v;
  for (let i = 0; i < steps; i++) {
    const a = -k * (x - spring.target) - c * (v - spring.external);
    v += a * h;
    x += v * h;
  }

  if (!Number.isFinite(x) || !Number.isFinite(v)) {
    x = spring.target;
    v = 0;
  }
  spring.x = clamp(x, -TUNING.springPositionLimit, TUNING.springPositionLimit);
  spring.v = clamp(v, -TUNING.springVelocityLimit, TUNING.springVelocityLimit);
  return spring;
}

// ─────────────────────────────────────────────────────────────────────────────
// 参数读取
// ─────────────────────────────────────────────────────────────────────────────

const PARAM_SPECS = Object.freeze([
  ['ParamBodyAngleX', -10, 10],
  ['ParamBodyAngleY', -10, 10],
  ['ParamBodyAngleZ', -10, 10],
  ['ParamBreath', 0, 1],
  ['ParamAngleX', -30, 30],
  ['ParamAngleY', -30, 30],
  ['ParamAngleZ', -30, 30],
  ['ParamEyeLOpen', 0, 1],
  ['ParamEyeROpen', 0, 1],
  ['ParamEyeLSmile', 0, 1],
  ['ParamEyeRSmile', 0, 1],
  ['ParamEyeBallX', -1, 1],
  ['ParamEyeBallY', -1, 1],
  ['ParamBrowLY', -1, 1],
  ['ParamBrowRY', -1, 1],
  ['ParamBrowLAngle', -1, 1],
  ['ParamBrowRAngle', -1, 1],
  ['ParamBrowLForm', -1, 1],
  ['ParamBrowRForm', -1, 1],
  ['ParamCheek', 0, 1],
  ['ParamMouthOpenY', 0, 1],
  ['ParamMouthForm', -1, 1],
  // 口型宽窄（stage.js 写入；当前 .moc3 无此原生参数，缺失时回落 0 = 自然 A / neutral）
  ['ParamMouthWidth', -1, 1],
  ['ParamHairFront', -1, 1],
  ['ParamHairSide', -1, 1],
  ['ParamHairBack', -1, 1]
]);

function createParamSnapshot() {
  const out = {};
  for (let i = 0; i < PARAM_SPECS.length; i++) out[PARAM_SPECS[i][0]] = 0;
  out.ParamEyeLOpen = 1;
  out.ParamEyeROpen = 1;
  return out;
}

// 从 coreModel 读取全部实时参数并钳到各自的值域。缺失参数回落到安全默认值。
export function readRigParams(coreModel, out) {
  const o = out || createParamSnapshot();
  for (let i = 0; i < PARAM_SPECS.length; i++) {
    const id = PARAM_SPECS[i][0];
    const lo = PARAM_SPECS[i][1];
    const hi = PARAM_SPECS[i][2];
    let raw = NaN;
    if (coreModel && typeof coreModel.getParameterValueById === 'function') {
      try {
        raw = coreModel.getParameterValueById(id);
      } catch (err) {
        raw = NaN;
      }
    }
    const fallback = id === 'ParamEyeLOpen' || id === 'ParamEyeROpen' ? 1 : 0;
    o[id] = clamp(Number.isFinite(raw) ? raw : fallback, lo, hi);
  }
  return o;
}

// ─────────────────────────────────────────────────────────────────────────────
// 引擎
// ─────────────────────────────────────────────────────────────────────────────

export function createRigEngine() {
  let rest = null;
  let pivots = null;
  let specs = null;
  let calibrated = false;
  let timeSec = 0;
  let frameCount = 0;

  const params = createParamSnapshot();
  const springs = {
    hairBackSpring: createSpring('hairBackSpring', TUNING.hairBackOmega, TUNING.hairBackZeta),
    hairSideSpring: createSpring('hairSideSpring', TUNING.hairSideOmega, TUNING.hairSideZeta),
    hairFrontSpring: createSpring('hairFrontSpring', TUNING.hairFrontOmega, TUNING.hairFrontZeta),
    bowSpring: createSpring('bowSpring', TUNING.bowOmega, TUNING.bowZeta),
    armSpringL: createSpring('armSpringL', TUNING.armOmegaL, TUNING.armZeta),
    armSpringR: createSpring('armSpringR', TUNING.armOmegaR, TUNING.armZeta),
    // 全身扩展：裙子二阶弹簧（当前由 stage.js 读取后驱动透明分件网格；
    // 将来原生全身 .moc3 含 Skirt 部件时由 deformSkirt 直接使用）
    skirtSpring: createSpring('skirtSpring', TUNING.skirtOmega, TUNING.skirtZeta),
    // 全身扩展：髋部重心弹簧 + 左右手腕拖尾弹簧
    hipSpring: createSpring('hipSpring', TUNING.hipOmega, TUNING.hipZeta),
    wristSpringL: createSpring('wristSpringL', TUNING.wristOmega, TUNING.wristZeta),
    wristSpringR: createSpring('wristSpringR', TUNING.wristOmega, TUNING.wristZeta)
  };
  const previous = {
    primed: false,
    angleX: 0,
    angleY: 0,
    angleZ: 0,
    bodyAngleX: 0,
    bodyAngleZ: 0
  };

  // 外部口型宽窄覆盖（stage.js / 单测用）：当前 .moc3 没有 ParamMouthWidth 原生参数，
  // 走 coreModel 读写会被每帧 readRigParams 回落成 0，因此这里提供显式入口。
  // 传 null / undefined 表示清除覆盖，回到读参数（未来原生全身模型可直接接管）。
  let mouthWidthOverride = null;

  // 统一全身模型：这些 .moc3 部件被同名全尺寸分件网格取代，只隐藏渲染（opacity = 0），
  // 标定 / 枢轴 / project*Point 全部照常工作 —— 全身网格仍然逐顶点焊在它们的位移场上。
  let hiddenDrawables = new Set();
  // 已经被本引擎强制写过 opacity = 0 的部件索引：解除隐藏时要把原生透明度写回去
  const hiddenApplied = new Set();

  function setHiddenDrawables(idList) {
    hiddenDrawables = new Set();
    if (idList === true) {
      for (let i = 0; i < UNIFIED_FULLBODY_HIDE.length; i++) {
        hiddenDrawables.add(UNIFIED_FULLBODY_HIDE[i]);
      }
    } else if (Array.isArray(idList) || idList instanceof Set) {
      idList.forEach((id) => {
        if (typeof id === 'string' && id) hiddenDrawables.add(id);
      });
    }
    return hiddenDrawables;
  }

  // 每帧标量（避免在顶点循环里重复计算）
  const frame = {
    breath: 0,
    bodyRoll: 0,
    bodyYaw: 0,
    bodyPitch: 0,
    headRoll: 0,
    headCos: 1,
    headSin: 0,
    hx: 0,
    hy: 0,
    eyeOpenL: 1,
    eyeOpenR: 1,
    eyeSmileL: 0,
    eyeSmileR: 0,
    eyeBallX: 0,
    eyeBallY: 0,
    mouthOpen: 0,
    mouthForm: 0,
    mouthWidth: 0,
    mouthInsideScale: TUNING.mouthClosedScale,
    cheek: 0,
    hairFront: 0,
    hairSide: 0,
    hairBack: 0
  };

  // 复用的临时输出，避免每帧分配
  const _a = { x: 0, y: 0 };
  const _b = { x: 0, y: 0 };
  const _o = { x: 0, y: 0 };

  // ── 写入：非有限值一律回落到静止坐标，并做安全钳位 ────────────────────────
  function writeVertex(live, k, x, y, rx, ry) {
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const lim = TUNING.coordinateLimit;
      live[k] = x > lim ? lim : x < -lim ? -lim : x;
      live[k + 1] = y > lim ? lim : y < -lim ? -lim : y;
    } else {
      live[k] = rx;
      live[k + 1] = ry;
    }
  }

  // ── 脊柱权重：底部零滑移（w = t^1.35）────────────────────────────────────
  function spineWeight(y) {
    const span = pivots.spineTopY - pivots.waist.y;
    if (!(span > 1e-6)) return 1;
    const t = (y - pivots.waist.y) / span;
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return Math.pow(t, TUNING.spineExponent);
  }

  function breathWeight(y) {
    return smoothstep(pivots.waist.y, pivots.chest.y, y);
  }

  // ── 上身变换：脊柱侧倾 → 2.5D 转身 → 俯仰 → 呼吸 ──────────────────────────
  // wFixed >= 0 时使用固定权重（头部刚性继承）；否则按高度计算脊柱权重。
  function bodyPoint(x, y, wFixed, depthScale, out) {
    const fixed = wFixed >= 0;
    const w = fixed ? wFixed : spineWeight(y);

    // A. BodyAngleZ：绕 waistPivot 的脊柱弯曲
    const ang = frame.bodyRoll * w;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const dx = x - pivots.waist.x;
    const dy = y - pivots.waist.y;
    let rx = pivots.waist.x + dx * c - dy * s;
    let ry = pivots.waist.y + dx * s + dy * c;

    // B. BodyAngleX：圆柱模型 —— 宽度按 cos 压缩，前表面按 sin*depth 平移
    rx =
      pivots.chest.x +
      (rx - pivots.chest.x) * Math.cos(frame.bodyYaw) +
      Math.sin(frame.bodyYaw) * TUNING.bodyYawDepth * w * depthScale;

    // C. BodyAngleY：垂直沉降 + 绕胸腔中心的透视缩放
    ry += frame.bodyPitch * TUNING.bodyLean * w;
    const scale = 1 + frame.bodyPitch * TUNING.bodyPitchScale * w;
    rx = pivots.chest.x + (rx - pivots.chest.x) * scale;
    ry = pivots.chest.y + (ry - pivots.chest.y) * scale;

    // D. Breath：胸腔扩张 + 整体微抬
    const wb = fixed ? w : breathWeight(ry);
    rx = pivots.chest.x + (rx - pivots.chest.x) * (1 + TUNING.breathScaleX * frame.breath * wb);
    ry =
      pivots.chest.y +
      (ry - pivots.chest.y) * (1 + TUNING.breathScaleY * frame.breath * wb) +
      TUNING.breathLift * frame.breath * w;

    out.x = rx;
    out.y = ry;
    return out;
  }

  // ── 头部变换：绕 headPivot 的 AngleZ 旋转，再刚性骑在上身之上 ─────────────
  function headPoint(x, y, out) {
    const dx = x - pivots.head.x;
    const dy = y - pivots.head.y;
    const rx = pivots.head.x + dx * frame.headCos - dy * frame.headSin;
    const ry = pivots.head.y + dx * frame.headSin + dy * frame.headCos;
    return bodyPoint(rx, ry, pivots.wHead, 1, out);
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

  // 眼周远侧透视：远侧眼横向收窄 ±6%
  function eyePerspectiveX(x0, eye, side) {
    if (!eye) return x0;
    return eye.cx + (x0 - eye.cx) * (1 - TUNING.eyePerspective * frame.hx * side);
  }

  // ── 各分组形变 ────────────────────────────────────────────────────────────

  function deformTorso(spec, restPos, live) {
    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      bodyPoint(x0, y0, -1, 1, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  // ── 手臂弯曲量：deformArm 与 projectArmPoint 共用同一实现，
  //    这是"投影锁 < 1e-6"（分件网格与 .moc3 手臂零缝隙）唯一可靠的保证。
  function armBendBase(side) {
    const spring = side >= 0 ? springs.armSpringL : springs.armSpringR;
    return (
      spring.x * TUNING.armSpringGain +
      frame.bodyRoll * TUNING.armBodyFollow +
      frame.bodyYaw * TUNING.armYawSwing +
      (side >= 0 ? 1 : -1) * frame.bodyYaw * TUNING.armYawAsym
    );
  }

  // 左右手臂各自的包围盒底边（projectArmPoint 每帧按顶点调用，这里做一次性缓存）
  let armMinYCache = null;
  function armSpecOf(s) {
    if (!armMinYCache) {
      armMinYCache = { 1: null, '-1': null };
      if (specs) {
        armMinYCache[1] =
          specs.find((it) => it.group === GROUP.ARM && it.side >= 0) || null;
        armMinYCache['-1'] =
          specs.find((it) => it.group === GROUP.ARM && it.side < 0) || null;
      }
    }
    return armMinYCache[s >= 0 ? 1 : '-1'];
  }

  function deformArm(spec, restPos, live) {
    const shoulder = spec.shoulder;
    const span = shoulder.y - spec.bounds.minY;
    const inv = span > 1e-6 ? 1 / span : 0;
    const side = spec.side;
    const bendBase = armBendBase(side);

    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      // 从肩关节到手腕渐进弯曲；肩部 t=0 → 与躯干保持socket连续
      let t = (shoulder.y - y0) * inv;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const w = t <= 0 ? 0 : Math.pow(t, TUNING.armExponent);
      rotateAbout(x0, y0, shoulder.x, shoulder.y, bendBase * w, _a);
      // 呼吸：手臂外展
      const lx = _a.x + side * TUNING.armAbduct * frame.breath * t;
      bodyPoint(lx, _a.y, -1, 1, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  function deformCollar(spec, restPos, live) {
    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      bodyPoint(x0, y0, -1, TUNING.collarDepth, _o);
      writeVertex(live, k, _o.x, _o.y + TUNING.collarLift * frame.breath, x0, y0);
    }
  }

  function deformBow(spec, restPos, live) {
    const knot = pivots.bowKnot;
    const span = knot.y - spec.bounds.minY;
    const inv = span > 1e-6 ? 1 / span : 0;
    const sway = springs.bowSpring.x * TUNING.bowSpringGain;

    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      // 结以上（环）刚性跟随胸腔；结以下（飘带）渐进摆动
      let t = (knot.y - y0) * inv;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const w = t <= 0 ? 0 : Math.pow(t, TUNING.bowExponent);
      rotateAbout(x0, y0, knot.x, knot.y, sway * w, _a);
      const ly = _a.y + TUNING.bowBreath * frame.breath * (1 - w);
      bodyPoint(_a.x, ly, -1, TUNING.collarDepth, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  function deformNeck(spec, restPos, live) {
    const base = pivots.neckBase;
    const top = pivots.neckTop;
    const absHx = frame.hx < 0 ? -frame.hx : frame.hx;

    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      // Y 轴向上：u 从领口（0）到下巴（1）
      const u = smoothstep(base.y, top.y, y0);

      bodyPoint(x0, y0, -1, 1, _a); // 领口侧：纯上身变换
      headPoint(x0, y0, _b); // 下巴侧：头枢轴变换

      const m = TUNING.neckHeadBlend * u;
      let nx = _a.x + (_b.x - _a.x) * m;
      const ny = _a.y + (_b.y - _a.y) * m;

      // 圆柱侧转：中段随 ParamAngleX 扭转并略微收窄
      const bulge = Math.sin(u * Math.PI);
      nx += frame.hx * TUNING.neckTwist * bulge;
      nx = base.x + (nx - base.x) * (1 - TUNING.neckTwistSqueeze * absHx * bulge);

      writeVertex(live, k, nx, ny, x0, y0);
    }
  }

  function deformFace(spec, restPos, live) {
    const hc = pivots.headCenter;
    const chinY = spec.bounds.minY;
    const absHy = frame.hy < 0 ? -frame.hy : frame.hy;

    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];

      // 远侧脸颊略窄、近侧略饱满
      let depth = (x0 - hc.x) / hc.halfWidth;
      if (depth < -1) depth = -1;
      else if (depth > 1) depth = 1;
      const lx = hc.x + (x0 - hc.x) * (1 - TUNING.faceCheekWarp * frame.hx * depth) +
        frame.hx * TUNING.faceShiftX;

      // 下巴随 AngleY 干净地俯仰
      const tJaw = smoothstep(hc.y, chinY, y0);
      let ly = y0 + frame.hy * TUNING.faceShiftY + frame.hy * TUNING.faceJawTilt * tJaw;
      // 透视压缩
      ly = hc.y + (ly - hc.y) * (1 - TUNING.facePitchSquash * absHy);

      headPoint(lx, ly, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  function deformEar(spec, restPos, live) {
    const side = spec.side;
    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      // 后侧平面视差：X 同向但更弱，Y 与面部相反
      let lx = x0 + frame.hx * TUNING.faceShiftX * TUNING.earDepthX;
      const ly = y0 + frame.hy * TUNING.faceShiftY * TUNING.earDepthY;
      // far > 0 表示这只耳朵是远侧：向脸颊后方收；否则近侧向外迈出
      const far = frame.hx * side;
      if (far > 0) lx -= TUNING.earTuck * far;
      else lx += TUNING.earStep * -far;
      headPoint(lx, ly, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  // 面部平面（眼 / 眉 / 嘴）：1.32x 视差 + 远侧眼透视收窄
  function deformFacialPlane(spec, restPos, live, localFn) {
    const shiftX = frame.hx * TUNING.faceShiftX * TUNING.facialPlaneDepth;
    const shiftY = frame.hy * TUNING.faceShiftY * TUNING.facialPlaneDepth;
    const side = spec.side;
    const eye = spec.eye;

    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      let lx = eye ? eyePerspectiveX(x0, eye, side) : x0;
      let ly = y0;
      if (localFn) {
        localFn(spec, x0, y0, _a);
        lx = eye ? eyePerspectiveX(_a.x, eye, side) : _a.x;
        ly = _a.y;
      }
      lx += shiftX - (eye ? frame.hx * side * TUNING.eyePerspectiveShift : 0);
      ly += shiftY;
      headPoint(lx, ly, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  // ── 眼部局部形变（写入 _a）────────────────────────────────────────────────

  function eyeOpenOf(spec) {
    return spec.side >= 0 ? frame.eyeOpenL : frame.eyeOpenR;
  }

  // 眼睑微笑（ParamEyeLSmile / ParamEyeRSmile）：0..1 → 下眼睑上拱量（模型单位）。
  // 闭眼时（open → 0）微笑拱起必须收敛到 0，否则闭眼线会被顶出缝隙。
  function eyeSmileLiftOf(spec) {
    const smile = spec.side >= 0 ? frame.eyeSmileL : frame.eyeSmileR;
    const eye = spec.eye;
    if (!(smile > 0) || !eye || !(eye.height > 1e-6)) return 0;
    return smile * TUNING.eyeSmileLift * eye.height * smoothstep(0.1, 0.75, eyeOpenOf(spec));
  }

  // 眼白：自上而下闭合。上缘一路降到 yClose（把圆的 Iris 从上方干净裁掉），
  // 下缘只轻微上抬到 yClose。Iris 的原生裁剪遮罩（Iris -> EyeWhite）每帧按
  // 这里的顶点重绘，因此虹膜永远只会露出"眼白开口"里的那一块。
  function localEyeWhite(spec, x0, y0, out) {
    const eye = spec.eye;
    out.x = x0;
    if (!eye) {
      out.y = y0;
      return;
    }
    const open = eyeOpenOf(spec);
    const v = eye.height > 1e-6 ? clamp((y0 - eye.minY) / eye.height, 0, 1) : 0;
    // 上缘线性下压；下缘用二次曲线只做"轻微"上抬 —— 闭眼必须是自上而下的动作。
    const topClose = 1 - open;
    const botClose = Math.pow(1 - open, 2.0);
    const yTop = lerp(eye.maxY, eye.yClose + TUNING.eyeSliverHalf, topClose);
    // 微笑：下缘额外上拱（柔和眼神），但绝不允许越过上缘
    const smileLift = eyeSmileLiftOf(spec);
    let yBot = lerp(eye.minY, eye.yClose - TUNING.eyeSliverHalf, botClose) + smileLift;
    const yBotMax = yTop - TUNING.eyeSliverHalf * 2;
    if (yBot > yBotMax) yBot = yBotMax;
    out.y = lerp(yBot, yTop, v);
  }

  // 虹膜：纵向 100% 保持圆（scaleY = 1），只做视线平移 + 闭眼时极轻微的下随。
  // 上方被下压的上眼睑 / 上睫毛遮住的部分交给原生 Iris -> EyeWhite 裁剪遮罩裁掉，
  // 绝不能把圆虹膜压成"煎饼"——那正是 half-lid 显得假的原因。
  function localIris(spec, x0, y0, out) {
    const eye = spec.eye;
    out.x = x0;
    if (!eye) {
      out.y = y0;
      return;
    }
    const open = eyeOpenOf(spec);
    const closed = 1 - open;
    // 闭眼时视线回中并阻尼
    const gaze = 0.35 + 0.65 * smoothstep(0, 0.6, open);
    const gx = frame.eyeBallX * TUNING.irisGazeX * eye.width * gaze;
    const gy = frame.eyeBallY * TUNING.irisGazeY * eye.height * (0.2 + 0.8 * open);
    out.x = x0 + gx;
    out.y = y0 + gy - closed * TUNING.irisFollow * eye.height;
  }

  // 上眼睑皮肤（LID_UPPER）：顶边钉在脸上（v = 0），下缘与 UpperLash 共用同一个
  // dyArch 下落到 yClose —— 因此上睫毛与上眼睑之间永远零缝隙，闭眼时 100% 盖住眼窝。
  function localUpperLid(spec, x0, y0, out) {
    const eye = spec.eye;
    const b = spec.bounds;
    const closed = 1 - eyeOpenOf(spec);
    out.x = x0;
    if (!eye || closed <= 0) {
      out.y = y0;
      return;
    }
    const dyArch = (eye.yClose - eye.maxY) * closed * TUNING.upperLashFollow;
    const archSpan = Math.max(b.maxY - eye.maxY, 1e-4);
    const v = clamp((b.maxY - y0) / archSpan, 0, 1);
    out.y = y0 + dyArch * v;
  }

  // 上睫毛（LASH_UPPER）：以 eye.maxY 为起点按 upperLashFollow 精确跟随眼白上缘，
  // 因此 silent(0.45) / 半闭(0.20) / 全闭(0.00) 下睫毛拱形与眼白上缘都是 0px 缝隙；
  // 外眼角下垂的睫毛尖被 droopFlatten 轻轻抹平，避免闭眼时戳出脸颊。
  function localUpperLash(spec, x0, y0, out) {
    const eye = spec.eye;
    const b = spec.bounds;
    const closed = 1 - eyeOpenOf(spec);
    if (!eye || closed <= 0) {
      out.x = x0;
      out.y = y0;
      return;
    }
    let u = b.width > 1e-6 ? (x0 - b.cx) / (b.width * 0.5) : 0;
    if (u < -1) u = -1;
    else if (u > 1) u = 1;
    const dyArch = (eye.yClose - eye.maxY) * closed * TUNING.upperLashFollow;
    const droopFlatten = Math.max(0, eye.maxY - y0) * closed * 0.55;
    out.x = b.cx + (x0 - b.cx) * (1 + TUNING.upperLashWiden * closed);
    out.y = y0 + dyArch + droopFlatten - closed * TUNING.blinkArch * eye.height * (1 - u * u);
  }

  // 下眼睑皮肤（LID_LOWER）：下缘钉在脸颊上，上缘平滑收到 yClose。
  // 用二次 botClose：闭眼前半段下眼睑几乎不动，只在最后瞬间收口。
  function localLowerLid(spec, x0, y0, out) {
    const eye = spec.eye;
    const b = spec.bounds;
    const closed = 1 - eyeOpenOf(spec);
    const smileLift = eyeSmileLiftOf(spec);
    out.x = x0;
    if (!eye || (closed <= 0 && smileLift <= 0)) {
      out.y = y0;
      return;
    }
    if (!(b.height > 1e-6)) {
      out.y = y0;
      return;
    }
    const botClose = Math.pow(1 - eyeOpenOf(spec), 2.0);
    let sClosed = (eye.yClose - b.minY) / b.height;
    if (sClosed < 0.2) sClosed = 0.2;
    else if (sClosed > 3) sClosed = 3;
    const s = 1 + (sClosed - 1) * botClose;
    // 微笑：上缘（贴近眼白的一侧）上拱，下缘钉死在脸颊上 —— 保持"卧蚕"般柔和弧度
    const v = clamp((y0 - b.minY) / b.height, 0, 1);
    out.y = b.minY + (y0 - b.minY) * s + smileLift * v * v;
  }

  // 下睫毛（LASH_LOWER）：全部顶点整体上移到 yClose —— 绝不钉死下缘，
  // 否则闭眼时会在眼睑下方留下一只悬空的 U 形眼窝。配合 applyToDrawables 里的
  // 透明度淡出，闭眼时这条睫毛完全消失。同样走二次 botClose，与下眼睑同步。
  function localLowerLash(spec, x0, y0, out) {
    const eye = spec.eye;
    const b = spec.bounds;
    const closed = 1 - eyeOpenOf(spec);
    const smileLift = eyeSmileLiftOf(spec);
    out.x = x0;
    if (!eye || (closed <= 0 && smileLift <= 0)) {
      out.y = y0;
      return;
    }
    const botClose = Math.pow(1 - eyeOpenOf(spec), 2.0);
    // 微笑：整条下睫毛纯平移上拱（厚度 100% 保持，绝不纵向拉伸）
    out.y =
      y0 +
      (eye.yClose - b.cy) * botClose * TUNING.lowerLashFollow +
      smileLift * TUNING.eyeSmileLashLift;
  }

  function localBrow(spec, x0, y0, out) {
    const brow = spec.brow;
    if (!brow) {
      out.x = x0;
      out.y = y0;
      return;
    }
    const left = spec.side >= 0;
    const browY = left ? params.ParamBrowLY : params.ParamBrowRY;
    const browAngle = left ? params.ParamBrowLAngle : params.ParamBrowRAngle;
    const browForm = left ? params.ParamBrowLForm : params.ParamBrowRForm;
    // 正角度 = 内侧下压（严肃）；左右镜像
    const angle = -spec.side * browAngle * degToRad(TUNING.browMaxRotationDeg);
    rotateAbout(x0, y0, brow.x, brow.y, angle, out);

    // ── ParamBrowLForm / ParamBrowRForm：真正的顶点形变 ────────────────────────
    // u ∈ [-1, 1]：+1 = 靠脸中线的眉心，-1 = 眉尾（spec.side 决定左右镜像）
    const b = spec.bounds;
    const halfW = b.width > 1e-6 ? b.width * 0.5 : 1;
    const inward = spec.side >= 0 ? b.cx - x0 : x0 - b.cx;
    let u = inward / halfW;
    if (u < -1) u = -1;
    else if (u > 1) u = 1;

    if (browForm < 0) {
      const k = -browForm;
      if (browAngle > 0) {
        // 负 Form + 正 Angle（uneasy）：八字忧虑弯折 —— 眉心再上挑、眉尾再下压，
        // 中段微微下凹，让眉毛呈"弯"而不是"直"的一字。
        out.y += k * TUNING.browFormBend * (u > 0 ? u * u : -0.6 * u * u) -
          k * TUNING.browFormSag * (1 - u * u);
      } else {
        // 负 Form + 非正 Angle（resolve）：平直凌厉 —— 抹平眉体自然弧度并收窄，
        // 眉心保持下压，得到一条压平、锐利的直线眉。
        const flat = 1 - TUNING.browFormFlatten * k;
        out.y = brow.y + (out.y - brow.y) * flat;
        out.x = brow.x + (out.x - brow.x) * (1 + TUNING.browFormSharpen * k);
      }
    } else if (browForm > 0) {
      // 正 Form：眉心整体下压 + 眉体压平（预留：将来若有"压眉"类表情可直接使用）
      const flat = 1 - TUNING.browFormFlatten * browForm;
      out.y = brow.y + (out.y - brow.y) * flat - browForm * TUNING.browFormPress * (u > 0 ? u : 0);
    }

    out.y += browY * TUNING.browShift;
  }

  // ── 嘴部局部形变 ──────────────────────────────────────────────────────────

  // 口型宽窄（mouthWidth ∈ [-1, 1]）的横向缩放：
  //   负值收圆（U / O）→ 横向收拢；正值横展（I / E）→ 横向展开。
  //   form 带来的宽度变化与之叠加，但总宽度被钳制在动漫少女嘴部的安全比例内。
  function mouthWidthScale() {
    const w = frame.mouthWidth;
    if (!(w !== 0)) return 1;
    return w < 0
      ? 1 + TUNING.mouthWidthNarrow * w
      : 1 + TUNING.mouthWidthWide * w;
  }

  // 口型宽窄带来的纵向开合修正：收圆时略微加高（O / U 的"圆"），横展时略微压扁（I / E 的"扁"）。
  // 修正量按开口度线性生效 —— 闭嘴（open = 0）时必须严格为 1，否则口腔会被"撑开"露出缝隙。
  function mouthHeightScale() {
    const w = frame.mouthWidth;
    if (!(w !== 0)) return 1;
    const k = w < 0 ? TUNING.mouthWidthRoundHeight * -w : -TUNING.mouthWidthFlatHeight * w;
    return 1 + k * frame.mouthOpen;
  }

  // 嘴角（|u| → 1）随宽窄产生的内收 / 外拉位移量（模型单位）。
  function mouthCornerShift(u) {
    const w = frame.mouthWidth;
    if (!(w !== 0)) return 0;
    const a = u < 0 ? -u : u;
    const e = a * a;
    return w < 0
      ? -TUNING.mouthWidthCornerPucker * -w * e
      : TUNING.mouthWidthCornerSpread * w * e;
  }

  function mouthCurveAt(x0) {
    const m = pivots.mouth;
    let u = (x0 - m.x) / m.halfWidth;
    if (u < -1) u = -1;
    else if (u > 1) u = 1;
    return frame.mouthForm * TUNING.mouthCurve * (u * u - 0.35);
  }

  function localMouthInside(spec, x0, y0, out) {
    const m = pivots.mouth;
    const widen = (1 + TUNING.mouthInsideWiden * frame.mouthOpen) *
      (1 + TUNING.mouthWiden * frame.mouthForm * 0.5) *
      mouthWidthScale();
    let u = (x0 - m.x) / m.halfWidth;
    if (u < -1) u = -1;
    else if (u > 1) u = 1;
    out.x = m.x + (x0 - m.x) * widen + (u < 0 ? -1 : 1) * mouthCornerShift(u);
    // 静止时纵向塌缩到 2%，完全藏在上下唇之后
    out.y =
      m.y +
      (y0 - m.y) * frame.mouthInsideScale * mouthHeightScale() +
      mouthCurveAt(x0);
  }

  function localLipUpper(spec, x0, y0, out) {
    const m = pivots.mouth;
    const h = m.lipUpperHeight > 1e-6 ? m.lipUpperHeight : 1;
    let w = 1 - (y0 - m.y) / h;
    if (w < 0) w = 0;
    else if (w > 1) w = 1;
    let u = (x0 - m.x) / m.halfWidth;
    if (u < -1) u = -1;
    else if (u > 1) u = 1;
    out.x =
      m.x +
      (x0 - m.x) * (1 + TUNING.mouthWiden * frame.mouthForm) * mouthWidthScale() +
      (u < 0 ? -1 : 1) * mouthCornerShift(u);
    out.y =
      y0 +
      TUNING.mouthUpperShare *
        frame.mouthOpen *
        m.openHeight *
        w *
        mouthHeightScale() +
      mouthCurveAt(x0);
  }

  function localLipLower(spec, x0, y0, out) {
    const m = pivots.mouth;
    const h = m.lipLowerHeight > 1e-6 ? m.lipLowerHeight : 1;
    let w = 1 - (m.y - y0) / h;
    if (w < 0) w = 0;
    else if (w > 1) w = 1;
    let u = (x0 - m.x) / m.halfWidth;
    if (u < -1) u = -1;
    else if (u > 1) u = 1;
    out.x =
      m.x +
      (x0 - m.x) * (1 + TUNING.mouthWiden * frame.mouthForm) * mouthWidthScale() +
      (u < 0 ? -1 : 1) * mouthCornerShift(u);
    out.y =
      y0 -
      TUNING.mouthLowerShare *
        frame.mouthOpen *
        m.openHeight *
        w *
        mouthHeightScale() +
      mouthCurveAt(x0);
  }

  // ── 头发 ──────────────────────────────────────────────────────────────────

  // 发箍（HEADBAND）：硬质饰品，100% 骑在颅骨上 —— 只有头部 2.5D 视差，
  // 绝不参与 hairFrontSpring 的松散摆动，也绝不被 bangSwayLift 抬起。
  function deformHeadband(spec, restPos, live) {
    const shiftX = frame.hx * TUNING.faceShiftX * TUNING.headbandDepth;
    const shiftY = frame.hy * TUNING.faceShiftY * TUNING.headbandDepth * TUNING.frontHairDepthY;

    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      headPoint(x0 + shiftX, y0 + shiftY, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  // 前发（BANG）：根部（t = 0）深度锁死在 headbandDepth（与发箍完全一致，
  // 因此发根永远 100% 藏在内侧的发箍之下，不会穿出），向发梢平滑过渡到 frontHairDepth；
  // 弹簧摆动从 0 起按 t^1.5 增长 —— 根部绝对不动，只有发梢抖动。
  function deformFrontHair(spec, restPos, live) {
    const rootY = pivots.hairRootY;
    const span = rootY - spec.bounds.minY;
    const inv = span > 1e-6 ? 1 / span : 0;
    const sway = springs.hairFrontSpring.x + frame.hairFront * TUNING.hairParamGain;
    const absSway = sway < 0 ? -sway : sway;

    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      let t = (rootY - y0) * inv;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const w = t <= 0 ? 0 : Math.pow(t, 1.5);
      const depth = lerp(TUNING.headbandDepth, TUNING.frontHairDepth, t);
      const shiftX = frame.hx * TUNING.faceShiftX * depth;
      const shiftY = frame.hy * TUNING.faceShiftY * depth * TUNING.frontHairDepthY;
      const lx = x0 + shiftX + sway * w;
      const ly = y0 + shiftY - absSway * TUNING.bangSwayLift * w;
      headPoint(lx, ly, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  // 侧发：上端鬓角根部（t <= 0.14）完全锁死在颅骨上（w === 0 且 depth === headbandDepth），
  // 之后才平滑过渡到垂坠的侧发深度，并绕 root 做反向抵消头/身倾斜的摆动 + S 形曲线。
  function deformSideLock(spec, restPos, live) {
    const root = spec.root;
    const span = root.y - spec.bounds.minY;
    const inv = span > 1e-6 ? 1 / span : 0;
    const side = spec.side;
    const hangBase = -(frame.headRoll + frame.bodyRoll) * TUNING.sideLockHang;
    const springRot =
      (springs.hairSideSpring.x + frame.hairSide * TUNING.hairParamGain) *
      TUNING.sideLockSpringGain;

    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      let t = (root.y - y0) * inv;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const hangRaw = smoothstep(0.14, 0.92, t);
      const w = hangRaw <= 0 ? 0 : Math.pow(hangRaw, TUNING.sideLockExponent);
      const depth = lerp(TUNING.headbandDepth, TUNING.sideLockDepth, smoothstep(0.05, 0.35, t));
      const shiftX = frame.hx * TUNING.faceShiftX * depth;
      const shiftY = frame.hy * TUNING.faceShiftY * depth;
      rotateAbout(x0, y0, root.x, root.y, (hangBase + springRot) * w, _a);
      const lx =
        _a.x +
        TUNING.sideLockCurve * Math.sin(t * Math.PI * 1.6) * w * (1 - 0.3 * t) * side +
        shiftX;
      const ly = _a.y + shiftY;
      headPoint(lx, ly, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  // 后发：头顶冠部以 -0.42x 反向视差跟随头部（立刻产生体积感），
  // 下垂长度从刚性冠部惯性平滑过渡到 hairBackSpring 的摆动 / 正弦波纹 / 呼吸起伏。
  // 关键：枢轴与纵向跨度取自 derivePivots 的统一值（pivots.hairBackPivot /
  // hairBackMaxY / hairBackMinY），绝不读取 spec.bounds / spec.root ——
  // 这样 HairBack_C / _L / _R 的每个顶点都经历同一个连续位移场 f(x0, y0)，
  // 重叠区域在任何倾角下都零撕裂。
  function deformBackHair(spec, restPos, live) {
    const root = pivots.hairBackPivot;
    const topY = pivots.hairBackMaxY;
    const span = pivots.hairBackMaxY - pivots.hairBackMinY;
    const inv = span > 1e-6 ? 1 / span : 0;
    const spring = springs.hairBackSpring;
    const hangBase = -(frame.headRoll + frame.bodyRoll) * TUNING.backHairHang;
    const sway = spring.x + frame.hairBack * TUNING.hairParamGain;
    const phase = spring.wavePhase;
    const amp = TUNING.backHairWaveAmp + (spring.x < 0 ? -spring.x : spring.x) *
      TUNING.backHairWaveSwayGain;

    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      let t = (topY - y0) * inv;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;

      const crownW = 1 - smoothstep(0, TUNING.backHairCrownEnd, t);
      const hangRaw = smoothstep(TUNING.backHairHangStart, 1, t);
      const hangW = hangRaw <= 0 ? 0 : Math.pow(hangRaw, TUNING.backHairHangExponent);

      // 后侧平面反向视差：冠部最强，向下发丝逐渐减弱
      const depth = TUNING.backHairDepth * (0.3 + 0.7 * crownW);
      let lx = x0 + frame.hx * TUNING.faceShiftX * depth;
      let ly = y0 + frame.hy * TUNING.faceShiftY * depth;

      // 垂坠钟摆
      if (hangW > 0) {
        rotateAbout(lx, ly, root.x, root.y, hangBase * hangW, _a);
        lx = _a.x + sway * hangW + Math.sin(phase + t * TUNING.backHairWaveK) * amp * hangW;
        ly = _a.y + frame.breath * TUNING.backHairBreath * hangW * Math.sin(t * Math.PI);
      }

      headPoint(lx, ly, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  function deformUnknown(spec, restPos, live) {
    // 未识别的部件：只跟随上身/头部，避免撕裂
    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      bodyPoint(x0, y0, -1, 1, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  // ── 全身扩展部件（未来原生全身 .moc3）──────────────────────────────────────
  // 裙子（SKIRT）：腰线（t = 0）钉在上身底部，绝不露缝；下摆渐进跟随
  // skirtSpring + BodyAngleZ，并带极轻微的透视拉伸。
  function deformSkirt(spec, restPos, live) {
    const waist = pivots.waist;
    const span = waist.y - spec.bounds.minY;
    const inv = span > 1e-6 ? 1 / span : 0;
    const sway = springs.skirtSpring.x * TUNING.skirtSpringGain + frame.bodyRoll * 0.6;
    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      let t = (waist.y - y0) * inv;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const w = t <= 0 ? 0 : Math.pow(t, 1.25);
      rotateAbout(x0, y0, waist.x, waist.y, sway * w, _a);
      const lx = _a.x + frame.breath * TUNING.skirtBreath * w;
      bodyPoint(lx, _a.y, -1, 1, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  // 腿（LEG）：双脚钉死为稳定基准，只做极克制的重心平移 / 微倾。
  // 髋部（t = 0）完全跟随上身，脚底（t = 1）100% 保持静止 —— 双脚稳稳立住不飘移。
  function deformLeg(spec, restPos, live) {
    const hip = pivots.waist;
    const span = hip.y - spec.bounds.minY;
    const inv = span > 1e-6 ? 1 / span : 0;
    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      let t = (hip.y - y0) * inv;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      // follow = 1（髋）→ 0（脚底）：脚底严格钉在地面
      const follow = (1 - t) * (1 - t);
      if (follow <= 0) {
        writeVertex(live, k, x0, y0, x0, y0);
        continue;
      }
      bodyPoint(x0, y0, -1, 1, _o);
      writeVertex(
        live,
        k,
        x0 + (_o.x - x0) * follow,
        y0 + (_o.y - y0) * follow,
        x0,
        y0
      );
    }
  }

  // 手（HAND）：跟随 armSpringR / armSpringL 与 BodyAngleZ，顶部始终藏在袖口下。
  function deformHand(spec, restPos, live) {
    const shoulder = spec.side >= 0 ? pivots.shoulderL : pivots.shoulderR;
    const spring = spec.side >= 0 ? springs.armSpringL : springs.armSpringR;
    const span = shoulder.y - spec.bounds.maxY;
    const inv = span > 1e-6 ? 1 / span : 0;
    const bend = spring.x * TUNING.armSpringGain + frame.bodyRoll * TUNING.armBodyFollow;
    for (let k = 0; k < restPos.length; k += 2) {
      const x0 = restPos[k];
      const y0 = restPos[k + 1];
      let t = (shoulder.y - y0) * inv;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const w = t <= 0 ? 0 : Math.pow(t, TUNING.armExponent);
      rotateAbout(x0, y0, shoulder.x, shoulder.y, bend * w, _a);
      bodyPoint(_a.x, _a.y, -1, 1, _o);
      writeVertex(live, k, _o.x, _o.y, x0, y0);
    }
  }

  // ── 每帧标量 ──────────────────────────────────────────────────────────────

  function updateFrameScalars() {
    frame.breath = params.ParamBreath;
    frame.bodyRoll = degToRad(params.ParamBodyAngleZ) * TUNING.bodyRollGain;
    frame.bodyYaw = degToRad(params.ParamBodyAngleX);
    frame.bodyPitch = params.ParamBodyAngleY / 10;
    frame.headRoll = degToRad(params.ParamAngleZ) * TUNING.headRollGain;
    frame.headCos = Math.cos(frame.headRoll);
    frame.headSin = Math.sin(frame.headRoll);
    frame.hx = expressiveRange(params.ParamAngleX / 30);
    frame.hy = expressiveRange(params.ParamAngleY / 30);

    frame.eyeOpenL = params.ParamEyeLOpen;
    frame.eyeOpenR = params.ParamEyeROpen;
    frame.eyeSmileL = params.ParamEyeLSmile;
    frame.eyeSmileR = params.ParamEyeRSmile;
    frame.eyeBallX = params.ParamEyeBallX;
    frame.eyeBallY = params.ParamEyeBallY;
    frame.cheek = params.ParamCheek;

    frame.mouthOpen = params.ParamMouthOpenY;
    frame.mouthForm = params.ParamMouthForm;
    frame.mouthWidth = mouthWidthOverride !== null
      ? clamp(mouthWidthOverride, -1, 1)
      : params.ParamMouthWidth;
    frame.mouthInsideScale = lerp(
      TUNING.mouthClosedScale,
      1,
      Math.pow(frame.mouthOpen, 0.85)
    );

    frame.hairFront = params.ParamHairFront;
    frame.hairSide = params.ParamHairSide;
    frame.hairBack = params.ParamHairBack;
  }

  function applyLocalDeform(spec, restPos, live) {
    switch (spec.group) {
      case GROUP.EYE_WHITE:
        deformFacialPlane(spec, restPos, live, localEyeWhite);
        return;
      case GROUP.IRIS:
        deformFacialPlane(spec, restPos, live, localIris);
        return;
      case GROUP.LID_UPPER:
        deformFacialPlane(spec, restPos, live, localUpperLid);
        return;
      case GROUP.LASH_UPPER:
        deformFacialPlane(spec, restPos, live, localUpperLash);
        return;
      case GROUP.LID_LOWER:
        deformFacialPlane(spec, restPos, live, localLowerLid);
        return;
      case GROUP.LASH_LOWER:
        deformFacialPlane(spec, restPos, live, localLowerLash);
        return;
      case GROUP.BROW:
        deformFacialPlane(spec, restPos, live, localBrow);
        return;
      case GROUP.MOUTH_INSIDE:
        deformFacialPlane(spec, restPos, live, localMouthInside);
        return;
      case GROUP.LIP_UPPER:
        deformFacialPlane(spec, restPos, live, localLipUpper);
        return;
      case GROUP.LIP_LOWER:
        deformFacialPlane(spec, restPos, live, localLipLower);
        return;
      default:
        deformFacialPlane(spec, restPos, live, null);
    }
  }

  // ── 物理 ──────────────────────────────────────────────────────────────────

  function resetSprings() {
    const keys = Object.keys(springs);
    for (let i = 0; i < keys.length; i++) {
      const s = springs[keys[i]];
      s.x = 0;
      s.v = 0;
      s.target = 0;
      s.external = 0;
      s.wavePhase = 0;
    }
    previous.primed = false;
    timeSec = 0;
  }

  function stepPhysics(dtSec, inputs) {
    const dt = clamp(Number.isFinite(dtSec) ? dtSec : 0, TUNING.dtMin, TUNING.dtMax);
    const src = inputs || params;

    const angleX = clamp(Number.isFinite(src.ParamAngleX) ? src.ParamAngleX : 0, -30, 30);
    const angleY = clamp(Number.isFinite(src.ParamAngleY) ? src.ParamAngleY : 0, -30, 30);
    const angleZ = clamp(Number.isFinite(src.ParamAngleZ) ? src.ParamAngleZ : 0, -30, 30);
    const bodyX = clamp(Number.isFinite(src.ParamBodyAngleX) ? src.ParamBodyAngleX : 0, -10, 10);
    const bodyZ = clamp(Number.isFinite(src.ParamBodyAngleZ) ? src.ParamBodyAngleZ : 0, -10, 10);

    let wAngleX = 0;
    let wAngleY = 0;
    let wAngleZ = 0;
    let wBodyX = 0;
    let wBodyZ = 0;
    if (previous.primed && dt > 0) {
      const lim = TUNING.angularVelocityLimit;
      wAngleX = clamp((angleX - previous.angleX) / dt, -lim, lim);
      wAngleY = clamp((angleY - previous.angleY) / dt, -lim, lim);
      wAngleZ = clamp((angleZ - previous.angleZ) / dt, -lim, lim);
      wBodyX = clamp((bodyX - previous.bodyAngleX) / dt, -lim, lim);
      wBodyZ = clamp((bodyZ - previous.bodyAngleZ) / dt, -lim, lim);
    }
    previous.primed = true;
    previous.angleX = angleX;
    previous.angleY = angleY;
    previous.angleZ = angleZ;
    previous.bodyAngleX = bodyX;
    previous.bodyAngleZ = bodyZ;

    timeSec += dt;
    const t = timeSec;

    // 微风：三个互质周期的小幅正弦
    const breeze =
      0.55 * Math.sin(t * 0.83) + 0.3 * Math.sin(t * 2.17 + 1.7) + 0.35 * Math.sin(t * 0.31 + 0.5);

    const tilt = angleZ + bodyZ;

    stepSpring(
      springs.hairBackSpring,
      -tilt * TUNING.hairBackTilt + breeze * TUNING.hairBackBreeze,
      -(wAngleZ + wBodyZ) * TUNING.hairBackExternal - wAngleX * TUNING.hairBackExternalX,
      dt
    );
    stepSpring(
      springs.hairSideSpring,
      -tilt * TUNING.hairSideTilt + breeze * TUNING.hairSideBreeze,
      -(wAngleZ + wBodyZ) * TUNING.hairSideExternal - wAngleX * TUNING.hairSideExternalX,
      dt
    );
    stepSpring(
      springs.hairFrontSpring,
      -tilt * TUNING.hairFrontTilt + breeze * TUNING.hairFrontBreeze,
      -(wAngleZ + wBodyZ) * TUNING.hairFrontExternal - wAngleX * TUNING.hairFrontExternalX,
      dt
    );
    stepSpring(
      springs.bowSpring,
      -bodyZ * TUNING.bowTilt + breeze * TUNING.bowBreeze,
      -wBodyZ * TUNING.bowExternal - wAngleX * TUNING.bowExternalX,
      dt
    );
    stepSpring(
      springs.armSpringL,
      -bodyZ * TUNING.armTilt + breeze * TUNING.armBreeze,
      -wBodyZ * TUNING.armExternal - wAngleY * TUNING.armExternal * 0.5 - wBodyX * TUNING.armExternalX,
      dt
    );
    stepSpring(
      springs.armSpringR,
      -bodyZ * TUNING.armTilt - breeze * TUNING.armBreeze,
      -wBodyZ * TUNING.armExternal - wAngleY * TUNING.armExternal * 0.5 + wBodyX * TUNING.armExternalX,
      dt
    );
    // 裙子：只跟随上身（腰线以下），外激励含水平转身速度 wBodyX（重心右移时裙摆向左拖尾）
    stepSpring(
      springs.skirtSpring,
      -bodyZ * TUNING.skirtTilt + breeze * TUNING.skirtBreeze,
      -wBodyZ * TUNING.skirtExternal +
        wAngleX * TUNING.skirtExternalX +
        wBodyX * TUNING.skirtExternalBodyX,
      dt
    );

    // 髋部重心：ParamBodyAngleX 与 -ParamBodyAngleZ 同向叠加（pointer 向右时
    // bx > 0、bz < 0，两者都把重心推向右侧，绝不相消），外加站立时的有机微晃。
    const hipMicro =
      TUNING.hipIdleAmp *
      (0.65 * Math.sin((t * Math.PI * 2) / TUNING.hipIdlePeriodA) +
        0.35 * Math.sin((t * Math.PI * 2) / TUNING.hipIdlePeriodB + 1.3));
    stepSpring(
      springs.hipSpring,
      (bodyX / 10) * TUNING.hipTiltX -
        (bodyZ / 10) * TUNING.hipTiltZ +
        breeze * TUNING.hipBreeze +
        hipMicro,
      -wBodyX * TUNING.hipExternalX + wBodyZ * TUNING.hipExternalZ,
      dt
    );

    // 手腕：目标跟随对应手臂弹簧（自身二阶滞后 → 甩腕），外激励取手臂速度
    stepSpring(
      springs.wristSpringL,
      springs.armSpringL.x * TUNING.wristFollow,
      springs.armSpringL.v * TUNING.wristExternal,
      dt
    );
    stepSpring(
      springs.wristSpringR,
      springs.armSpringR.x * TUNING.wristFollow,
      springs.armSpringR.v * TUNING.wristExternal,
      dt
    );

    // 波纹相位：运动越快推进越快（后发 + 裙摆共用同一套推进律）
    const wrap = Math.PI * 2 * 512;
    const back = springs.hairBackSpring;
    back.wavePhase +=
      dt *
      (TUNING.waveBaseSpeed +
        (back.v < 0 ? -back.v : back.v) * TUNING.waveVelocityGain +
        (back.external < 0 ? -back.external : back.external) * TUNING.waveExternalGain);
    if (back.wavePhase > wrap) back.wavePhase -= wrap;
    if (!Number.isFinite(back.wavePhase)) back.wavePhase = 0;

    const skirt = springs.skirtSpring;
    skirt.wavePhase +=
      dt *
      (TUNING.waveBaseSpeed +
        (skirt.v < 0 ? -skirt.v : skirt.v) * TUNING.waveVelocityGain +
        (skirt.external < 0 ? -skirt.external : skirt.external) * TUNING.waveExternalGain);
    if (skirt.wavePhase > wrap) skirt.wavePhase -= wrap;
    if (!Number.isFinite(skirt.wavePhase)) skirt.wavePhase = 0;

    return springs;
  }

  // ── 标定 ──────────────────────────────────────────────────────────────────

  function buildSpecs() {
    specs = [];
    armMinYCache = null;
    hiddenApplied.clear();
    for (let i = 0; i < rest.items.length; i++) {
      const item = rest.items[i];
      let side = item.side;
      // 无后缀时按包围盒中心推断左右
      if (side === 0 && item.bounds.cx !== 0) side = item.bounds.cx > 0 ? 1 : -1;

      const spec = {
        item,
        index: item.index,
        group: item.group,
        side,
        bounds: item.bounds,
        shoulder: null,
        root: null,
        eye: null,
        brow: null
      };

      if (item.group === GROUP.ARM) {
        spec.shoulder = side >= 0 ? pivots.shoulderL : pivots.shoulderR;
      } else if (item.group === GROUP.SIDELOCK) {
        // 侧发是脸两侧各自独立的发束，per-side 枢轴是设计意图；
        // 后发（HAIRBACK）故意不给 spec.root：它改用 pivots.hairBackPivot 这个统一枢轴。
        spec.root = { x: item.bounds.cx, y: item.bounds.maxY };
      }

      const isEye =
        item.group === GROUP.EYE_WHITE ||
        item.group === GROUP.IRIS ||
        item.group === GROUP.LID_UPPER ||
        item.group === GROUP.LID_LOWER ||
        item.group === GROUP.LASH_UPPER ||
        item.group === GROUP.LASH_LOWER;
      if (isEye) spec.eye = side >= 0 ? pivots.eyeL : pivots.eyeR;
      if (item.group === GROUP.BROW) spec.brow = side >= 0 ? pivots.browL : pivots.browR;

      specs.push(spec);
    }
  }

  // 抓取"全参数回默认值"的静止姿态。若无法安全地复位参数，则退化为直接快照当前顶点。
  // 入参可以是 coreModel、Core 原生 model，或直接是 `drawables` 容器（此时无法复位参数，
  // 适用于"刚加载、全部参数仍在默认值"的首次标定）。
  function calibrate(coreModel) {
    const native = (coreModel && coreModel._model) || coreModel;
    let drawables = native && native.drawables;
    let owner = native;
    if (!drawables && native && native.vertexPositions && native.ids) {
      drawables = native;
      owner = null;
    }
    if (!drawables || !drawables.vertexPositions) return false;

    const prm = owner && owner.parameters;
    let saved = null;
    if (
      prm &&
      prm.values &&
      prm.defaultValues &&
      prm.values.length === prm.defaultValues.length &&
      typeof owner.update === 'function'
    ) {
      saved = new Float32Array(prm.values.length);
      for (let i = 0; i < prm.values.length; i++) {
        saved[i] = prm.values[i];
        prm.values[i] = prm.defaultValues[i];
      }
      try {
        owner.update();
      } catch (err) {
        saved = null;
      }
    }

    rest = captureRestPose(drawables);

    if (saved) {
      for (let i = 0; i < prm.values.length; i++) prm.values[i] = saved[i];
      try {
        owner.update();
      } catch (err) {
        /* 恢复失败不影响已抓取的静止姿态 */
      }
    }

    if (rest.count === 0) {
      rest = null;
      calibrated = false;
      return false;
    }

    pivots = derivePivots(rest);
    buildSpecs();
    resetSprings();
    calibrated = true;
    return true;
  }

  // ── 主入口 ────────────────────────────────────────────────────────────────

  function applyToDrawables(coreModel, dtSec) {
    if (!coreModel) return false;
    const native = coreModel._model || coreModel;
    const drawables = native && native.drawables;
    if (!drawables || !drawables.vertexPositions) return false;

    if (!calibrated || !rest || rest.source !== drawables) {
      if (!calibrate(coreModel)) return false;
    }

    readRigParams(coreModel, params);
    stepPhysics(dtSec, params);
    updateFrameScalars();

    // 眉/嘴的左右取值在各自的 local 函数里按 spec.side 直接读取 params
    const positions = drawables.vertexPositions;
    const dynamicFlags = drawables.dynamicFlags;
    const opacities = drawables.opacities;
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      const restPos = spec.item.rest;
      const live = positions[spec.item.index];
      // 永不替换数组引用；长度不符时跳过该部件
      if (!live || live.length !== restPos.length) continue;

      switch (spec.group) {
        case GROUP.TORSO:
          deformTorso(spec, restPos, live);
          break;
        case GROUP.ARM:
          deformArm(spec, restPos, live);
          break;
        case GROUP.COLLAR:
          deformCollar(spec, restPos, live);
          break;
        case GROUP.BOW:
          deformBow(spec, restPos, live);
          break;
        case GROUP.NECK:
          deformNeck(spec, restPos, live);
          break;
        case GROUP.FACE:
          deformFace(spec, restPos, live);
          break;
        case GROUP.EAR:
          deformEar(spec, restPos, live);
          break;
        case GROUP.EYE_WHITE:
        case GROUP.IRIS:
        case GROUP.LID_UPPER:
        case GROUP.LID_LOWER:
        case GROUP.LASH_UPPER:
        case GROUP.LASH_LOWER:
        case GROUP.BROW:
        case GROUP.MOUTH_INSIDE:
        case GROUP.LIP_UPPER:
        case GROUP.LIP_LOWER:
          applyLocalDeform(spec, restPos, live);
          break;
        case GROUP.BANG:
          deformFrontHair(spec, restPos, live);
          break;
        case GROUP.HEADBAND:
          deformHeadband(spec, restPos, live);
          break;
        case GROUP.SIDELOCK:
          deformSideLock(spec, restPos, live);
          break;
        case GROUP.HAIRBACK:
          deformBackHair(spec, restPos, live);
          break;
        case GROUP.SKIRT:
          deformSkirt(spec, restPos, live);
          break;
        case GROUP.LEG:
          deformLeg(spec, restPos, live);
          break;
        case GROUP.HAND:
          deformHand(spec, restPos, live);
          break;
        default:
          deformUnknown(spec, restPos, live);
      }

      // 眨眼淡出：把 `drawables.opacities` 改写为"标定时的原生透明度 × 淡出系数"。
      // 每帧无条件重写（fade=1 时即恢复原生值），因此不依赖 wasm 是否在本帧重算过
      // opacities；同时置位 OpacityDidChange | VertexPositionsDidChange。
      let fade = -1;
      const isHidden = hiddenDrawables.size > 0 && hiddenDrawables.has(spec.item.id);
      if (isHidden) {
        // 统一全身模型：该部件被全尺寸分件网格取代，只关渲染，不动标定 / 枢轴 / 投影
        fade = 0;
      } else if (
        spec.group === GROUP.HAIRBACK &&
        spec.item.hasOobUv &&
        rest.byId &&
        rest.byId.HairBack_C &&
        !rest.byId.HairBack_C.hasOobUv
      ) {
        fade = 0;
      } else if (spec.group === GROUP.IRIS) {
        fade = smoothstep(TUNING.irisFadeLo, TUNING.irisFadeHi, eyeOpenOf(spec));
      } else if (spec.group === GROUP.EYE_WHITE) {
        fade = smoothstep(TUNING.eyeWhiteFadeLo, TUNING.eyeWhiteFadeHi, eyeOpenOf(spec));
      } else if (spec.group === GROUP.LASH_LOWER) {
        fade = smoothstep(TUNING.lowerLashFadeLo, TUNING.lowerLashFadeHi, eyeOpenOf(spec));
      }
      if (fade >= 0 && opacities && spec.index < opacities.length) {
        const value = spec.item.opacity * fade;
        opacities[spec.index] = Number.isFinite(value) ? clamp(value, 0, 1) : 0;
        if (dynamicFlags) {
          dynamicFlags[spec.index] |= DYNAMIC_FLAG.OPACITY_DID_CHANGE;
        }
      }

      // 解除隐藏：没有任何淡出分支接管时，必须把标定时的原生透明度写回去，
      // 否则上一帧留下的 opacity = 0 会永久留在 wasm 缓冲里。
      if (isHidden) {
        hiddenApplied.add(spec.index);
      } else if (hiddenApplied.has(spec.index)) {
        hiddenApplied.delete(spec.index);
        if (fade < 0 && opacities && spec.index < opacities.length) {
          opacities[spec.index] = clamp(spec.item.opacity, 0, 1);
          if (dynamicFlags) {
            dynamicFlags[spec.index] |= DYNAMIC_FLAG.OPACITY_DID_CHANGE;
          }
        }
      }

      // VertexPositionsDidChange（bit 32）：本帧顶点被本引擎改写，必须让
      // pixi-live2d-display 的 setupClippingContext() 重绘裁剪遮罩缓冲，
      // 否则 Iris -> EyeWhite 的原生遮罩会在眨眼 / 转头时停留在上一帧。
      if (dynamicFlags) {
        dynamicFlags[spec.index] |= DYNAMIC_FLAG.VERTEX_POSITIONS_DID_CHANGE;
      }
    }

    frameCount += 1;
    return true;
  }

  function getDebugStats() {
    const springSnapshot = (s) => ({
      name: s.name,
      omega: s.omega,
      zeta: s.zeta,
      x: s.x,
      v: s.v,
      target: s.target,
      external: s.external,
      wavePhase: s.wavePhase
    });
    const pivotSnapshot = pivots
      ? {
          waistPivot: { x: pivots.waist.x, y: pivots.waist.y },
          spineTopY: pivots.spineTopY,
          chestCenter: { x: pivots.chest.x, y: pivots.chest.y },
          shoulderPivotL: { x: pivots.shoulderL.x, y: pivots.shoulderL.y },
          shoulderPivotR: { x: pivots.shoulderR.x, y: pivots.shoulderR.y },
          bowKnot: { x: pivots.bowKnot.x, y: pivots.bowKnot.y },
          neckBase: { x: pivots.neckBase.x, y: pivots.neckBase.y },
          neckTop: { x: pivots.neckTop.x, y: pivots.neckTop.y },
          headPivot: { x: pivots.head.x, y: pivots.head.y },
          headCenter: {
            x: pivots.headCenter.x,
            y: pivots.headCenter.y,
            halfWidth: pivots.headCenter.halfWidth
          },
          eyeCenterL: pivots.eyeL ? { x: pivots.eyeL.cx, y: pivots.eyeL.cy } : null,
          eyeCenterR: pivots.eyeR ? { x: pivots.eyeR.cx, y: pivots.eyeR.cy } : null,
          eyeCloseL: pivots.eyeL ? pivots.eyeL.yClose : null,
          eyeCloseR: pivots.eyeR ? pivots.eyeR.yClose : null,
          browCenterL: pivots.browL ? { x: pivots.browL.x, y: pivots.browL.y } : null,
          browCenterR: pivots.browR ? { x: pivots.browR.x, y: pivots.browR.y } : null,
          mouthCenter: { x: pivots.mouth.x, y: pivots.mouth.y },
          hairRootY: pivots.hairRootY,
          crownY: pivots.crownY,
          hairBackPivot: { x: pivots.hairBackPivot.x, y: pivots.hairBackPivot.y },
          hairBackMinY: pivots.hairBackMinY,
          hairBackMaxY: pivots.hairBackMaxY,
          wHead: pivots.wHead
        }
      : null;

    return {
      calibrated,
      frameCount,
      timeSec,
      drawableCount: rest ? rest.count : 0,
      hiddenDrawables: Array.from(hiddenDrawables),
      unrecognized: specs
        ? specs.filter((s) => s.group === GROUP.UNKNOWN).map((s) => s.item.id)
        : [],
      pivots: pivotSnapshot,
      springs: {
        hairBackSpring: springSnapshot(springs.hairBackSpring),
        hairSideSpring: springSnapshot(springs.hairSideSpring),
        hairFrontSpring: springSnapshot(springs.hairFrontSpring),
        bowSpring: springSnapshot(springs.bowSpring),
        armSpringL: springSnapshot(springs.armSpringL),
        armSpringR: springSnapshot(springs.armSpringR),
        skirtSpring: springSnapshot(springs.skirtSpring),
        hipSpring: springSnapshot(springs.hipSpring),
        wristSpringL: springSnapshot(springs.wristSpringL),
        wristSpringR: springSnapshot(springs.wristSpringR)
      },
      params: Object.assign({}, params),
      frame: Object.assign({}, frame)
    };
  }

  return {
    // 生命周期
    calibrate,
    reset: resetSprings,
    // 物理与形变
    stepPhysics,
    applyToDrawables,
    // 口型宽窄（-1 收圆 U/O … 0 自然 A … +1 横展 I/E）；null 清除覆盖
    setMouthWidth(value) {
      mouthWidthOverride = Number.isFinite(value) ? clamp(value, -1, 1) : null;
    },
    get mouthWidthOverride() {
      return mouthWidthOverride;
    },
    // 统一全身模型：隐藏指定 .moc3 部件的渲染（opacity = 0），标定 / 枢轴 / project*Point 全部照常。
    // 传 true 使用 UNIFIED_FULLBODY_HIDE；传数组 / Set 指定；传 null / false / [] 全部恢复。
    setHiddenDrawables,
    get hiddenDrawables() {
      return hiddenDrawables;
    },
    get hiddenDrawableCount() {
      return hiddenDrawables.size;
    },
    // 把静止姿态下的模型坐标投影到当前帧的头部变换（与 FaceBase / 眉 / 眼
    // 走完全相同的位移场）。stage.js 用它让腮红叠加层精确跟随头部。
    // depth 为面部平面视差深度（1 = 脸部本体，>1 = 眼 / 眉 / 嘴所在的前景平面）
    projectHeadPoint(x0, y0, depth, out) {
      const o = out || { x: 0, y: 0 };
      if (!calibrated || !pivots) {
        o.x = x0;
        o.y = y0;
        return o;
      }
      const d = Number.isFinite(depth) ? depth : 1;
      o.x = x0 + frame.hx * TUNING.faceShiftX * d;
      o.y = y0 + frame.hy * TUNING.faceShiftY * d;
      headPoint(o.x, o.y, o);
      return o;
    },
    // 把静止姿态下的模型坐标投影到与 HairBack_C 完全一致的后发位移场。
    // stage.js 用它把全身下半段后发分件严丝合缝锁死在 HairBack_C 底缘，
    // 任何转头 / 晃动下都不会产生滞后或残留纹理。
    projectBackHairPoint(x0, y0, out) {
      const o = out || { x: 0, y: 0 };
      if (!calibrated || !pivots) {
        o.x = x0;
        o.y = y0;
        return o;
      }
      const root = pivots.hairBackPivot;
      const topY = pivots.hairBackMaxY;
      const span = pivots.hairBackMaxY - pivots.hairBackMinY;
      const inv = span > 1e-6 ? 1 / span : 0;
      const spring = springs.hairBackSpring;
      const hangBase = -(frame.headRoll + frame.bodyRoll) * TUNING.backHairHang;
      const sway = spring.x + frame.hairBack * TUNING.hairParamGain;
      const phase = spring.wavePhase;
      const amp =
        TUNING.backHairWaveAmp +
        (spring.x < 0 ? -spring.x : spring.x) * TUNING.backHairWaveSwayGain;

      let t = (topY - y0) * inv;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;

      const crownW = 1 - smoothstep(0, TUNING.backHairCrownEnd, t);
      const hangRaw = smoothstep(TUNING.backHairHangStart, 1, t);
      const hangW = hangRaw <= 0 ? 0 : Math.pow(hangRaw, TUNING.backHairHangExponent);

      const depth = TUNING.backHairDepth * (0.3 + 0.7 * crownW);
      let lx = x0 + frame.hx * TUNING.faceShiftX * depth;
      let ly = y0 + frame.hy * TUNING.faceShiftY * depth;

      if (hangW > 0) {
        rotateAbout(lx, ly, root.x, root.y, hangBase * hangW, _a);
        lx = _a.x + sway * hangW + Math.sin(phase + t * TUNING.backHairWaveK) * amp * hangW;
        ly = _a.y + frame.breath * TUNING.backHairBreath * hangW * Math.sin(t * Math.PI);
      }

      headPoint(lx, ly, o);
      return o;
    },
    // 把静止姿态下的模型坐标投影到与 Torso 完全一致的上身位移场。
    projectBodyPoint(x0, y0, out) {
      const o = out || { x: 0, y: 0 };
      if (!calibrated || !pivots) {
        o.x = x0;
        o.y = y0;
        return o;
      }
      return bodyPoint(x0, y0, -1, 1, o);
    },
    // 把静止姿态下的模型坐标投影到与 ShoulderArm_L/R 一致的手臂位移场（side >= 0 为左臂，否则右臂）。
    projectArmPoint(side, x0, y0, out) {
      const o = out || { x: 0, y: 0 };
      if (!calibrated || !pivots) {
        o.x = x0;
        o.y = y0;
        return o;
      }
      const s = side >= 0 ? 1 : -1;
      const shoulder = s >= 0 ? pivots.shoulderL : pivots.shoulderR;
      const armSpec = armSpecOf(s);
      const minY = armSpec ? armSpec.bounds.minY : pivots.waist.y;
      const span = shoulder.y - minY;
      const inv = span > 1e-6 ? 1 / span : 0;
      const bendBase = armBendBase(s);
      let t = (shoulder.y - y0) * inv;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const w = t <= 0 ? 0 : Math.pow(t, TUNING.armExponent);
      rotateAbout(x0, y0, shoulder.x, shoulder.y, bendBase * w, _a);
      const lx = _a.x + s * TUNING.armAbduct * frame.breath * t;
      return bodyPoint(lx, _a.y, -1, 1, o);
    },
    // 诊断
    getDebugStats,
    get rest() {
      return rest;
    },
    get pivots() {
      return pivots;
    },
    get calibrated() {
      return calibrated;
    },
    // 只读访问器：stage.js 用它们驱动全身分件精灵与腮红叠加层
    get springs() {
      return springs;
    },
    get params() {
      return params;
    },
    get frame() {
      return frame;
    }
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 网格内孔自动缝合（运行时对 .moc3 退化缺洞做无损拓扑补面，不改动源二进制）
// ─────────────────────────────────────────────────────────────────────────────

function triKey(a, b, c) {
  let x = a;
  let y = b;
  let z = c;
  if (x > y) [x, y] = [y, x];
  if (y > z) [y, z] = [z, y];
  if (x > y) [x, y] = [y, x];
  return x + ',' + y + ',' + z;
}

function polySignedAreaYup(poly, positions) {
  let area2 = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const ax = positions[a * 2];
    const ay = positions[a * 2 + 1];
    const bx = positions[b * 2];
    const by = positions[b * 2 + 1];
    area2 += ax * by - bx * ay;
  }
  return 0.5 * area2;
}

function pointInTri2D(px, py, ax, ay, bx, by, cx, cy) {
  const c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
}

function earClipCcw(vertIds, positions) {
  const poly = vertIds.slice();
  const tris = [];
  let guard = 0;
  while (poly.length > 3 && guard < 500) {
    guard += 1;
    let clipped = false;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[(i - 1 + n) % n];
      const b = poly[i];
      const c = poly[(i + 1) % n];
      const ax = positions[a * 2];
      const ay = positions[a * 2 + 1];
      const bx = positions[b * 2];
      const by = positions[b * 2 + 1];
      const cx = positions[c * 2];
      const cy = positions[c * 2 + 1];
      const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (cross <= 1e-8) continue;

      let inside = false;
      for (let j = 0; j < n; j++) {
        const v = poly[j];
        if (v === a || v === b || v === c) continue;
        if (pointInTri2D(positions[v * 2], positions[v * 2 + 1], ax, ay, bx, by, cx, cy)) {
          inside = true;
          break;
        }
      }
      if (!inside) {
        tris.push([a, b, c]);
        poly.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (poly.length === 3) {
    const [a, b, c] = poly;
    const cross =
      (positions[b * 2] - positions[a * 2]) * (positions[c * 2 + 1] - positions[a * 2 + 1]) -
      (positions[b * 2 + 1] - positions[a * 2 + 1]) * (positions[c * 2] - positions[a * 2]);
    if (cross > 1e-8) {
      tris.push([a, b, c]);
    }
  }
  return tris;
}

export function sealInteriorMeshHoles(positions, indices) {
  if (!positions || positions.length < 6 || !indices || indices.length < 9) return null;

  const STRIDE = 1048576;
  const edgeKey = (u, v) => u * STRIDE + v;
  const dirCount = new Map();
  const triSet = new Set();

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    dirCount.set(edgeKey(a, b), (dirCount.get(edgeKey(a, b)) || 0) + 1);
    dirCount.set(edgeKey(b, c), (dirCount.get(edgeKey(b, c)) || 0) + 1);
    dirCount.set(edgeKey(c, a), (dirCount.get(edgeKey(c, a)) || 0) + 1);
    triSet.add(triKey(a, b, c));
  }

  const nxt = new Map();
  const inCount = new Map();
  for (const [k, cnt] of dirCount.entries()) {
    if (cnt !== 1) continue;
    const u = Math.floor(k / STRIDE);
    const v = k - u * STRIDE;
    if (dirCount.has(edgeKey(v, u))) continue;
    if (!nxt.has(u)) nxt.set(u, []);
    nxt.get(u).push(v);
    inCount.set(v, (inCount.get(v) || 0) + 1);
  }

  const visited = new Set();
  const extraTris = [];

  const appendHoleTris = (poly) => {
    if (poly.length < 3) return;
    if (polySignedAreaYup(poly, positions) >= -1e-5) return;
    const ccw = poly.slice().reverse();
    const tris = earClipCcw(ccw, positions);
    for (let t = 0; t < tris.length; t++) {
      const [a, b, c] = tris[t];
      const tk = triKey(a, b, c);
      if (!triSet.has(tk)) {
        triSet.add(tk);
        extraTris.push(a, b, c);
      }
    }
  };

  // 1) 开放边界链（例如非流形内裂缺口：起点 inDeg === 0）
  for (const [u, vs] of nxt.entries()) {
    if ((inCount.get(u) || 0) !== 0) continue;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i];
      if (visited.has(edgeKey(u, v))) continue;
      visited.add(edgeKey(u, v));
      const chain = [u, v];
      let cur = v;
      while (nxt.has(cur) && (inCount.get(cur) || 0) <= 1) {
        const cand = nxt.get(cur);
        const w = cand.find((node) => !visited.has(edgeKey(cur, node)));
        if (w === undefined) break;
        visited.add(edgeKey(cur, w));
        chain.push(w);
        cur = w;
      }
      let poly = chain;
      if (chain.length >= 4) {
        const prev = chain[chain.length - 2];
        if (dirCount.has(edgeKey(prev, chain[0])) || dirCount.has(edgeKey(chain[0], prev))) {
          poly = chain.slice(0, -1);
        }
      }
      appendHoleTris(poly);
    }
  }

  // 2) 闭合内环（顺时针孔洞边界）
  for (const [u, vs] of nxt.entries()) {
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i];
      if (visited.has(edgeKey(u, v))) continue;
      visited.add(edgeKey(u, v));
      const chain = [u, v];
      let cur = v;
      let closed = false;
      while (nxt.has(cur)) {
        const cand = nxt.get(cur);
        const w = cand.find((node) => !visited.has(edgeKey(cur, node)));
        if (w === undefined) break;
        visited.add(edgeKey(cur, w));
        if (w === u) {
          closed = true;
          break;
        }
        chain.push(w);
        cur = w;
      }
      if (closed) {
        appendHoleTris(chain);
      }
    }
  }

  if (extraTris.length === 0) return null;
  const out = new Uint16Array(indices.length + extraTris.length);
  out.set(indices);
  out.set(extraTris, indices.length);
  return out;
}

export function installMeshHolePatch(coreModel) {
  if (!coreModel || coreModel.__coolHomuraMeshPatch) return [];
  const drawables = coreModel._model && coreModel._model.drawables;
  if (
    !drawables ||
    !drawables.indices ||
    !drawables.vertexPositions ||
    typeof coreModel.getDrawableVertexIndices !== 'function' ||
    typeof coreModel.getDrawableVertexIndexCount !== 'function'
  ) {
    return [];
  }

  const count = Number.isFinite(drawables.count) ? drawables.count : drawables.indices.length;
  const patchedIndices = new Map();
  const sealedIds = [];
  for (let i = 0; i < count; i++) {
    const sealed = sealInteriorMeshHoles(drawables.vertexPositions[i], drawables.indices[i]);
    if (sealed) {
      patchedIndices.set(i, sealed);
      sealedIds.push(drawables.ids ? String(drawables.ids[i]) : String(i));
    }
  }

  if (patchedIndices.size > 0) {
    const baseGetCount = coreModel.getDrawableVertexIndexCount.bind(coreModel);
    const baseGetIndices = coreModel.getDrawableVertexIndices.bind(coreModel);
    coreModel.getDrawableVertexIndexCount = function (drawableIndex) {
      const patched = patchedIndices.get(drawableIndex);
      return patched ? patched.length : baseGetCount(drawableIndex);
    };
    coreModel.getDrawableVertexIndices = function (drawableIndex) {
      const patched = patchedIndices.get(drawableIndex);
      return patched || baseGetIndices(drawableIndex);
    };
  }
  coreModel.__coolHomuraMeshPatch = true;
  return sealedIds;
}

// ─────────────────────────────────────────────────────────────────────────────
// 接入辅助（无 DOM / PIXI 依赖）
// ─────────────────────────────────────────────────────────────────────────────

// pixi-live2d-display@0.4.0 的更新顺序是 emit('beforeModelUpdate') → model.update()
// → loadParameters()，随后 draw() 直接读取 vertexPositions。因此形变必须发生在
// model.update() 之后；这里包装 coreModel.update 并在其后调用 applyToDrawables。
export function installRigHook(internalModel, engine, onAfterApply) {
  if (!internalModel || !engine || typeof engine.applyToDrawables !== 'function') return false;
  if (internalModel.__coolHomuraRigHook) return false;
  const coreModel = internalModel.coreModel;
  if (!coreModel || typeof coreModel.update !== 'function') return false;
  if (typeof internalModel.update !== 'function') return false;

  installMeshHolePatch(coreModel);

  let dtSec = 1 / 60;
  const baseInternalUpdate = internalModel.update.bind(internalModel);
  internalModel.update = function (dt, now) {
    if (Number.isFinite(dt)) dtSec = dt / 1000;
    return baseInternalUpdate(dt, now);
  };

  const baseCoreUpdate = coreModel.update.bind(coreModel);
  coreModel.update = function () {
    const result = baseCoreUpdate();
    engine.applyToDrawables(coreModel, dtSec);
    if (typeof onAfterApply === 'function') {
      try {
        onAfterApply();
      } catch (err) {
        /* 回调异常不影响核心渲染 */
      }
    }
    return result;
  };

  internalModel.__coolHomuraRigHook = true;
  return true;
}
