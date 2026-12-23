// controller.js — 独立可测的纯逻辑（不依赖 PIXI / DOM / Live2D）
// 负责：表情目标值、头部/上身/眼球平滑、idle 呼吸与微动、自主眨眼、指针视线跟随、
//       思考 / 说话编排、手势脉冲、嘴部打字近似、表情回 neutral 计时。
// 参数所有权约定：
//   - exp3 只写 ParamBrowLY / ParamBrowRY / ParamBrowLAngle / ParamBrowRAngle
//   - 头 / 上身 / 眼球 / 眼睑 / 嘴 由本 controller 独占（stage.js 只负责把结果写进 coreModel）

// 7 种表情（与 contracts/protocol.json 的 expressions 完全一致，顺序即 UI 按钮顺序）
export const EXPRESSION_NAMES = [
  'neutral',
  'silent',
  'look_away',
  'serious',
  'soft',
  'uneasy',
  'resolve'
];

// 控制器目标：angle 为头部角度（度），body 为上身角度（度），eye 为眼球（-1..1），
// eyeOpen 为眼睑系数（0..1），mouthForm 为嘴型（-1..1）
export const EXPRESSION_TARGETS = Object.freeze({
  neutral: Object.freeze({
    angleX: 0, angleY: 0, angleZ: 0,
    bodyX: 0, bodyY: 0, bodyZ: 0,
    eyeX: 0, eyeY: 0, eyeOpen: 1, mouthForm: 0
  }),
  silent: Object.freeze({
    angleX: 0, angleY: -5.5, angleZ: 0,
    bodyX: 0, bodyY: -2.4, bodyZ: -0.9,
    eyeX: 0, eyeY: -0.2, eyeOpen: 0.45, mouthForm: -0.15
  }),
  look_away: Object.freeze({
    angleX: -8.5, angleY: 0, angleZ: -2.4,
    bodyX: -4.5, bodyY: 0, bodyZ: -1.9,
    eyeX: -0.75, eyeY: 0.06, eyeOpen: 0.82, mouthForm: -0.1
  }),
  serious: Object.freeze({
    angleX: 0, angleY: -2, angleZ: 1,
    bodyX: 1.2, bodyY: 1.8, bodyZ: 0.6,
    eyeX: 0, eyeY: 0, eyeOpen: 0.86, mouthForm: -0.25
  }),
  // 轻柔：微抬温和视线、略柔眼睑、轻微笑嘴形、微侧头
  soft: Object.freeze({
    angleX: 0.8, angleY: 0.6, angleZ: -1.6,
    bodyX: 0.4, bodyY: 0.2, bodyZ: -0.6,
    eyeX: 0.06, eyeY: 0.05, eyeOpen: 0.94, mouthForm: 0.26
  }),
  // 忧虑：微微低头略偏、微垂眼睑、略抿嘴
  uneasy: Object.freeze({
    angleX: 0, angleY: -3.2, angleZ: -1.6,
    bodyX: -0.4, bodyY: -0.9, bodyZ: -0.7,
    eyeX: -0.08, eyeY: -0.16, eyeOpen: 0.78, mouthForm: -0.22
  }),
  // 凛然：正视略前倾、眼神锐利凝聚、嘴角收紧
  resolve: Object.freeze({
    angleX: 0, angleY: -1.5, angleZ: 0.4,
    bodyX: 0.6, bodyY: 1.4, bodyZ: 0.3,
    eyeX: 0, eyeY: 0.02, eyeOpen: 0.92, mouthForm: -0.18
  })
});

// 口型预设（TTS-Ready）：open = 张合度 0..1，form = 嘴角弧度 -1..1，
// width = 口型宽窄 -1..1（负值收圆做 U / O，正值横展做 I / E，0 为自然 A / neutral）。
export const VISEME_NAMES = ['sil', 'A', 'I', 'U', 'E', 'O'];

export const VISEME_PRESETS = Object.freeze({
  sil: Object.freeze({ open: 0, form: 0, width: 0 }),
  A: Object.freeze({ open: 0.82, form: 0.06, width: 0 }),
  I: Object.freeze({ open: 0.24, form: 0.34, width: 0.85 }),
  U: Object.freeze({ open: 0.2, form: -0.12, width: -0.85 }),
  E: Object.freeze({ open: 0.5, form: 0.3, width: 0.5 }),
  O: Object.freeze({ open: 0.68, form: -0.06, width: -0.6 })
});

export const GESTURE_NAMES = [
  'nod',
  'shake',
  'glance',
  'scan',
  'tilt',
  'lean_in',
  'sigh',
  'sway',
  'blink_slow',
  'hair_toss'
];

// 手势中文标签（联动轨迹条与本地回退编排共用）
export const GESTURE_LABELS = Object.freeze({
  nod: '点头',
  shake: '摇头',
  glance: '侧目',
  scan: '警觉环顾',
  tilt: '微偏头',
  lean_in: '凝神前倾',
  sigh: '轻叹',
  sway: '轻晃',
  blink_slow: '垂眸',
  hair_toss: '甩发'
});

export const MOOD_NAMES = [
  'calm',
  'alert',
  'guarded',
  'pensive',
  'soft',
  'distant',
  'resolute'
];

export const USER_REACTION_NAMES = ['attentive', 'alert_glance', 'soft_listen', 'wary'];

export const SPEECH_CADENCES = ['measured', 'slow', 'crisp', 'hesitant'];

export const END_POSE_NAMES = ['neutral', 'lingering_gaze', 'settle_sigh', 'alert_hold'];

// 说话节奏：interval 缩放打字基准间隔，pause 缩放标点停顿
export const CADENCE_SCALE = Object.freeze({
  measured: Object.freeze({ interval: 1, pause: 1 }),
  slow: Object.freeze({ interval: 1.25, pause: 1.25 }),
  crisp: Object.freeze({ interval: 0.85, pause: 0.8 }),
  hesitant: Object.freeze({ interval: 1.3, pause: 1.35 })
});

// 收尾姿态 → 收尾手势（台词打完后的落定动作）
export const END_POSE_GESTURES = Object.freeze({
  neutral: null,
  lingering_gaze: 'glance',
  settle_sigh: 'blink_slow',
  alert_hold: 'lean_in'
});

export const END_POSE_LABELS = Object.freeze({
  neutral: '',
  lingering_gaze: '余光停留',
  settle_sigh: '轻叹落定',
  alert_hold: '凝神戒备'
});

export const LIMITS = Object.freeze({
  headMax: 12, // 头部角度总范围 ±12
  eyeMax: 1, // 眼球 ±1
  eyeOpenMin: 0,
  eyeOpenMax: 1,
  mouthMax: 0.45, // 打字时嘴部上限（保持原有温柔上限）
  mouthMaxExternal: 1, // 外部 TTS / 手动口型控制允许的最大张合度
  mouthWidthMax: 1, // 口型宽窄 ±1
  // LipSync 一阶指数平滑时间常数（防高频抖动；外部逐帧注入时约 45ms 收敛）
  lipSyncTauMs: 45,
  lipSyncReleaseTauMs: 110, // 释放后平滑归回打字机 / idle
  // 打字机元音近似的嘴型幅度（远小于外部 TTS，避免抢戏）
  typingVisemeForm: 0.12,
  typingVisemeWidth: 0.3,
  breathPeriodSec: 4.8,
  smoothMs: 200, // 表情过渡约 200ms
  // idle 头动幅度（不改变冷脸）
  idleAmpX: 1.2,
  idleAmpY: 0.6,
  idleAmpZ: 0.5,
  idlePeriodX: 7.3,
  idlePeriodY: 5.9,
  idlePeriodZ: 9.1,
  // 打字嘴部振荡周期（秒）
  mouthPeriodSec: 0.32,

  // ── 上身 ──
  bodyMax: 10, // ParamBodyAngleX/Y/Z ±10
  mouthFormMax: 1, // ParamMouthForm ±1
  // 上身 idle：多频有机摆动（可见且优雅）
  bodyIdleAmpX: 1.3,
  bodyIdleAmpY: 0.65,
  bodyIdleAmpZ: 1.0,
  bodyIdlePeriodX: 9.7,
  bodyIdlePeriodX2: 3.9,
  bodyIdlePeriodY: 6.3,
  bodyIdlePeriodY2: 2.9,
  bodyIdlePeriodZ: 11.3,
  bodyIdlePeriodZ2: 4.7,

  // ── 自主眼球微扫视 ──
  saccadePeriodSec: 2.6,
  saccadeAmpX: 0.2,
  saccadeAmpY: 0.1,
  saccadeActiveChance: 0.7,

  // ── 自主眨眼 ──
  blinkFirstSec: 2.4,
  blinkIntervalMinSec: 3.0,
  blinkIntervalMaxSec: 5.8,
  blinkCloseSec: 0.09,
  blinkOpenSec: 0.14,
  blinkDoubleGapSec: 0.16,
  blinkDoubleChance: 0.24,

  // ── 指针视线跟随 ──
  pointerFadeSec: 3.5, // 无移动后多久淡回自主 idle
  pointerEyeTauMs: 55, // 眼球：最快
  pointerHeadTauMs: 170, // 头：中等
  pointerFollowTauMs: 185, // 上身输入的滞后级
  pointerBodyTauMs: 310, // 上身：最柔和
  pointerEyeGainX: 0.85,
  pointerEyeGainY: 0.6,
  pointerHeadGainX: 7.5,
  pointerHeadGainY: 5,
  pointerHeadGainZ: 1.9,
  pointerBodyGainX: 5.2,
  pointerBodyGainY: 2.8,
  pointerBodyGainZ: 2.5,

  // ── 思考 / 说话 / 手势 ──
  thinkTauMs: 240,
  talkTauMs: 160,
  talkNodPeriodSec: 0.62,
  talkNodPeriod2Sec: 0.37,
  talkSwayPeriodSec: 2.1,
  talkTiltPeriodSec: 1.3,
  gestureDurations: Object.freeze({
    nod: 1.05,
    shake: 1.5,
    glance: 1.35,
    scan: 2.3,
    tilt: 1.6,
    lean_in: 1.7,
    sigh: 2.4,
    sway: 2.6,
    blink_slow: 1.9,
    hair_toss: 1.25
  }),

  // ── 手势强度 / 注视覆盖 ──
  gestureIntensityMin: 0.2,
  gestureIntensityMax: 1,

  // ── 用户打字倾听态 ──
  listenTauMs: 260, // 进入/淡回倾听姿态的平滑时间常数
  listenIdleSec: 1.8, // 停止输入多久后自动淡回
  listenGain: 1, // 倾听姿态整体强度

  // ── 情绪基调 / 呼吸节奏 ──
  moodTauMs: 620, // 情绪基线平滑时间常数（柔和不突兀）
  breathRateMin: 0.75,
  breathRateMax: 1.35,
  breathRateTauMs: 900 // 呼吸倍速平滑时间常数
});

// 思考姿态：轻微歪头 + 向上/侧方一瞥
const THINK = Object.freeze({
  angleX: -1.8,
  angleY: 1.6,
  angleZ: 2.6,
  eyeX: 0.3,
  eyeY: 0.22,
  eyeOpen: 0.1,
  bodyX: -0.5,
  bodyY: 0.3,
  bodyZ: 0.8
});

// 用户打字时的"倾听"微姿态：轻微注视对话框一侧（+X 为画面右侧）并略微前倾。
// 按句意提示（hint）给出细微差别；全部为加性偏移，blend=0 时严格为 0。
const LISTEN_POSES = Object.freeze({
  neutral: Object.freeze({
    angleX: 1.6, angleY: -0.5, angleZ: 1.1,
    bodyX: 0.9, bodyY: -0.4, bodyZ: 0.5,
    eyeX: 0.26, eyeY: -0.05, eyeOpen: -0.03, mouthForm: 0
  }),
  question: Object.freeze({
    angleX: 1.4, angleY: 0.3, angleZ: 2.6,
    bodyX: 0.7, bodyY: -0.2, bodyZ: 0.7,
    eyeX: 0.28, eyeY: 0.06, eyeOpen: -0.02, mouthForm: 0.03
  }),
  alert: Object.freeze({
    angleX: 2.1, angleY: -0.9, angleZ: 0.6,
    bodyX: 1.2, bodyY: -0.7, bodyZ: 0.4,
    eyeX: 0.32, eyeY: -0.03, eyeOpen: 0, mouthForm: -0.08
  }),
  warm: Object.freeze({
    angleX: 1.2, angleY: -0.7, angleZ: -1.7,
    bodyX: 0.6, bodyY: -0.3, bodyZ: -0.4,
    eyeX: 0.22, eyeY: -0.08, eyeOpen: -0.08, mouthForm: 0.1
  })
});

const LISTEN_HINTS = Object.freeze(['neutral', 'question', 'alert', 'warm']);

// 情绪基调：在回复期间柔和改变姿态基线 / 凝视微偏移 / 嘴型微差（全部为加性偏移）。
// 强度 intensity（0..1）线性缩放；calm 为零基线。
const MOOD_BASELINES = Object.freeze({
  calm: Object.freeze({
    angleX: 0, angleY: 0, angleZ: 0,
    bodyX: 0, bodyY: 0, bodyZ: 0,
    eyeX: 0, eyeY: 0, eyeOpen: 0, mouthForm: 0
  }),
  alert: Object.freeze({
    angleX: 0.9, angleY: 0.7, angleZ: 0.5,
    bodyX: 0.7, bodyY: 0.5, bodyZ: 0.3,
    eyeX: 0.08, eyeY: 0.04, eyeOpen: 0, mouthForm: -0.1
  }),
  guarded: Object.freeze({
    angleX: -1.3, angleY: -1.1, angleZ: -1.0,
    bodyX: -0.9, bodyY: -0.6, bodyZ: -0.5,
    eyeX: -0.13, eyeY: -0.05, eyeOpen: -0.07, mouthForm: -0.18
  }),
  pensive: Object.freeze({
    angleX: -1.0, angleY: -1.8, angleZ: 1.7,
    bodyX: -0.5, bodyY: -0.5, bodyZ: 0.5,
    eyeX: 0.1, eyeY: -0.12, eyeOpen: -0.12, mouthForm: -0.08
  }),
  soft: Object.freeze({
    angleX: 0.7, angleY: -0.8, angleZ: -1.4,
    bodyX: 0.4, bodyY: -0.3, bodyZ: -0.4,
    eyeX: 0.05, eyeY: -0.07, eyeOpen: -0.09, mouthForm: 0.14
  }),
  distant: Object.freeze({
    angleX: -2.7, angleY: 0.9, angleZ: -1.2,
    bodyX: -1.4, bodyY: 0.2, bodyZ: -0.8,
    eyeX: -0.36, eyeY: 0.09, eyeOpen: -0.05, mouthForm: -0.05
  }),
  resolute: Object.freeze({
    angleX: 0.5, angleY: 1.2, angleZ: 0.3,
    bodyX: 0.3, bodyY: 1.0, bodyZ: 0.25,
    eyeX: 0, eyeY: 0.05, eyeOpen: 0, mouthForm: -0.16
  })
});

const MOOD_KEYS = Object.freeze([
  'angleX', 'angleY', 'angleZ',
  'bodyX', 'bodyY', 'bodyZ',
  'eyeX', 'eyeY', 'eyeOpen', 'mouthForm'
]);

const PUNCTUATION_RE = /[\s,.;:!?、。，．；：！？…—－~～「」『』（）()\[\]【】"'“”‘’]/;

const NO_POINTER = Object.freeze({
  tracking: true,
  active: false,
  nx: 0,
  ny: 0,
  lastMoveSec: 0,
  eyeX: 0,
  eyeY: 0,
  headX: 0,
  headY: 0,
  headZ: 0,
  followX: 0,
  followY: 0,
  bodyX: 0,
  bodyY: 0,
  bodyZ: 0
});

// 缺失 listen / mood 时的零基线（纯函数 computeParams 的安全兜底）
const NO_LISTEN = Object.freeze({
  active: false,
  hint: 'neutral',
  blend: 0,
  angleX: 0,
  angleY: 0,
  angleZ: 0,
  bodyX: 0,
  bodyY: 0,
  bodyZ: 0,
  eyeX: 0,
  eyeY: 0,
  eyeOpen: 0,
  mouthForm: 0
});

const NO_MOOD = Object.freeze({ breathPhase: NaN });

export function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function isValidExpression(name) {
  return EXPRESSION_NAMES.indexOf(name) !== -1;
}

export function isPunctuation(char) {
  if (typeof char !== 'string' || char.length === 0) return true;
  return PUNCTUATION_RE.test(char);
}

const SENTENCE_PAUSE_RE = /[。！？…!?.]/;
const CLAUSE_PAUSE_RE = /[，、；：,:;]/;
const STAGE_GLANCE_RE = /(?:环顾|扫视|窗外|移开|别开|别过|侧过头|偏过头|转过头|看向别处|望向远方|看向一旁)/;
const STAGE_NOD_RE = /(?:点头|颔首)/;
const STAGE_SWAY_RE = /(?:叹气|轻叹|摇头|转身|沉默|停顿|垂眸|垂下眼|闭上眼|闭目)/;
const AFFIRM_SPEECH_RE = /(?:^|[\s，。…])(?:嗯|明白(?:了)?|知道了|好的|确实|没错|可以)(?:$|[\s，。…！!])/;

// 文本分时轴：括号内舞台提示闭嘴快读（spoken: false），正文标点按语义停顿，驱动口型与点头节奏
// pace（可选）= { interval, pause }：说话节奏倍率，缺省 1 / 1（保持原有单测的 95 / 180ms 停顿）
export function buildSpeechTimeline(text, baseIntervalMs = 45, pace) {
  const chars = Array.from(typeof text === 'string' ? text : '');
  const baseMs = Number.isFinite(baseIntervalMs) && baseIntervalMs > 0 ? baseIntervalMs : 45;
  const intervalScale =
    pace && Number.isFinite(pace.interval) && pace.interval > 0 ? pace.interval : 1;
  const pauseScale = pace && Number.isFinite(pace.pause) && pace.pause > 0 ? pace.pause : 1;
  const stepMs = baseMs * intervalScale;
  const stageDelayMs = Math.max(12, Math.round(stepMs * 0.65));
  const sentencePauseMs = Math.round(180 * pauseScale);
  const clausePauseMs = Math.round(95 * pauseScale);
  const timeline = [];
  let bracketDepth = 0;

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === '（' || ch === '(') {
      bracketDepth += 1;
      timeline.push({ char: ch, spoken: false, delayMs: stageDelayMs });
      continue;
    }
    if (ch === '）' || ch === ')') {
      timeline.push({ char: ch, spoken: false, delayMs: stageDelayMs });
      if (bracketDepth > 0) bracketDepth -= 1;
      continue;
    }
    if (bracketDepth > 0) {
      timeline.push({ char: ch, spoken: false, delayMs: stageDelayMs });
      continue;
    }

    const spoken = !isPunctuation(ch);
    let delayMs = stepMs;
    if (SENTENCE_PAUSE_RE.test(ch)) {
      delayMs = sentencePauseMs;
    } else if (CLAUSE_PAUSE_RE.test(ch)) {
      delayMs = clausePauseMs;
    }
    timeline.push({ char: ch, spoken, delayMs });
  }
  return timeline;
}

// at_ratio（0..1）→ timeline 字符索引：0 映射首字，1 映射末字
function ratioToIndex(ratio, length) {
  if (!(length > 0)) return 0;
  const r = clamp(Number.isFinite(ratio) ? ratio : 0, 0, 1);
  return clamp(Math.round(r * (length - 1)), 0, length - 1);
}

function normalizeBeat(raw, index, timelineLength) {
  if (!raw || typeof raw !== 'object') return null;
  const gesture = GESTURE_NAMES.indexOf(raw.gesture) !== -1 ? raw.gesture : null;
  const expression =
    typeof raw.expression === 'string' && isValidExpression(raw.expression) ? raw.expression : null;
  let gazeX = null;
  let gazeY = null;
  const gaze = raw.gaze;
  if (gaze && typeof gaze === 'object') {
    if (Number.isFinite(gaze.x)) gazeX = clamp(gaze.x, -1, 1);
    if (Number.isFinite(gaze.y)) gazeY = clamp(gaze.y, -1, 1);
  }
  const intensity = clamp(
    Number.isFinite(raw.intensity) ? raw.intensity : 0.7,
    LIMITS.gestureIntensityMin,
    LIMITS.gestureIntensityMax
  );
  const ratio = clamp(Number.isFinite(raw.at_ratio) ? raw.at_ratio : 0, 0, 1);
  const rawLabel = typeof raw.label === 'string' ? raw.label.trim() : '';
  const label = rawLabel || (gesture ? GESTURE_LABELS[gesture] : '') || '停顿';
  if (!gesture && !expression && gazeX === null && gazeY === null) return null;
  return {
    order: index,
    atRatio: ratio,
    atIndex: ratioToIndex(ratio, timelineLength),
    gesture,
    expression,
    gazeX,
    gazeY,
    intensity,
    label
  };
}

function sortBeats(beats) {
  return beats
    .slice()
    .sort((a, b) => (a.atIndex - b.atIndex) || (a.order - b.order))
    .map((beat, i) => Object.assign({}, beat, { order: i }));
}

// 本地多节拍回退：没有后端 performance 时，从舞台提示 / 表情 / 台词推导 2~4 个节拍
function deriveLocalBeats(options) {
  const { text, cuePool, expression, spokenText, primary, primaryLabel, timelineLength } = options;
  const beats = [];
  const push = (ratio, gesture, label, intensity, extra) => {
    const beat = normalizeBeat(
      Object.assign(
        { at_ratio: ratio, gesture, label, intensity },
        extra || {}
      ),
      beats.length,
      timelineLength
    );
    if (beat) beats.push(beat);
  };

  if (primary) push(0.02, primary, primaryLabel, 0.75);

  const danger = /(?:危险|异常|小心|魔女|警惕|波动|埋伏|敌人|结界)/.test(text + ' ' + cuePool);
  const warm = /(?:累|安静|陪|谢谢|晚安|安心|休息|别怕)/.test(text + ' ' + cuePool);
  const asking = text.includes('？') || text.includes('?');
  const sighish = /(?:唉|叹|……|…|无奈|抱歉)/.test(text + ' ' + cuePool);
  const long = Array.from(spokenText).length >= 18;

  if (danger) push(0.34, 'scan', '警觉环顾', 0.85);
  if (asking) push(0.52, 'tilt', '微偏头', 0.6);
  if (warm) push(0.68, 'blink_slow', '垂眸', 0.6);
  if (sighish) push(0.84, 'sigh', '轻叹', 0.7);
  if (beats.length < 2 && long) push(0.5, 'sway', '轻晃', 0.65);
  if (beats.length === 0) push(0.3, expression === 'serious' ? 'lean_in' : 'nod', expression === 'serious' ? '凝神前倾' : '点头', 0.6);

  return sortBeats(beats);
}

// 对话→Live2D 表演编排：根据清洗文本、表情、舞台动作与口语内容推导表情停留时长与同步微动作。
// 传入后端 performance 时，精确消费其 mood / intensity / breath_rate / speech_cadence /
// end_pose 与每个 beat 的 at_ratio；未传入时保留丰富的本地多节拍回退推导。
export function planDialoguePerformance(options) {
  const opts = options || {};
  const text = typeof opts.text === 'string' ? opts.text : '';
  const rawExpr = typeof opts.expression === 'string' ? opts.expression : 'neutral';
  const expression = isValidExpression(rawExpr) ? rawExpr : 'neutral';
  const actions = Array.isArray(opts.actions)
    ? opts.actions.filter((item) => typeof item === 'string')
    : [];
  const baseIntervalMs =
    Number.isFinite(opts.baseIntervalMs) && opts.baseIntervalMs > 0 ? opts.baseIntervalMs : 45;

  // ── 后端 performance（可选）──
  const perf = opts.performance && typeof opts.performance === 'object' ? opts.performance : null;
  const cadence =
    perf && SPEECH_CADENCES.indexOf(perf.speech_cadence) !== -1 ? perf.speech_cadence : 'measured';
  const pace = CADENCE_SCALE[cadence] || CADENCE_SCALE.measured;

  const timeline = buildSpeechTimeline(text, baseIntervalMs, pace);
  let totalTypingMs = 0;
  let spokenText = '';
  for (let i = 0; i < timeline.length; i++) {
    totalTypingMs += timeline[i].delayMs;
    if (timeline[i].spoken) spokenText += timeline[i].char;
  }

  const baseDuration = Number(opts.durationMs);
  const holdDurationMs =
    expression === 'neutral'
      ? 0
      : Math.max(Number.isFinite(baseDuration) && baseDuration > 0 ? baseDuration : 0, totalTypingMs + 1200);

  const stageMatches = [];
  const bracketRe = /(?:（([^（）()\r\n]{1,32})）|\(([^（）()\r\n]{1,32})\))/g;
  let m;
  while ((m = bracketRe.exec(text)) !== null) {
    stageMatches.push(m[1] || m[2] || '');
  }
  const cuePool = actions.concat(stageMatches).join(' ');

  let gesture = null;
  let gestureLabel = '';

  if (cuePool) {
    if (STAGE_GLANCE_RE.test(cuePool)) {
      gesture = 'glance';
      gestureLabel = '侧目';
    } else if (STAGE_NOD_RE.test(cuePool)) {
      gesture = 'nod';
      gestureLabel = '点头';
    } else if (STAGE_SWAY_RE.test(cuePool)) {
      gesture = 'sway';
      gestureLabel = '轻晃';
    }
  }

  if (!gesture && expression !== 'neutral') {
    if (expression === 'look_away') {
      gesture = 'glance';
      gestureLabel = '侧目';
    } else if (expression === 'silent') {
      gesture = 'sway';
      gestureLabel = '轻晃';
    } else if (expression === 'serious') {
      gesture = 'nod';
      gestureLabel = '凝神';
    }
  }

  if (!gesture && expression === 'neutral') {
    if (text.includes('？') || text.includes('?')) {
      gesture = 'glance';
      gestureLabel = '侧目';
    } else if (AFFIRM_SPEECH_RE.test(spokenText)) {
      gesture = 'nod';
      gestureLabel = '点头';
    } else if (Array.from(spokenText).length >= 18) {
      gesture = 'sway';
      gestureLabel = '轻晃';
    }
  }

  // ── 节拍 ──
  let beats = [];
  let mood = 'calm';
  let moodIntensity = 0;
  let breathRate = 1;
  let endPose = 'neutral';
  let userReaction = 'attentive';

  if (perf) {
    mood = MOOD_NAMES.indexOf(perf.mood) !== -1 ? perf.mood : 'calm';
    moodIntensity = clamp(Number.isFinite(perf.intensity) ? perf.intensity : 0.6, 0, 1);
    breathRate = clamp(
      Number.isFinite(perf.breath_rate) ? perf.breath_rate : 1,
      LIMITS.breathRateMin,
      LIMITS.breathRateMax
    );
    endPose = END_POSE_NAMES.indexOf(perf.end_pose) !== -1 ? perf.end_pose : 'neutral';
    userReaction =
      USER_REACTION_NAMES.indexOf(perf.user_reaction) !== -1 ? perf.user_reaction : 'attentive';
    const rawBeats = Array.isArray(perf.beats) ? perf.beats : [];
    for (let i = 0; i < rawBeats.length; i++) {
      const beat = normalizeBeat(rawBeats[i], i, timeline.length);
      if (beat) beats.push(beat);
    }
    beats = sortBeats(beats);
  }

  if (beats.length === 0) {
    beats = deriveLocalBeats({
      text,
      cuePool,
      expression,
      spokenText,
      primary: gesture,
      primaryLabel: gestureLabel,
      timelineLength: timeline.length
    });
  }

  const endGesture = END_POSE_GESTURES[endPose] || null;
  const endGestureLabel = END_POSE_LABELS[endPose] || '';

  return {
    expression,
    holdDurationMs,
    gesture,
    gestureLabel,
    timeline,
    totalTypingMs,
    // ── 新增：多节拍联动 ──
    beats,
    mood,
    moodIntensity,
    breathRate,
    cadence,
    endPose,
    endGesture,
    endGestureLabel,
    userReaction,
    fromBackend: Boolean(perf)
  };
}

// 确定性伪随机（0..1）：同一 n / salt 永远得到同一值，保证眨眼与扫视可复现。
export function hash01(n, salt) {
  const s = Math.sin(n * 12.9898 + salt * 78.233) * 43758.5453;
  const v = s - Math.floor(s);
  return Number.isFinite(v) ? v : 0;
}

// 0..1 的平滑阶跃（局部工具，避免与 smoothStep 的毫秒语义混淆）
function ramp(edge0, edge1, x) {
  const span = edge1 - edge0;
  if (span === 0) return x >= edge1 ? 1 : 0;
  let t = (x - edge0) / span;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return t * t * (3 - 2 * t);
}

function easeInOut(u) {
  const x = clamp(u, 0, 1);
  return x * x * (3 - 2 * x);
}

// 呼吸：ParamBreath = (1 + sin(t * 2π / 4.8)) / 2
export function computeBreath(tSec) {
  const t = Number.isFinite(tSec) ? tSec : 0;
  return (1 + Math.sin((t * Math.PI * 2) / LIMITS.breathPeriodSec)) / 2;
}

// idle 头动：三个不同周期的小幅正弦，幅度不超过 ±1.2 / ±0.6 / ±0.5
export function computeIdle(tSec) {
  const t = Number.isFinite(tSec) ? tSec : 0;
  return {
    x: LIMITS.idleAmpX * Math.sin((t * Math.PI * 2) / LIMITS.idlePeriodX),
    y: LIMITS.idleAmpY * Math.sin((t * Math.PI * 2) / LIMITS.idlePeriodY + 1.1),
    z: LIMITS.idleAmpZ * Math.sin((t * Math.PI * 2) / LIMITS.idlePeriodZ + 2.3)
  };
}

// 上身 idle：每个轴两条互质周期的正弦叠加（权重和为 1 → 幅度严格 ≤ ±2.0 / ±1.0 / ±1.6）
export function computeBodyIdle(tSec) {
  const t = Number.isFinite(tSec) ? tSec : 0;
  const TAU = Math.PI * 2;
  return {
    x:
      LIMITS.bodyIdleAmpX *
      (0.72 * Math.sin((t * TAU) / LIMITS.bodyIdlePeriodX) +
        0.28 * Math.sin((t * TAU) / LIMITS.bodyIdlePeriodX2 + 0.8)),
    y:
      LIMITS.bodyIdleAmpY *
      (0.7 * Math.sin((t * TAU) / LIMITS.bodyIdlePeriodY + 1.9) +
        0.3 * Math.sin((t * TAU) / LIMITS.bodyIdlePeriodY2 + 0.3)),
    z:
      LIMITS.bodyIdleAmpZ *
      (0.68 * Math.sin((t * TAU) / LIMITS.bodyIdlePeriodZ + 2.6) +
        0.32 * Math.sin((t * TAU) / LIMITS.bodyIdlePeriodZ2 + 1.4))
  };
}

// 自主眼球微扫视：每段（2.6s）挑一个柔和的落点，段首缓入、段尾自然回中。
function saccadeAt(n) {
  if (n < 0) return { x: 0, y: 0 };
  if (hash01(n, 1.7) >= LIMITS.saccadeActiveChance) return { x: 0, y: 0 };
  return {
    x: (hash01(n, 3.1) * 2 - 1) * LIMITS.saccadeAmpX,
    y: (hash01(n, 5.9) * 2 - 1) * LIMITS.saccadeAmpY
  };
}

export function computeEyeSaccade(tSec) {
  const t = Number.isFinite(tSec) ? tSec : 0;
  const seg = LIMITS.saccadePeriodSec;
  const n = Math.floor(t / seg);
  const u = t / seg - n;
  const cur = saccadeAt(n);
  // 段首 0..0.22 缓入，段尾 0.7..1 缓出回中 → 连续且"自然回正"
  const k = ramp(0, 0.22, u) * (1 - ramp(0.7, 1, u));
  return { x: cur.x * k, y: cur.y * k };
}

// 打字嘴部：0..0.45 的往复；标点或未打字时为 0。
// 音节幅度按字符确定性变化，再叠一条慢速起伏，让连续说话有轻重缓急。
function charSeed(char) {
  const s = String(char == null ? '' : char);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

export function computeMouth(typing, char, tSec) {
  if (!typing) return 0;
  if (isPunctuation(char)) return 0;
  const t = Number.isFinite(tSec) ? tSec : 0;
  const raw = Math.abs(Math.sin((t * Math.PI) / LIMITS.mouthPeriodSec));
  const seed = charSeed(char);
  const amp = 0.62 + 0.38 * seed;
  const slow = 0.85 + 0.15 * Math.sin(t * 2.3 + seed * 6.283185307179586);
  return clamp(raw * amp * slow * LIMITS.mouthMax, 0, LIMITS.mouthMax);
}

// ── 打字机元音近似 ──────────────────────────────────────────────────────────
// 轻量映射：英文字母直接取元音；中文字符按"韵母特征字表 + 确定性散列"归到
// A / I / U / E / O 五类，仅用于给打字机说话时的嘴角与宽窄加一点自然变化。
const LATIN_VOWEL_RE = /[aeiou]/i;
const CJK_VOWEL_HINTS = [
  { viseme: 'A', re: /[啊呀吧呐他她它大发家下话那拉马拿怕沙他娃哇牙咱查茶]|[aàáǎā]/ },
  { viseme: 'I', re: /[一以已意衣医依姨移遗宜仪艺亿忆益义议亦异翼]|[iìíǐī]/ },
  { viseme: 'U', re: /[乌屋五吾午舞物务雾误无吴吾]|[uùúǔū]/ },
  { viseme: 'E', re: /[诶欸额俄鹅恶饿哦也耶夜这得的了和合喝]|[eèéěē]/ },
  { viseme: 'O', re: /[哦噢喔我握卧沃多所国过火活说作做错落]|[oòóǒō]/ }
];

export function charToViseme(char) {
  const s = String(char == null ? '' : char);
  if (s.length === 0) return 'sil';
  const ch = s[0];
  if (isPunctuation(ch)) return 'sil';
  if (LATIN_VOWEL_RE.test(ch)) {
    const lower = ch.toLowerCase();
    if (lower === 'a') return 'A';
    if (lower === 'i') return 'I';
    if (lower === 'u') return 'U';
    if (lower === 'e') return 'E';
    return 'O';
  }
  for (let i = 0; i < CJK_VOWEL_HINTS.length; i++) {
    if (CJK_VOWEL_HINTS[i].re.test(ch)) return CJK_VOWEL_HINTS[i].viseme;
  }
  // 散列兜底：同一字符永远得到同一个元音（可复现，不闪烁）
  const seed = charSeed(ch);
  return VISEME_NAMES[1 + Math.floor(seed * 5) % 5];
}

// 打字机模式下的元音近似增量：{ form, width }（幅度远小于外部 TTS 预设）
export function computeTypingViseme(typing, char, tSec) {
  if (!typing || isPunctuation(char)) return { form: 0, width: 0 };
  const preset = VISEME_PRESETS[charToViseme(char)];
  if (!preset) return { form: 0, width: 0 };
  const t = Number.isFinite(tSec) ? tSec : 0;
  // 与张合同相位的轻微起伏，标点 / 停止打字时严格为 0
  const pulse = Math.abs(Math.sin((t * Math.PI) / LIMITS.mouthPeriodSec));
  return {
    form: preset.form * LIMITS.typingVisemeForm * pulse,
    width: preset.width * LIMITS.typingVisemeWidth * pulse
  };
}

// 眼睑：只对库 autoBlink 写出的值乘表情系数，避免 expression 被库 blink 覆盖
export function computeEyeOpen(rawValue, factor) {
  const raw = Number.isFinite(rawValue) ? rawValue : 1;
  const f = Number.isFinite(factor) ? factor : 1;
  return clamp(raw * f, LIMITS.eyeOpenMin, LIMITS.eyeOpenMax);
}

// 指数平滑：约 200ms 收敛（tau = smoothMs / 3）
export function smoothStep(current, target, dtMs) {
  const dt = clamp(dtMs, 0, 250);
  const tau = LIMITS.smoothMs / 3;
  const alpha = 1 - Math.exp(-dt / tau);
  const next = current + (target - current) * alpha;
  return next;
}

// 通用指数平滑（tau 可调，用于眼球 / 头 / 上身的不同响应速度）
export function expSmooth(current, target, dtMs, tauMs) {
  const dt = clamp(dtMs, 0, 250);
  const tau = Number.isFinite(tauMs) && tauMs > 0 ? tauMs : 1;
  const alpha = 1 - Math.exp(-dt / tau);
  const next = current + (target - current) * alpha;
  return Number.isFinite(next) ? next : Number.isFinite(target) ? target : current;
}

function createPointerState() {
  return {
    tracking: true, // setPointerTracking 默认开
    active: false,
    nx: 0,
    ny: 0,
    lastMoveSec: 0,
    // 平滑后的偏移
    eyeX: 0,
    eyeY: 0,
    headX: 0,
    headY: 0,
    headZ: 0,
    followX: 0,
    followY: 0,
    bodyX: 0,
    bodyY: 0,
    bodyZ: 0
  };
}

// 用户打字倾听态：active=false 时所有平滑量收敛到 0（严格不干扰既有 idle 边界）
function createListenState() {
  const s = {
    active: false,
    hint: 'neutral',
    lastInputSec: 0,
    blend: 0
  };
  for (let i = 0; i < MOOD_KEYS.length; i++) s[MOOD_KEYS[i]] = 0;
  return s;
}

// 情绪基调：name / intensity / breathRate 为目标，cur.* 为平滑后的当前基线
function createMoodState() {
  const s = {
    name: 'calm',
    intensity: 0,
    breathRate: 1,
    breathRateCur: 1,
    breathPhase: 0
  };
  for (let i = 0; i < MOOD_KEYS.length; i++) s['cur_' + MOOD_KEYS[i]] = 0;
  return s;
}

function createBlinkState() {
  return {
    open: 1,
    active: false,
    startSec: 0,
    nextSec: LIMITS.blinkFirstSec,
    count: 0,
    double: false,
    justDoubled: false
  };
}

// 口型控制优先级栈的"外部 / 手动"层：active 时覆盖打字机 / idle，释放后平滑归回。
function createLipSyncState() {
  return {
    active: false,
    viseme: null,
    // 目标值（外部逐帧注入或音素预设）
    target: { open: 0, form: 0, width: 0 },
    // 一阶指数平滑后的当前值
    cur: { open: 0, form: 0, width: 0 },
    // 优先级权重：1 = 完全由外部接管，0 = 完全回到打字机 / idle
    blend: 0
  };
}

function normalizeLipSyncSpec(raw) {
  const spec = raw && typeof raw === 'object' ? raw : {};
  const visemeName =
    typeof spec.viseme === 'string' && Object.prototype.hasOwnProperty.call(VISEME_PRESETS, spec.viseme)
      ? spec.viseme
      : null;
  const preset = visemeName ? VISEME_PRESETS[visemeName] : null;
  const pick = (key, lo, hi) => {
    if (Number.isFinite(spec[key])) return clamp(spec[key], lo, hi);
    if (preset) return clamp(preset[key], lo, hi);
    return 0;
  };
  return {
    viseme: visemeName,
    open: pick('open', 0, LIMITS.mouthMaxExternal),
    form: pick('form', -LIMITS.mouthFormMax, LIMITS.mouthFormMax),
    width: pick('width', -LIMITS.mouthWidthMax, LIMITS.mouthWidthMax)
  };
}

// 手动 / 外部 TTS 逐帧注入：{ open, form, width, viseme }（缺省字段回落到 viseme 预设或 0）
export function setControllerLipSync(state, raw) {
  if (!state.lipSync) state.lipSync = createLipSyncState();
  const ls = state.lipSync;
  if (raw === null || raw === undefined) {
    ls.active = false;
    ls.viseme = null;
    return state;
  }
  const spec = normalizeLipSyncSpec(raw);
  ls.active = true;
  ls.viseme = spec.viseme;
  ls.target.open = spec.open;
  ls.target.form = spec.form;
  ls.target.width = spec.width;
  return state;
}

// 一键切到某个音素（sil / A / I / U / E / O）；未知名称返回 false
export function setControllerViseme(state, name) {
  if (!Object.prototype.hasOwnProperty.call(VISEME_PRESETS, name)) return false;
  setControllerLipSync(state, { viseme: name });
  return true;
}

// 释放外部口型控制：平滑归回打字机 / idle（不产生跳变）
export function clearControllerLipSync(state) {
  if (!state.lipSync) state.lipSync = createLipSyncState();
  state.lipSync.active = false;
  state.lipSync.viseme = null;
  return state;
}

function stepLipSync(state, dtMs) {
  if (!state.lipSync) state.lipSync = createLipSyncState();
  const ls = state.lipSync;
  const tau = ls.active ? LIMITS.lipSyncTauMs : LIMITS.lipSyncReleaseTauMs;
  const targetOpen = ls.active ? ls.target.open : 0;
  const targetForm = ls.active ? ls.target.form : 0;
  const targetWidth = ls.active ? ls.target.width : 0;
  ls.cur.open = expSmooth(ls.cur.open, targetOpen, dtMs, tau);
  ls.cur.form = expSmooth(ls.cur.form, targetForm, dtMs, tau);
  ls.cur.width = expSmooth(ls.cur.width, targetWidth, dtMs, tau);
  ls.blend = expSmooth(ls.blend, ls.active ? 1 : 0, dtMs, tau);
  if (!ls.active && ls.blend < 1e-3) {
    // 完全释放：严格归零，避免任何残留抖动影响打字机上限
    ls.blend = 0;
    ls.cur.open = 0;
    ls.cur.form = 0;
    ls.cur.width = 0;
  }
}

export function createControllerState() {
  return {
    expression: 'neutral',
    // 当前平滑值
    angleX: 0,
    angleY: 0,
    angleZ: 0,
    bodyX: 0,
    bodyY: 0,
    bodyZ: 0,
    eyeX: 0,
    eyeY: 0,
    eyeOpen: 1,
    mouth: 0,
    mouthForm: 0,
    mouthWidth: 0,
    // 口型控制优先级栈（外部 / 手动层）
    lipSync: createLipSyncState(),
    // 打字状态
    typing: false,
    typingChar: '',
    // 编排混合量
    talkBlend: 0,
    thinking: false,
    thinkBlend: 0,
    // 指针 / 手势 / 眨眼
    pointer: createPointerState(),
    gesture: null,
    gestureCount: 0,
    blink: createBlinkState(),
    blinkOpen: 1,
    // 用户打字倾听态 / 情绪基调
    listen: createListenState(),
    mood: createMoodState(),
    // 计时
    elapsedSec: 0,
    lastStepMs: null
  };
}

export function resetControllerState(state) {
  const target = EXPRESSION_TARGETS.neutral;
  state.expression = 'neutral';
  state.angleX = target.angleX;
  state.angleY = target.angleY;
  state.angleZ = target.angleZ;
  state.bodyX = target.bodyX;
  state.bodyY = target.bodyY;
  state.bodyZ = target.bodyZ;
  state.eyeX = target.eyeX;
  state.eyeY = target.eyeY;
  state.eyeOpen = target.eyeOpen;
  state.mouth = 0;
  state.mouthForm = target.mouthForm;
  state.mouthWidth = 0;
  state.lipSync = createLipSyncState();
  state.typing = false;
  state.typingChar = '';
  state.talkBlend = 0;
  state.thinking = false;
  state.thinkBlend = 0;
  // 指针：回到"未激活"，但保留用户的开关设置
  const tracking = state.pointer ? state.pointer.tracking !== false : true;
  state.pointer = createPointerState();
  state.pointer.tracking = tracking;
  state.gesture = null;
  state.blink = createBlinkState();
  state.blinkOpen = 1;
  // 倾听态彻底清空（neutral 清场后不得残留任何注视偏移）
  state.listen = createListenState();
  // 情绪归位：calm / 呼吸倍速 1（相位保留，避免清场瞬间呼吸跳变）
  const prevPhase = state.mood && Number.isFinite(state.mood.breathPhase) ? state.mood.breathPhase : 0;
  state.mood = createMoodState();
  state.mood.breathPhase = prevPhase;
  state.lastStepMs = null;
  return state;
}

// 设定表情目标（立即生效的"目标"，实际数值在 update 中平滑逼近）
export function setControllerExpression(state, name) {
  if (!isValidExpression(name)) return false;
  if (name === 'neutral') {
    // neutral 直接清场，不残留任何状态
    resetControllerState(state);
    return true;
  }
  state.expression = name;
  return true;
}

export function setControllerTyping(state, typing, char) {
  state.typing = Boolean(typing);
  state.typingChar = typeof char === 'string' ? char : '';
  if (!state.typing) {
    state.typingChar = '';
    state.mouth = 0;
  }
  return state;
}

// 指针：nx / ny ∈ [-1, 1]（ny = -1 为画面上方）。active=false 表示离开画布。
export function setControllerPointer(state, nx, ny, active) {
  const p = state.pointer || (state.pointer = createPointerState());
  const on = active === undefined ? true : Boolean(active);
  if (!on) {
    p.active = false;
    return state;
  }
  p.nx = clamp(Number.isFinite(nx) ? nx : 0, -1, 1);
  p.ny = clamp(Number.isFinite(ny) ? ny : 0, -1, 1);
  p.active = true;
  p.lastMoveSec = Number.isFinite(state.elapsedSec) ? state.elapsedSec : 0;
  return state;
}

export function setControllerPointerTracking(state, enabled) {
  const p = state.pointer || (state.pointer = createPointerState());
  p.tracking = enabled === undefined ? true : Boolean(enabled);
  if (!p.tracking) p.active = false;
  return state;
}

export function setControllerThinking(state, thinking) {
  state.thinking = Boolean(thinking);
  return state;
}

// 手势：平滑阻尼钟形脉冲，叠加在自主 idle 之上。
// opts（可选）= { intensity: 0.2..1, gazeX: -1..1, gazeY: -1..1 }：
//   intensity 线性缩放整段包络幅度；gazeX / gazeY 在手势期间把视线柔和带向指定方向
//   （缺省时保持原有行为：单测不带 opts 的调用完全兼容）。
export function triggerControllerGesture(state, type, opts) {
  if (GESTURE_NAMES.indexOf(type) === -1) return false;
  const o = opts && typeof opts === 'object' ? opts : {};
  const intensity = clamp(
    Number.isFinite(o.intensity) ? o.intensity : 1,
    LIMITS.gestureIntensityMin,
    LIMITS.gestureIntensityMax
  );
  const gazeX = Number.isFinite(o.gazeX) ? clamp(o.gazeX, -1, 1) : null;
  const gazeY = Number.isFinite(o.gazeY) ? clamp(o.gazeY, -1, 1) : null;
  state.gestureCount = (Number.isFinite(state.gestureCount) ? state.gestureCount : 0) + 1;
  state.gesture = {
    type,
    startSec: Number.isFinite(state.elapsedSec) ? state.elapsedSec : 0,
    durationSec: LIMITS.gestureDurations[type],
    intensity,
    gazeX,
    gazeY,
    // 侧目方向：朝当前头部朝向的反方向看，避免与表情叠加后撞到同一侧
    sign: state.angleX <= 0 ? 1 : -1
  };
  return true;
}

// 用户打字倾听态：active=true 时平滑进入"轻微注视对话框侧 + 倾听微姿态"；
// 停止输入超过 listenIdleSec（1.8s）后自动淡回，也可显式传 active=false 立即淡回。
export function setControllerUserTyping(state, active, hint) {
  if (!state.listen) state.listen = createListenState();
  const l = state.listen;
  const on = Boolean(active);
  const nextHint = LISTEN_HINTS.indexOf(hint) !== -1 ? hint : l.hint;
  if (on) {
    l.hint = nextHint;
    l.lastInputSec = Number.isFinite(state.elapsedSec) ? state.elapsedSec : 0;
  }
  l.active = on;
  return state;
}

// 动态情绪基调：柔和改变姿态基线 / 凝视微偏移 / 嘴型微差，并按 breathRate 调整呼吸相位增量
export function setControllerMood(state, mood, intensity, breathRate) {
  if (!state.mood) state.mood = createMoodState();
  const m = state.mood;
  m.name = MOOD_NAMES.indexOf(mood) !== -1 ? mood : 'calm';
  m.intensity = clamp(Number.isFinite(intensity) ? intensity : 0.6, 0, 1);
  m.breathRate = clamp(
    Number.isFinite(breathRate) ? breathRate : 1,
    LIMITS.breathRateMin,
    LIMITS.breathRateMax
  );
  return state;
}

export function clearControllerMood(state) {
  if (!state.mood) state.mood = createMoodState();
  state.mood.name = 'calm';
  state.mood.intensity = 0;
  state.mood.breathRate = 1;
  return state;
}

function stepPointer(state, dtMs, tSec) {
  if (!state.pointer) state.pointer = createPointerState();
  const p = state.pointer;
  if (p.active && tSec - p.lastMoveSec > LIMITS.pointerFadeSec) {
    p.active = false;
  }
  const engaged = p.tracking && p.active;
  const tx = engaged ? p.nx : 0;
  const ty = engaged ? p.ny : 0;

  // 眼球：最快
  p.eyeX = expSmooth(p.eyeX, tx * LIMITS.pointerEyeGainX, dtMs, LIMITS.pointerEyeTauMs);
  p.eyeY = expSmooth(p.eyeY, -ty * LIMITS.pointerEyeGainY, dtMs, LIMITS.pointerEyeTauMs);
  // 头：中等
  p.headX = expSmooth(p.headX, tx * LIMITS.pointerHeadGainX, dtMs, LIMITS.pointerHeadTauMs);
  p.headY = expSmooth(p.headY, -ty * LIMITS.pointerHeadGainY, dtMs, LIMITS.pointerHeadTauMs);
  p.headZ = expSmooth(p.headZ, -tx * LIMITS.pointerHeadGainZ, dtMs, LIMITS.pointerHeadTauMs);
  // 上身：先经过一级滞后，再做最柔和的跟随 → 天然的"慢半拍"
  p.followX = expSmooth(p.followX, tx, dtMs, LIMITS.pointerFollowTauMs);
  p.followY = expSmooth(p.followY, ty, dtMs, LIMITS.pointerFollowTauMs);
  p.bodyX = expSmooth(p.bodyX, p.followX * LIMITS.pointerBodyGainX, dtMs, LIMITS.pointerBodyTauMs);
  p.bodyY = expSmooth(p.bodyY, -p.followY * LIMITS.pointerBodyGainY, dtMs, LIMITS.pointerBodyTauMs);
  p.bodyZ = expSmooth(p.bodyZ, -p.followX * LIMITS.pointerBodyGainZ, dtMs, LIMITS.pointerBodyTauMs);
}

// 自主眨眼：区间 3.0–5.8s 随机，偶尔快速连眨，90ms 闭 / 140ms 睁的缓动曲线。
export function stepBlink(blink, tSec) {
  const t = Number.isFinite(tSec) ? tSec : 0;
  if (!blink.active && t >= blink.nextSec) {
    blink.active = true;
    blink.startSec = blink.nextSec;
    blink.count += 1;
    // 连眨只允许"一次"，不允许连成三连眨
    blink.double = !blink.justDoubled && hash01(blink.count, 7.31) < LIMITS.blinkDoubleChance;
  }
  if (!blink.active) {
    blink.open = 1;
    return blink;
  }

  const dt = t - blink.startSec;
  const close = LIMITS.blinkCloseSec;
  const open = LIMITS.blinkOpenSec;
  if (dt < 0) {
    blink.open = 1;
    return blink;
  }
  if (dt < close) {
    blink.open = 1 - easeInOut(dt / close);
    return blink;
  }
  if (dt < close + open) {
    blink.open = easeInOut((dt - close) / open);
    return blink;
  }

  blink.open = 1;
  blink.active = false;
  // 以完成时刻为基准排下一次；用 max(..., t) 防止标签页切回后的"补眨风暴"
  const finish = Math.max(blink.startSec + close + open, t);
  if (blink.double) {
    blink.double = false;
    blink.justDoubled = true;
    blink.nextSec = finish + LIMITS.blinkDoubleGapSec;
  } else {
    blink.justDoubled = false;
    const span = LIMITS.blinkIntervalMaxSec - LIMITS.blinkIntervalMinSec;
    blink.nextSec = finish + LIMITS.blinkIntervalMinSec + span * hash01(blink.count, 3.77);
  }
  return blink;
}

// 以 c 为中心、半宽 w 的平滑驼峰：两端与峰顶导数均为 0（C1 连续）
function bump(u, c, w) {
  return ramp(c - w, c, u) * (1 - ramp(c, c + w, u));
}

// 两端导数为 0 的平滑窗口：a 处缓入、b 处缓出
function win(u, a, b) {
  return ramp(0, a, u) * (1 - ramp(b, 1, u));
}

function gestureOffsets(state, tSec, out) {
  out.angleX = 0;
  out.angleY = 0;
  out.angleZ = 0;
  out.bodyX = 0;
  out.bodyY = 0;
  out.bodyZ = 0;
  out.eyeX = 0;
  out.eyeY = 0;
  out.eyeOpen = 0;
  out.breath = 0;
  out.hairBack = 0;
  out.hairSide = 0;
  out.hairFront = 0;
  const g = state.gesture;
  if (!g) return out;
  const u = (tSec - g.startSec) / g.durationSec;
  if (!(u >= 0 && u <= 1)) return out;

  // 钟形包络：两端导数为 0，叠加在 idle 上不会产生速度尖峰
  const env = Math.sin(Math.PI * u);
  const bell = env * env;
  const s = g.sign >= 0 ? 1 : -1;
  const k = Number.isFinite(g.intensity) ? g.intensity : 1;

  if (g.type === 'nod') {
    out.angleY -= 5.4 * bell;
    out.angleX += 0.5 * bell;
    out.angleZ += 0.35 * bell * Math.sin(u * Math.PI * 2);
    out.eyeY -= 0.16 * bell;
    out.bodyY -= 1.5 * bell;
    out.bodyX += 0.4 * bell;
  } else if (g.type === 'glance') {
    out.eyeX += 0.78 * s * bell;
    out.eyeY += 0.05 * bell;
    out.angleX += 3.6 * s * bell;
    out.angleZ += 1.5 * s * bell;
    out.bodyX += 1.9 * s * bell;
    out.bodyZ += 0.9 * s * bell;
  } else if (g.type === 'sway') {
    // 两拍上身摇摆：平滑进出包络（两端导数为 0）叠加一个完整正弦周期 = 左摆 + 右摆两拍
    const TAU = Math.PI * 2;
    const env2 = ramp(0, 0.2, u) * (1 - ramp(0.8, 1, u));
    const beatX = Math.sin(u * TAU);
    const beatZ = Math.sin(u * TAU + 1.15);
    const beatY = Math.sin(u * TAU * 2 + 0.5);
    out.bodyX += 6.6 * env2 * beatX;
    out.bodyZ += 4.6 * env2 * beatZ;
    out.bodyY += 1.5 * env2 * beatY;
    // 头部：转向与上身同向（互补），侧倾取反（反向补偿，保持颈部桥接自然）
    out.angleX += 3.2 * env2 * beatX;
    out.angleZ += -2.8 * env2 * beatZ;
    out.angleY += 1.5 * env2 * beatY;
    out.eyeX += 0.3 * env2 * beatX;
  } else if (g.type === 'shake') {
    // 双周期平滑摇头：两个完整左右往返，头部摆动 + 微幅反向 bodyZ（颈肩反向补偿）
    const TAU = Math.PI * 2;
    const w = win(u, 0.16, 0.84);
    const swing = Math.sin(u * TAU * 2);
    const lag = Math.sin(u * TAU * 2 - 0.7);
    out.angleX += 5.2 * w * swing;
    out.angleZ += 1.3 * w * lag;
    out.angleY -= 0.7 * bell;
    out.bodyZ += -1.7 * w * swing;
    out.bodyX += -0.8 * w * swing;
    out.eyeX += 0.24 * w * lag;
  } else if (g.type === 'scan') {
    // 警惕扫视：眼球先向左 → 再向右巡视，头部与上身依次慢半拍跟进
    const eyeL = bump(u, 0.22, 0.2);
    const eyeR = bump(u, 0.7, 0.2);
    const headL = bump(u, 0.31, 0.2);
    const headR = bump(u, 0.79, 0.17);
    const bodyL = bump(u, 0.36, 0.2);
    const bodyR = bump(u, 0.83, 0.15);
    out.eyeX += -0.82 * eyeL + 0.82 * eyeR;
    out.eyeY += 0.05 * bell;
    out.angleX += -4.2 * headL + 4.2 * headR;
    out.angleZ += -1.3 * headL + 1.3 * headR;
    out.angleY += 0.7 * bell;
    out.bodyX += -2.2 * bodyL + 2.2 * bodyR;
    out.bodyZ += -0.9 * bodyL + 0.9 * bodyR;
  } else if (g.type === 'tilt') {
    // 好奇 / 思考微偏头：angleZ 倾斜 + 轻微 eyeY 上抬
    out.angleZ += 5.4 * s * bell;
    out.angleX += 1.6 * s * bell;
    out.angleY += 0.9 * bell;
    out.eyeY += 0.16 * bell;
    out.eyeX += 0.12 * s * bell;
    out.bodyZ += 1.6 * s * bell;
    out.bodyX += 0.8 * s * bell;
    out.eyeOpen -= 0.03 * bell;
  } else if (g.type === 'lean_in') {
    // 凝神前倾确认：上身与头部微收 + 眼神聚焦（眼睑略收、视线收拢）
    out.bodyY -= 2.3 * bell;
    out.bodyX += 1.0 * s * bell;
    out.bodyZ += 0.5 * s * bell;
    out.angleY -= 2.8 * bell;
    out.angleX += 1.4 * s * bell;
    out.angleZ += 0.6 * s * bell;
    out.eyeY -= 0.04 * bell;
    out.eyeOpen -= 0.06 * bell;
  } else if (g.type === 'sigh') {
    // 轻叹：上身微沉后复原 + 缓闭再睁眼 + 呼气波动
    const dip = ramp(0, 0.34, u) * (1 - ramp(0.44, 1, u));
    const lid = ramp(0.08, 0.34, u) * (1 - ramp(0.42, 0.82, u));
    const exhale = ramp(0.1, 0.4, u) * (1 - ramp(0.5, 0.95, u));
    out.bodyY -= 2.4 * dip;
    out.bodyX += 0.6 * dip;
    out.angleY -= 2.6 * dip;
    out.angleZ += 0.9 * dip;
    out.eyeY -= 0.08 * lid;
    out.eyeOpen -= 0.72 * lid;
    out.breath -= 0.26 * exhale;
  } else if (g.type === 'blink_slow') {
    // 有意识的慢眨眼 / 垂眸：眼睑显著柔和下压 + 微低头
    const lid = ramp(0.05, 0.45, u) * (1 - ramp(0.55, 0.98, u));
    out.eyeOpen -= 0.86 * lid;
    out.eyeY -= 0.06 * lid;
    out.angleY -= 2.2 * bell;
    out.angleX += 0.6 * bell;
    out.angleZ += 0.5 * s * bell;
    out.bodyY -= 0.7 * bell;
  } else if (g.type === 'hair_toss') {
    // 不对称肩头轻扬甩发：快速激发（0→峰值约 0.25s）后带一次小幅反向回摆，
    // 头 / 上身的高角速度直接激励 rig_engine 的后发与两鬓二阶弹簧。
    const kick = ramp(0, 0.2, u) * (1 - ramp(0.2, 0.62, u));
    const counter = ramp(0.5, 0.72, u) * (1 - ramp(0.72, 1, u));
    out.angleZ += s * (6.2 * kick - 1.8 * counter);
    out.angleX += s * (2.4 * kick - 0.8 * counter);
    out.angleY += 1.4 * kick;
    out.bodyZ += s * (4.6 * kick - 1.2 * counter);
    out.bodyX += s * (1.8 * kick - 0.5 * counter);
    out.bodyY += 1.6 * kick;
    out.eyeX += s * 0.28 * kick;
    out.eyeOpen -= 0.05 * kick;
    out.hairBack += s * 0.9 * kick - s * 0.3 * counter;
    out.hairSide += s * 0.75 * kick - s * 0.25 * counter;
    out.hairFront += s * 0.5 * kick - s * 0.15 * counter;
  }

  // 强度线性缩放整段包络（缺省 1 → 与原有单测完全一致）
  if (k !== 1) {
    out.angleX *= k;
    out.angleY *= k;
    out.angleZ *= k;
    out.bodyX *= k;
    out.bodyY *= k;
    out.bodyZ *= k;
    out.eyeX *= k;
    out.eyeY *= k;
    out.eyeOpen *= k;
    out.breath *= k;
    out.hairBack *= k;
    out.hairSide *= k;
    out.hairFront *= k;
  }

  // 注视覆盖：手势期间把视线柔和带向指定方向（与手势自身眼球动作叠加，最终仍受 LIMITS 钳位）
  if (g.gazeX !== null && g.gazeX !== undefined) out.eyeX += g.gazeX * 0.7 * bell;
  if (g.gazeY !== null && g.gazeY !== undefined) out.eyeY += g.gazeY * 0.55 * bell;

  return out;
}

const _gesture = {
  angleX: 0,
  angleY: 0,
  angleZ: 0,
  bodyX: 0,
  bodyY: 0,
  bodyZ: 0,
  eyeX: 0,
  eyeY: 0,
  eyeOpen: 0,
  breath: 0,
  hairBack: 0,
  hairSide: 0,
  hairFront: 0
};

// 倾听态 / 情绪基调 / 呼吸倍速的平滑推进（全部为加性基线，缺省严格为 0）
function stepListen(state, dtMs, tSec) {
  if (!state.listen) state.listen = createListenState();
  const l = state.listen;
  // 停止输入超过 1.8s 自动淡回
  if (l.active && tSec - l.lastInputSec > LIMITS.listenIdleSec) l.active = false;
  const target = l.active ? LIMITS.listenGain : 0;
  l.blend = expSmooth(l.blend, target, dtMs, LIMITS.listenTauMs);
  if (!Number.isFinite(l.blend)) l.blend = 0;
  const pose = LISTEN_POSES[l.hint] || LISTEN_POSES.neutral;
  for (let i = 0; i < MOOD_KEYS.length; i++) {
    const key = MOOD_KEYS[i];
    l[key] = expSmooth(l[key], pose[key] * l.blend, dtMs, LIMITS.listenTauMs);
    if (!Number.isFinite(l[key])) l[key] = 0;
  }
}

function stepMood(state, dtMs) {
  if (!state.mood) state.mood = createMoodState();
  const m = state.mood;
  const base = MOOD_BASELINES[m.name] || MOOD_BASELINES.calm;
  const k = Number.isFinite(m.intensity) ? m.intensity : 0;
  for (let i = 0; i < MOOD_KEYS.length; i++) {
    const key = MOOD_KEYS[i];
    const curKey = 'cur_' + key;
    m[curKey] = expSmooth(m[curKey], base[key] * k, dtMs, LIMITS.moodTauMs);
    if (!Number.isFinite(m[curKey])) m[curKey] = 0;
  }
  // 呼吸倍速：只改变相位增量（不改动周期常量，也不改写已累积的相位）
  m.breathRateCur = expSmooth(m.breathRateCur, m.breathRate, dtMs, LIMITS.breathRateTauMs);
  if (!Number.isFinite(m.breathRateCur)) m.breathRateCur = 1;
  m.breathRateCur = clamp(m.breathRateCur, LIMITS.breathRateMin, LIMITS.breathRateMax);
  const dtSec = clamp(dtMs, 0, 250) / 1000;
  m.breathPhase = (Number.isFinite(m.breathPhase) ? m.breathPhase : 0) + dtSec * m.breathRateCur;
}

// 推进一帧并返回需要写入 coreModel 的参数
export function updateController(state, dtMs, tSec) {
  const dt = Number.isFinite(dtMs) ? dtMs : 0;
  const t = Number.isFinite(tSec) ? tSec : state.elapsedSec;
  state.elapsedSec = t;

  const target = EXPRESSION_TARGETS[state.expression] || EXPRESSION_TARGETS.neutral;
  state.angleX = smoothStep(state.angleX, target.angleX, dt);
  state.angleY = smoothStep(state.angleY, target.angleY, dt);
  state.angleZ = smoothStep(state.angleZ, target.angleZ, dt);
  state.bodyX = smoothStep(state.bodyX, target.bodyX, dt);
  state.bodyY = smoothStep(state.bodyY, target.bodyY, dt);
  state.bodyZ = smoothStep(state.bodyZ, target.bodyZ, dt);
  state.eyeX = smoothStep(state.eyeX, target.eyeX, dt);
  state.eyeY = smoothStep(state.eyeY, target.eyeY, dt);
  state.eyeOpen = smoothStep(state.eyeOpen, target.eyeOpen, dt);
  state.mouthForm = smoothStep(state.mouthForm, target.mouthForm, dt);

  state.mouth = computeMouth(state.typing, state.typingChar, t);
  // 打字机元音近似：只做轻量的嘴角 / 宽窄变化（标点 / 停止打字时严格为 0）
  state.mouthWidth = 0;
  if (state.typing && !isPunctuation(state.typingChar)) {
    const approx = computeTypingViseme(state.typing, state.typingChar, t);
    state.mouthWidth = approx.width;
  }
  stepLipSync(state, dt);

  // 说话编排只在"真正在发音"时生效（标点 / 停止打字 → 0）
  const speaking = state.typing && !isPunctuation(state.typingChar);
  state.talkBlend = expSmooth(state.talkBlend, speaking ? 1 : 0, dt, LIMITS.talkTauMs);
  state.thinkBlend = expSmooth(state.thinkBlend, state.thinking ? 1 : 0, dt, LIMITS.thinkTauMs);

  stepPointer(state, dt, t);
  stepListen(state, dt, t);
  stepMood(state, dt);

  if (state.gesture) {
    const u = (t - state.gesture.startSec) / state.gesture.durationSec;
    if (!(u >= 0 && u <= 1)) state.gesture = null;
  }

  if (!state.blink) state.blink = createBlinkState();
  // 动作演示：在摇摆换拍的瞬间安排一次自然眨眼（只触发一次，不打乱后续节奏）
  if (state.gesture && state.gesture.type === 'sway' && !state.gesture.blinkCued) {
    const u = (t - state.gesture.startSec) / state.gesture.durationSec;
    if (u >= 0.5) {
      state.gesture.blinkCued = true;
      if (!state.blink.active) state.blink.nextSec = Math.min(state.blink.nextSec, t);
    }
  }
  // 扫视换向（眼球从左切到右）时安排一次眨眼；甩发落定瞬间同理
  if (
    state.gesture &&
    (state.gesture.type === 'scan' || state.gesture.type === 'hair_toss') &&
    !state.gesture.blinkCued
  ) {
    const u = (t - state.gesture.startSec) / state.gesture.durationSec;
    if (u >= 0.5) {
      state.gesture.blinkCued = true;
      if (!state.blink.active) state.blink.nextSec = Math.min(state.blink.nextSec, t);
    }
  }
  // 自主慢眨眼 / 轻叹期间抑制自动眨眼，避免与手势自身的眼睑下压打架
  if (
    state.gesture &&
    (state.gesture.type === 'blink_slow' || state.gesture.type === 'sigh') &&
    !state.blink.active
  ) {
    const end = state.gesture.startSec + state.gesture.durationSec;
    if (state.blink.nextSec < end + 0.2) state.blink.nextSec = end + 0.2;
  }
  stepBlink(state.blink, t);
  state.blinkOpen = clamp(state.blink.open, 0, 1);

  return computeParams(state, t);
}

// 由状态计算最终参数（纯函数，便于单测）
export function computeParams(state, tSec) {
  const t = Number.isFinite(tSec) ? tSec : state.elapsedSec;
  const TAU = Math.PI * 2;
  const headIdle = computeIdle(t);
  const bodyIdle = computeBodyIdle(t);
  const saccade = computeEyeSaccade(t);
  const pointer = state.pointer || NO_POINTER;
  const gesture = gestureOffsets(state, t, _gesture);
  const think = clamp(state.thinkBlend, 0, 1);
  const talk = clamp(state.talkBlend, 0, 1);
  const listen = state.listen || NO_LISTEN;
  const mood = state.mood || NO_MOOD;
  const moodOn = mood !== NO_MOOD;

  // 说话：对话式点头 + 轻缓的上身摇摆
  const talkNod =
    talk *
    (0.95 * Math.sin((t * TAU) / LIMITS.talkNodPeriodSec) +
      0.35 * Math.sin((t * TAU) / LIMITS.talkNodPeriod2Sec + 1.2));
  const talkSway = talk * Math.sin((t * TAU) / LIMITS.talkSwayPeriodSec);
  const talkSwayZ = talk * Math.sin((t * TAU) / LIMITS.talkSwayPeriodSec + 1.1);
  const talkTilt = talk * 0.45 * Math.sin((t * TAU) / LIMITS.talkTiltPeriodSec + 0.4);
  const talkNodBody = talk * 0.5 * Math.sin((t * TAU) / LIMITS.talkNodPeriodSec + 0.9);

  // 情绪基调（平滑后的加性基线；calm / 未设置时全为 0）
  const mAngleX = moodOn ? mood.cur_angleX : 0;
  const mAngleY = moodOn ? mood.cur_angleY : 0;
  const mAngleZ = moodOn ? mood.cur_angleZ : 0;
  const mBodyX = moodOn ? mood.cur_bodyX : 0;
  const mBodyY = moodOn ? mood.cur_bodyY : 0;
  const mBodyZ = moodOn ? mood.cur_bodyZ : 0;
  const mEyeX = moodOn ? mood.cur_eyeX : 0;
  const mEyeY = moodOn ? mood.cur_eyeY : 0;
  const mEyeOpen = moodOn ? mood.cur_eyeOpen : 0;
  const mMouthForm = moodOn ? mood.cur_mouthForm : 0;

  const angleX =
    state.angleX + headIdle.x + pointer.headX + gesture.angleX + think * THINK.angleX + listen.angleX + mAngleX;
  const angleY =
    state.angleY + headIdle.y + pointer.headY + gesture.angleY + think * THINK.angleY + talkNod + listen.angleY + mAngleY;
  const angleZ =
    state.angleZ + headIdle.z + pointer.headZ + gesture.angleZ + think * THINK.angleZ + talkTilt + listen.angleZ + mAngleZ;

  const bodyX =
    state.bodyX + bodyIdle.x + pointer.bodyX + gesture.bodyX + think * THINK.bodyX + talk * 0.7 * talkSway + listen.bodyX + mBodyX;
  const bodyY =
    state.bodyY + bodyIdle.y + pointer.bodyY + gesture.bodyY + think * THINK.bodyY + talkNodBody + listen.bodyY + mBodyY;
  const bodyZ =
    state.bodyZ + bodyIdle.z + pointer.bodyZ + gesture.bodyZ + think * THINK.bodyZ + talk * 0.6 * talkSwayZ + listen.bodyZ + mBodyZ;

  const eyeX = state.eyeX + saccade.x + pointer.eyeX + gesture.eyeX + think * THINK.eyeX + listen.eyeX + mEyeX;
  const eyeY = state.eyeY + saccade.y + pointer.eyeY + gesture.eyeY + think * THINK.eyeY + listen.eyeY + mEyeY;

  const eyeOpenFactor = clamp(
    (state.eyeOpen + gesture.eyeOpen + listen.eyeOpen + mEyeOpen) * (1 - THINK.eyeOpen * think),
    LIMITS.eyeOpenMin,
    LIMITS.eyeOpenMax
  );

  // 呼吸：相位增量受 breathRate 调制（倍速仅改变推进速度，不改变周期常量）
  const breathPhase = moodOn && Number.isFinite(mood.breathPhase) ? mood.breathPhase : t;

  // ── 口型控制优先级栈 ────────────────────────────────────────────────────
  // 高优先级（外部 TTS / 手动）按 blend 覆盖低优先级（打字机 / idle）；
  // 释放后 blend 平滑回 0，自动归回打字机 / idle。
  const lip = state.lipSync || null;
  const lipBlend = lip ? clamp(lip.blend, 0, 1) : 0;
  const typingMouth = clamp(state.mouth, 0, LIMITS.mouthMax);
  const typingForm =
    state.mouthForm + listen.mouthForm + mMouthForm + talk * 0.06 * Math.sin(t * 3.1);
  const typingWidth = clamp(
    Number.isFinite(state.mouthWidth) ? state.mouthWidth : 0,
    -LIMITS.mouthWidthMax,
    LIMITS.mouthWidthMax
  );

  let mouthOpen = typingMouth;
  let mouthFormOut = typingForm;
  let mouthWidthOut = typingWidth;
  if (lipBlend > 0 && lip) {
    mouthOpen = typingMouth + (lip.cur.open - typingMouth) * lipBlend;
    mouthFormOut = typingForm + (lip.cur.form - typingForm) * lipBlend;
    mouthWidthOut = typingWidth + (lip.cur.width - typingWidth) * lipBlend;
  }
  // 外部口型允许冲到 1.0；纯打字机路径仍严格受 mouthMax（0.45）约束
  const mouthOpenMax =
    typingMouth + (LIMITS.mouthMaxExternal - typingMouth) * lipBlend;

  return {
    ParamBreath: clamp(computeBreath(breathPhase) + gesture.breath, 0, 1),
    ParamAngleX: clamp(angleX, -LIMITS.headMax, LIMITS.headMax),
    ParamAngleY: clamp(angleY, -LIMITS.headMax, LIMITS.headMax),
    ParamAngleZ: clamp(angleZ, -LIMITS.headMax, LIMITS.headMax),
    ParamEyeBallX: clamp(eyeX, -LIMITS.eyeMax, LIMITS.eyeMax),
    ParamEyeBallY: clamp(eyeY, -LIMITS.eyeMax, LIMITS.eyeMax),
    // 眼睑系数：stage 在 beforeModelUpdate 中乘到库 autoBlink 的值上
    eyeOpenFactor,
    ParamMouthOpenY: clamp(mouthOpen, 0, Math.max(LIMITS.mouthMax, mouthOpenMax)),
    // 口型宽窄（-1 收圆 U/O … 0 自然 A … +1 横展 I/E）
    ParamMouthWidth: clamp(mouthWidthOut, -LIMITS.mouthWidthMax, LIMITS.mouthWidthMax),
    // 上身与嘴型
    ParamBodyAngleX: clamp(bodyX, -LIMITS.bodyMax, LIMITS.bodyMax),
    ParamBodyAngleY: clamp(bodyY, -LIMITS.bodyMax, LIMITS.bodyMax),
    ParamBodyAngleZ: clamp(bodyZ, -LIMITS.bodyMax, LIMITS.bodyMax),
    ParamMouthForm: clamp(mouthFormOut, -LIMITS.mouthFormMax, LIMITS.mouthFormMax),
    // 头发弹簧外激励（甩发）：写入 ParamHair* 后由 rig_engine 的二阶弹簧接手
    ParamHairBack: clamp(gesture.hairBack, -1, 1),
    ParamHairSide: clamp(gesture.hairSide, -1, 1),
    ParamHairFront: clamp(gesture.hairFront, -1, 1),
    // 自主眨眼：stage 用 libraryAutoBlink * blinkOpen 再乘 eyeOpenFactor
    blinkOpen: clamp(Number.isFinite(state.blinkOpen) ? state.blinkOpen : 1, 0, 1),
    // 外部口型权重（0 = 完全自动，1 = 完全外部接管），供 UI 面板显示
    lipSyncBlend: lipBlend,
    lipSyncViseme: lip && lip.active ? lip.viseme : null
  };
}

// 表情回 neutral 的计时器（注入 setTimeout/clearTimeout，便于测试）
export function createExpressionScheduler(options) {
  const opts = options || {};
  const setTimer = opts.setTimeout || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimeout || ((id) => clearTimeout(id));
  let handle = null;

  function cancel() {
    if (handle !== null) {
      clearTimer(handle);
      handle = null;
    }
  }

  // 新回复会取消旧 timer；neutral 直接清场不排计时
  function schedule(name, durationMs, onNeutral) {
    cancel();
    if (!isValidExpression(name) || name === 'neutral') return false;
    const ms = Number(durationMs);
    if (!Number.isFinite(ms) || ms <= 0) return false;
    handle = setTimer(() => {
      handle = null;
      if (typeof onNeutral === 'function') onNeutral();
    }, ms);
    return true;
  }

  function dispose() {
    cancel();
  }

  return {
    schedule,
    cancel,
    dispose,
    isPending: () => handle !== null
  };
}

// 完整控制器：状态 + 计时器，供 stage / main 使用
export function createController(options) {
  const state = createControllerState();
  const scheduler = createExpressionScheduler(options);

  return {
    state,
    scheduler,
    setExpression(name) {
      const ok = setControllerExpression(state, name);
      if (!ok) return false;
      if (name === 'neutral') scheduler.cancel();
      return true;
    },
    setTyping(typing, char) {
      setControllerTyping(state, typing, char);
    },
    stopTyping() {
      setControllerTyping(state, false, '');
    },
    setPointer(nx, ny, active) {
      setControllerPointer(state, nx, ny, active);
    },
    setPointerTracking(enabled) {
      setControllerPointerTracking(state, enabled);
    },
    setThinking(thinking) {
      setControllerThinking(state, thinking);
    },
    triggerGesture(type, opts) {
      return triggerControllerGesture(state, type, opts);
    },
    setUserTyping(active, hint) {
      setControllerUserTyping(state, active, hint);
    },
    setMood(mood, intensity, breathRate) {
      setControllerMood(state, mood, intensity, breathRate);
    },
    clearMood() {
      clearControllerMood(state);
    },
    // ── 口型控制优先级栈（外部 TTS / 手动）──────────────────────────────────
    setLipSync(spec) {
      setControllerLipSync(state, spec);
    },
    setViseme(name) {
      return setControllerViseme(state, name);
    },
    clearLipSync() {
      clearControllerLipSync(state);
    },
    update(dtMs, tSec) {
      return updateController(state, dtMs, tSec);
    },
    params(tSec) {
      return computeParams(state, tSec);
    },
    // 应用一次回复的表情：立即生效，并按 duration 排回 neutral
    applyReplyExpression(name, durationMs, onNeutral) {
      const valid = isValidExpression(name) ? name : 'neutral';
      setControllerExpression(state, valid);
      if (valid === 'neutral') {
        scheduler.cancel();
        return 'neutral';
      }
      scheduler.schedule(valid, durationMs, onNeutral);
      return valid;
    },
    reset() {
      scheduler.cancel();
      resetControllerState(state);
    },
    dispose() {
      scheduler.dispose();
      resetControllerState(state);
    }
  };
}
