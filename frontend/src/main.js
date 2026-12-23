// main.js — UI 装配：聊天请求、打字机、表情应用与计时、全屏、静态预览降级。
import './style.css';
import { createStage } from './stage.js';
import {
  EXPRESSION_NAMES,
  GESTURE_NAMES,
  VISEME_PRESETS,
  isValidExpression,
  buildSpeechTimeline,
  planDialoguePerformance
} from './controller.js';

const PROTOCOL =
  typeof __PROTOCOL__ !== 'undefined' && __PROTOCOL__
    ? __PROTOCOL__
    : {
        model_url: '/assets/live2d/Cool_Homura/Cool_Homura.model3.json',
        expressions: {}
      };

const MAX_HISTORY = 12;
const TYPE_INTERVAL_MS = 45;
const HEALTH_TIMEOUT_MS = 3000;
const HEALTH_RETRY_MS = 2000; // 本地模型加载 / 后端未连通时的无感轮询间隔
const CLOUD_HEALTH_WAIT_MS = 5000; // 云端：主人电脑未连接 / 模型未就绪时的检测间隔
const CLOUD_HEALTH_ONLINE_MS = 10000; // 云端：模型在线时的保活检测间隔（主人中途关停也能及时感知）
const MODEL_STALE_MS = 240000; // 本地“加载中”超过 4 分钟即判定为异常，而非仍在加载

// ── 日语 TTS 语音（本地 GPT-SoVITS）──────────────────────────────────────
const VOICE_STORAGE_KEY = 'cool_homura_voice_enabled_v1';
const TTS_STATUS_TIMEOUT_MS = 2500; // 状态探测轻量超时：绝不拖慢首屏
const TTS_POLL_CLOUD_MS = 6000; // 云端：主人可能随时开放 / 关闭服务器语音
const TTS_POLL_LOCAL_MS = 10000;
const TTS_READY_HINT = '日语语音就绪 · GPT-SoVITS v2Pro';
const TTS_UNAVAILABLE_HINT = '本地日语语音未启动（对话仍可正常使用）';
const TTS_CLOUD_UNAVAILABLE_HINT = '主人当前未在本地软件中开放服务器语音';

// 表情中文友好文案（data-expression 属性值保持不变）
const EXPRESSION_LABELS = {
  neutral: '平静',
  silent: '沉默',
  look_away: '移开视线',
  serious: '警惕',
  soft: '轻柔',
  uneasy: '忧虑',
  resolve: '凛然'
};

// 表情按钮悬停提示：一句效果说明（当前无键盘快捷键，故只描述效果）
const EXPRESSION_HINTS = {
  neutral: '平静：头与视线回正，眼睑与嘴角回到自然状态',
  silent: '沉默：微微低头、垂下眼睑，抿嘴不语',
  look_away: '移开视线：头与上身侧转，目光移开',
  serious: '警惕：略前倾，眼神收紧，嘴角压平',
  soft: '轻柔：眼睑略柔、嘴角微扬，视线温和',
  uneasy: '忧虑：低头微偏，眼睑下垂，嘴角略抿',
  resolve: '凛然：正视前倾，眼神凝聚，嘴角收紧'
};

const MODEL_LOADING_STATUS = '正在加载本地后训练模型到显卡，请稍候…';
const MODEL_STALE_STATUS = '本地模型长时间未就绪，请检查推理服务是否正常启动（仍在自动检测）';
const MODEL_READY_STATUS = '本地模型已就绪';
const CLOUD_OFFLINE_STATUS = '主人电脑当前未连接服务器，本地模型离线，暂时无法对话（每 5 秒自动检测）';
const CLOUD_NOT_READY_STATUS = '主人电脑已连接，但本地模型尚未就绪（可能正在加载），自动检测中…';
const CLOUD_READY_STATUS = '主人电脑的本地模型已同步在线';
const BACKEND_WAIT_STATUS = '后端连接中，正在自动重试…';

// 本地兜底身份目录：字段与顺序同后端 GET /api/identities 完全一致，
// 保证后端未返回前首屏也能立即完整渲染，绝不空白卡死。
const DEFAULT_IDENTITIES = [
  {
    id: 'madoka',
    name: '鹿目圆',
    subtitle: '挚友 · 最想守护的人',
    badge: '推荐',
    speaker_label: '鹿目圆',
    switch_gesture: 'nod',
    switch_expression: 'neutral',
    greeting: '……你来了，小圆。今天没有什么不对劲吧？',
    quick_prompts: [
      '焰，今天想和我一起回家吗？',
      '焰最近是不是又没睡好？',
      '能跟我说说你都在忙什么吗？',
      '焰，上次说的结界是怎么回事？'
    ],
    dialogue_turns: [
      ['焰，今天想和我一起回家吗？', '焰最近是不是又没睡好？', '能跟我说说你都在忙什么吗？'],
      ['刚才看你一直留意窗外，是在担心魔女吗？', '听起来你又是一个人偷偷解决麻烦了吧？', '既然你总是这么紧绷，我可以安静陪你待一会儿吗？'],
      ['前面好像有奇怪的波动，我们该怎么办？', '要是真的有危险，我也想尽一份力帮上忙。', '你为什么宁愿自己承担这些，也要把我护在身后？'],
      ['答应我，以后遇到这种事别再一个人硬扛了。', '无论接下来发生什么，我们约定好一起平平安安回去。', '那明天早上校门口见，你可不许爽约。']
    ]
  },
  {
    id: 'kyoko',
    name: '佐仓杏子',
    subtitle: '同行 · 务实搭档',
    badge: '',
    speaker_label: '佐仓杏子',
    switch_gesture: 'tilt',
    switch_expression: 'neutral',
    greeting: '……是你啊。有魔女的情报就说。',
    quick_prompts: [
      '这一带的魔女结界你查到多少？',
      '沙耶香最近的情况你清楚吗？',
      '下次讨伐魔女，搭个手怎么样？',
      '你手上的悲叹之种还够用吗？'
    ],
    dialogue_turns: [
      ['这一带的魔女结界你查到多少？', '你手上的悲叹之种还够用吗？', '沙耶香最近的情况你清楚吗？'],
      ['看这阵仗，前面那只家伙硬拼划得来吗？', '你那套时间能力，对付大型结界撑得住吗？', '这么看来，你早就盯上见泷原这次的异变了吧？'],
      ['前面已经有动静了，先堵退路还是直接正面切入？', '要是待会场面真的失控，你打算优先保谁？', '下次讨伐那只魔女，咱俩搭个手怎么样？'],
      ['行，既然谈妥了，这次的情报和地盘就按说好的办。', '看你这么拼的份上，这颗点心分你一半？', '天快亮了，各自盯紧路线，有新动静再碰头。']
    ]
  },
  {
    id: 'mami',
    name: '巴麻美',
    subtitle: '前辈 · 见泷原魔法少女',
    badge: '',
    speaker_label: '巴麻美',
    switch_gesture: 'glance',
    switch_expression: 'neutral',
    greeting: '……巴麻美前辈。找我有事？',
    quick_prompts: [
      '焰同学，最近见泷原的魔女是不是变多了？',
      '你为什么总是独自行动？',
      '关于丘比，你知道多少？',
      '晓美焰同学，你究竟在隐瞒什么？'
    ],
    dialogue_turns: [
      ['焰同学，最近见泷原的魔女是不是变多了？', '你为什么总是独自行动？', '关于丘比，你知道多少？'],
      ['你好像特别不希望小圆和沙耶香接近这些事呢。', '可如果真像这样充满危险，大家联手不是更稳妥吗？', '晓美焰同学，你一直守口如瓶究竟在隐瞒什么？'],
      ['丘比之前说你能干涉时间，这件事是真的吗？', '前面出现强大的结界了，你确定真不需要前辈支援？', '如果理念一直谈不拢，你连我也会防备到底吗？'],
      ['看来有些真相，你果然还不打算现在说出口呢。', '不过就算保持这份警惕，想守住见泷原的心情是一样的吧。', '喝杯红茶缓一缓再走吗？还是继续按你的节奏巡逻？']
    ]
  },
  {
    id: 'sayaka',
    name: '美树沙耶香',
    subtitle: '同学 · 小圆的好友',
    badge: '',
    speaker_label: '美树沙耶香',
    switch_gesture: 'tilt',
    switch_expression: 'neutral',
    greeting: '……美树沙耶香。有话就直说。',
    quick_prompts: [
      '晓美焰，你到底在瞒着小圆什么？',
      '你会不会又在骗小圆？',
      '要是小圆遇到危险，你会怎么做？',
      '为什么你总是一个人行动？'
    ],
    dialogue_turns: [
      ['晓美焰，你到底在瞒着小圆什么？', '为什么你总是一个人行动？', '转学过来以后，你一直盯着小圆看吧？'],
      ['你这么含糊其辞，是不是又在瞒着小圆什么危险的事？', '明明大家都在保护人，为什么你偏要阻止小圆接近？', '灵魂宝石真正的代价，你是不是早就知道了？'],
      ['要是小圆真的遇到危险，你究竟会怎么做？', '少拿冷话吓唬我了，就算拼上性命我也不可能袖手旁观！', '你凭什么断定只有你的办法才能救她？'],
      ['……好吧，虽然我还是搞不懂你冷冰冰的做法。', '看在你确实也是为了护着小圆的份上，我暂时不在她面前揭穿。', '喂，这样硬撑下去也会出事的，你自己也小心点。']
    ]
  },
  {
    id: 'stranger',
    name: '普通路人',
    subtitle: '素不相识 · 保持疏离',
    badge: '',
    speaker_label: '普通路人',
    switch_gesture: 'glance',
    switch_expression: 'look_away',
    greeting: '……有事吗？',
    quick_prompts: [
      '同学，请问车站怎么走？',
      '你经常一个人站在这里吗？',
      '今天见泷原是不是出了什么事？',
      '我们在哪里见过吗？'
    ],
    dialogue_turns: [
      ['同学，请问车站怎么走？', '你在看窗外什么？外面出什么事了吗？', '今天见泷原是不是不太平？'],
      ['前面光线突然变暗了，而且你也神色凝重，真的不要紧吗？', '那前面那栋建筑拉起警戒线也是普通的施工吗？', '你警戒心好重啊……我们之前是不是在哪里见过？'],
      ['听你这么严肃地警告，前面那声巨响到底有多危险？', '你手里那枚紫色的徽章刚才好像闪了一下，那是什么东西？', '天色突然阴沉成这样，真的不需要帮忙报警吗？'],
      ['看你态度这么坚决，那我听你的提醒，马上绕路离开。', '不好意思一直追问你这么多，我这就回车站去。', '你也别留在这危险的地方太久了，我先走了。']
    ]
  }
];

// 用户输入句意轻量识别（仅用于倾听微姿态与克制的微反应）
const TYPING_HINT_RULES = [
  { hint: 'alert', re: /危险|异常|小心|魔女|警惕/ },
  { hint: 'warm', re: /累|安静|陪|谢谢|晚安|安心/ },
  { hint: 'question', re: /[？?]/ }
];

const MICRO_REACTION_COOLDOWN_MS = 2500; // 微反应冷却：克制、不抢戏
const MOOD_CLEAR_DELAY_MS = 2600; // 收尾姿态后多久让情绪基调淡回 calm

const els = {
  host: document.getElementById('stage-host'),
  canvas: document.getElementById('live2d-canvas'),
  referenceImg: document.getElementById('reference-img'),
  stageStatus: document.getElementById('stage-status'),
  expressionStatus: document.getElementById('expression-status'),
  resetExpressionBtn: document.getElementById('reset-expression-btn'),
  exprButtons: Array.from(document.querySelectorAll('.expr-btn')),
  pointerTrackBtn: document.getElementById('pointer-track-btn'),
  artModeBtn: document.getElementById('art-mode-btn'),
  viewModeBtn: document.getElementById('view-mode-btn'),
  lipPanelBtn: document.getElementById('lip-panel-btn'),
  fullscreenBtn: document.getElementById('fullscreen-btn'),
  remoteSupportBtn: document.getElementById('remote-support-btn'),
  remoteVoiceBtn: document.getElementById('remote-voice-btn'),
  voiceToggleBtn: document.getElementById('voice-toggle-btn'),
  clearChatBtn: document.getElementById('clear-chat-btn'),
  chatLog: document.getElementById('chat-log'),
  chatForm: document.getElementById('chat-form'),
  chatInput: document.getElementById('chat-input'),
  sendBtn: document.getElementById('send-btn'),
  cancelBtn: document.getElementById('cancel-btn'),
  chatError: document.getElementById('chat-error'),
  chatStatus: document.getElementById('chat-status'),
  // ── 运行时状态胶囊（模型 / 语音）──
  cloudInfo: document.getElementById('cloud-info'),
  cloudNotice: document.getElementById('cloud-notice'),
  rtModel: document.getElementById('rt-model'),
  rtVoice: document.getElementById('rt-voice'),
  sourceBadge: document.getElementById('source-badge'),
  linkageTimeline: document.getElementById('linkage-timeline'),
  identityBar: document.getElementById('identity-bar'),
  turnSuggestions: document.getElementById('turn-suggestions'),
  // ── 口型 / TTS 试控面板 ──
  lipPanel: document.getElementById('lip-panel'),
  lipPanelClose: document.getElementById('lip-panel-close'),
  lipVisemeButtons: Array.from(document.querySelectorAll('.viseme-btn')),
  lipOpen: document.getElementById('lip-open'),
  lipForm: document.getElementById('lip-form'),
  lipWidth: document.getElementById('lip-width'),
  lipOpenVal: document.getElementById('lip-open-val'),
  lipFormVal: document.getElementById('lip-form-val'),
  lipWidthVal: document.getElementById('lip-width-val'),
  lipAudioFile: document.getElementById('lip-audio-file'),
  lipDemoBtn: document.getElementById('lip-demo-btn'),
  lipAutoBtn: document.getElementById('lip-auto-btn'),
  lipStatus: document.getElementById('lip-status')
};

const stage = createStage({
  host: els.host,
  canvas: els.canvas,
  referenceImg: els.referenceImg,
  statusEl: els.stageStatus
});

let history = [];
let inFlight = null; // { controller, seq }
let requestSeq = 0;
let typingTimer = null;
let typingActive = false;
let expressionSeq = 0;
let pointerTracking = true;
let currentExpression = 'neutral';
let welcomeEl = null;
let thinkingEl = null;

// ── 对话身份与多轮引导 ───────────────────────────────────────────────────
let identitiesCatalog = DEFAULT_IDENTITIES.slice();
const openingProfile = DEFAULT_IDENTITIES.find(p => p.id === 'stranger');
let currentIdentity = openingProfile.id;
let selectedTurnOverride = null; // null = 按已完成轮次自动递进（第1→第4轮），数字 = 手动跳转轮次
let suggestionsCollapsed = false;

// ── 联动轨迹条 / 倾听态 / 情绪基调 ────────────────────────────────────────
let linkagePills = []; // 每个节拍一个胶囊元素
let moodClearTimer = null;
let lastTypingHint = 'neutral';
let lastMicroReactionMs = -Infinity;

// 启动状态：来源/上游就绪/后端连通性，均以 /api/health 的真实返回为准
let currentSource = '';
let modelLoading = false; // 本地部署：LLM 模式且上游未就绪 → 本地权重正在加载到显卡
let cloudModelUnavailable = false; // 云端部署：主人电脑未连接 / 本地模型未就绪
let deploymentMode = 'local'; // 'local' | 'cloud'，以 /api/health 的 deployment 为准
let upstreamState = ''; // 'ready' | 'offline' | 'not_ready'（仅上游已检查时有值）
let modelLoadingSince = 0; // 本地“加载中”起始时刻，用于 240 秒超时判定
let backendConnected = true;
let healthTimer = null;
let healthSyncing = false;
let healthProbed = false; // 首次 /api/health 探测是否已返回（含失败），用于结束“检测中”
let stageReadyText = '正在初始化舞台…';

// ── 本机专属：服务器语音开关（把本机日语语音提供给网页端） ────────────────
let remoteVoiceState = {
  available: false,
  enabled: false,
  status: 'unavailable',
  public_url: '',
  last_error: null,
  wanted: false,
  support_enabled: false
};
let remoteVoiceBusy = false;
let remoteVoiceTimer = null;

// ── 本地桌面端：服务器模型支持开关（仅本地启动器启用，公网服务器自动隐藏） ──
let remoteSupportState = {
  available: false,
  enabled: false,
  status: 'unavailable',
  public_url: '',
  last_error: null
};
let remoteSupportBusy = false;
let remoteSupportTimer = null;

function setChatStatus(text) {
  els.chatStatus.textContent = text;
}

function setChatError(text) {
  els.chatError.textContent = text || '';
}

function setExpressionStatus(text) {
  els.expressionStatus.textContent = text;
}

// ── 运行时状态胶囊：如实显示模型 / 语音状态，绝不出现“检测中”卡死 ────────
let modelChip = { kind: 'is-wait', text: '模型：检测中' };
let voiceChip = { kind: 'is-wait', text: '语音：检测中' };

function applyRuntimeChip(el, chip) {
  if (!el || !chip) return;
  el.classList.remove('is-ok', 'is-wait', 'is-off', 'is-error');
  el.classList.add(chip.kind);
  const labelEl = el.querySelector('.rt-label');
  if (labelEl) labelEl.textContent = chip.text;
}

function renderRuntimeChips() {
  applyRuntimeChip(els.rtModel, modelChip);
  applyRuntimeChip(els.rtVoice, voiceChip);
  els.cloudInfo.hidden = deploymentMode !== 'cloud';
  const notice = els.cloudNotice;
  if (!notice) return;
  const missing = [];
  // Unknown network status is not evidence the producer disabled a service.
  if (deploymentMode === 'cloud') {
    if (healthProbed && backendConnected && cloudModelUnavailable) missing.push('对话（LLM）');
    if (ttsState !== 'unknown' && !ttsReady) missing.push('语音（TTS）');
  }
  const text = missing.length
    ? '目前暂未开放' + missing.join('和') + '服务。如想体验，请联系制作人。'
    : '';
  if (notice.textContent !== text) notice.textContent = text;
  notice.hidden = !text;
}

// 本地“加载中”是否已超过 240 秒（此时更可能是推理服务没起来，而非仍在加载）
function modelLoadingStale() {
  return modelLoading && modelLoadingSince > 0 && Date.now() - modelLoadingSince > MODEL_STALE_MS;
}

// 统一的“模型不可用”判断：本地加载中 / 云端主人电脑离线或模型未就绪
function modelUnavailable() {
  return modelLoading || cloudModelUnavailable;
}

function modelUnavailableStatus() {
  if (cloudModelUnavailable) {
    return upstreamState === 'offline' ? CLOUD_OFFLINE_STATUS : CLOUD_NOT_READY_STATUS;
  }
  return modelLoadingStale() ? MODEL_STALE_STATUS : MODEL_LOADING_STATUS;
}

// 依据当前真实状态刷新模型胶囊（每次探测返回后都必须调用，失败也要落到对应文案）
function syncModelChip() {
  if (!backendConnected) {
    modelChip = { kind: 'is-error', text: '后端：未连接' };
  } else if (currentSource === 'demo') {
    modelChip = { kind: 'is-off', text: '模型：演示模式' };
  } else if (deploymentMode === 'cloud') {
    if (cloudModelUnavailable) {
      modelChip =
        upstreamState === 'offline'
          ? { kind: 'is-off', text: '本地模型：未连接' }
          : { kind: 'is-wait', text: '本地模型：未就绪' };
    } else {
      modelChip = { kind: 'is-ok', text: '本地模型：已同步在线' };
    }
  } else if (modelLoading) {
    modelChip = modelLoadingStale()
      ? { kind: 'is-error', text: '模型：长时间未就绪' }
      : { kind: 'is-wait', text: '模型：加载中' };
  } else {
    modelChip = { kind: 'is-ok', text: '模型：在线' };
  }
  renderRuntimeChips();
}

function syncVoiceChip() {
  const cloud = deploymentMode === 'cloud';
  if (ttsState === 'ready') {
    voiceChip = { kind: 'is-ok', text: '语音：在线' };
  } else if (ttsState === 'offline') {
    voiceChip = { kind: 'is-off', text: cloud ? '语音：主人未开放' : '语音：服务未启动' };
  } else if (ttsState === 'not_ready') {
    voiceChip = { kind: 'is-wait', text: '语音：未就绪' };
  } else if (ttsState === 'missing_refs') {
    voiceChip = { kind: 'is-error', text: '语音：缺少参考音频' };
  } else {
    voiceChip = { kind: 'is-off', text: '语音：状态未知' };
  }
  // 首次健康探测返回后再顺带重算模型胶囊（deployment 可能刚被本接口刷新）
  if (healthProbed) {
    syncModelChip();
  } else {
    renderRuntimeChips();
  }
}

function scrollToBottom() {
  els.chatLog.scrollTop = els.chatLog.scrollHeight;
}

// 视线跟随按钮：文案 / aria-pressed / 样式与实际开关保持一致
function syncPointerTrackButton() {
  if (!els.pointerTrackBtn) return;
  els.pointerTrackBtn.setAttribute('aria-pressed', pointerTracking ? 'true' : 'false');
  els.pointerTrackBtn.textContent = pointerTracking ? '视线跟随：开' : '视线跟随：关';
  els.pointerTrackBtn.classList.toggle('is-off', !pointerTracking);
}

// 视角按钮：文案 / aria-pressed 与 stage.viewMode 保持一致
const artLabels = {
  magical_flip: '魔法少女·撩发',
  magical: '魔法少女·站姿'
};
const nextArt = () => stage.art === 'magical_flip' ? 'magical' : 'magical_flip';
function syncArtButton() {
  const btn = els.artModeBtn;
  if (!btn) return;
  btn.classList.remove('is-hidden');
  btn.hidden = false;
  btn.disabled = !stage.canSwitchArt;
  btn.textContent = artLabels[stage.canSwitchArt ? stage.art : 'magical_flip'] || '魔法少女·撩发';
  btn.title = '切换到' + (artLabels[nextArt()] || '下一套立绘');
}

async function switchArt() {
  const next = nextArt();
  els.artModeBtn.disabled = true;
  els.artModeBtn.textContent = '切换中…';
  try {
    if (!await stage.setArt(next)) {
      setChatStatus('立绘加载失败，已保留当前立绘');
      return;
    }
  } finally {
    syncArtButton();
    syncViewModeButton();
  }
}

function syncViewModeButton() {
  if (!els.viewModeBtn) return;
  const full = stage.viewMode === 'fullbody';
  els.viewModeBtn.textContent = full ? '视角：全身' : '视角：半身';
  els.viewModeBtn.setAttribute('aria-pressed', full ? 'true' : 'false');
  // 无全身分件时按钮不可用（避免"切了却没变化"的假象）
  els.viewModeBtn.disabled = !stage.fullbodyAvailable;
  els.viewModeBtn.title = stage.fullbodyAvailable
    ? '切换全身 / 半身视角'
    : '未检测到全身分件（fullbody_rig.json），当前为半身模式';
}

// ── 口型 / TTS 试控面板 ───────────────────────────────────────────────────
let lipPanelOpen = false;
let lipPreviewUrl = null;
let lipPreviewAudio = null;

function setLipStatus(text) {
  if (els.lipStatus) els.lipStatus.textContent = text;
}

function syncLipSliderOutputs() {
  if (els.lipOpenVal && els.lipOpen) els.lipOpenVal.textContent = Number(els.lipOpen.value).toFixed(2);
  if (els.lipFormVal && els.lipForm) els.lipFormVal.textContent = Number(els.lipForm.value).toFixed(2);
  if (els.lipWidthVal && els.lipWidth) els.lipWidthVal.textContent = Number(els.lipWidth.value).toFixed(2);
}

function syncVisemeButtons(active) {
  els.lipVisemeButtons.forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-viseme') === active);
  });
}

function setLipPanelOpen(open) {
  lipPanelOpen = Boolean(open);
  if (els.lipPanel) els.lipPanel.classList.toggle('is-hidden', !lipPanelOpen);
  if (els.lipPanelBtn) {
    els.lipPanelBtn.setAttribute('aria-pressed', lipPanelOpen ? 'true' : 'false');
    els.lipPanelBtn.classList.toggle('is-off', !lipPanelOpen);
  }
}

// 三个滑块 → 外部口型注入（优先级高于打字机 / idle）
function applyLipSliders() {
  syncLipSliderOutputs();
  const open = Number(els.lipOpen.value);
  const form = Number(els.lipForm.value);
  const width = Number(els.lipWidth.value);
  stage.setLipSync({ open, form, width });
  syncVisemeButtons(null);
  setLipStatus('手动口型（Open ' + open.toFixed(2) + '）');
}

function applyViseme(name) {
  if (!Object.prototype.hasOwnProperty.call(VISEME_PRESETS, name)) return;
  const preset = VISEME_PRESETS[name];
  stage.setViseme(name);
  syncVisemeButtons(name);
  // 滑块同步到该音素预设，便于继续微调
  if (els.lipOpen) els.lipOpen.value = String(preset.open);
  if (els.lipForm) els.lipForm.value = String(preset.form);
  if (els.lipWidth) els.lipWidth.value = String(preset.width);
  syncLipSliderOutputs();
  setLipStatus('音素：' + (name === 'sil' ? '闭口 (sil)' : name));
}

function restoreAutoLip() {
  stage.detachAudio();
  stage.clearLipSync();
  ttsDrivingAudio = false; // 面板接管音频：后续停止语音不再 detach 试音
  syncVisemeButtons(null);
  if (els.lipOpen) els.lipOpen.value = '0';
  if (els.lipForm) els.lipForm.value = '0';
  if (els.lipWidth) els.lipWidth.value = '0';
  syncLipSliderOutputs();
  setLipStatus('自动口型');
  if (lipPreviewAudio) {
    try {
      lipPreviewAudio.pause();
    } catch (err) {
      /* 忽略 */
    }
  }
}

function playVisemeDemo() {
  ttsDrivingAudio = false; // 面板接管音频
  const ok = stage.playVisemeDemo();
  syncVisemeButtons(null);
  setLipStatus(ok ? '元音演示中（A-I-U-E-O，2 秒）' : '当前环境不支持 Web Audio');
}

// 本地音频文件试音：播放并实时驱动口型
function handleLipAudioFile(ev) {
  const file = ev && ev.target && ev.target.files ? ev.target.files[0] : null;
  if (!file) return;
  if (lipPreviewUrl) {
    try {
      URL.revokeObjectURL(lipPreviewUrl);
    } catch (err) {
      /* 忽略 */
    }
  }
  lipPreviewUrl = URL.createObjectURL(file);
  if (!lipPreviewAudio) {
    lipPreviewAudio = new Audio();
    lipPreviewAudio.crossOrigin = 'anonymous';
  }
  lipPreviewAudio.src = lipPreviewUrl;
  const attached = stage.attachAudioElement(lipPreviewAudio);
  ttsDrivingAudio = false; // 面板试音接管音频
  syncVisemeButtons(null);
  setLipStatus(
    attached ? '试音中：' + file.name : '音频接入失败（当前环境不支持 Web Audio）'
  );
  Promise.resolve(lipPreviewAudio.play()).catch((err) => {
    setLipStatus('音频播放失败：' + (err && err.message ? err.message : String(err)));
  });
}

// ── 日语 TTS 语音播放 + Live2D 实时口型联动 ──────────────────────────────
let voiceEnabled = readVoicePref();
let ttsAudio = null; // 持久 <audio>：始终复用同一个元素
let ttsAbortController = null;
let ttsObjectUrl = null; // 当前绑定在 ttsAudio.src 上的 blob URL
let activeVoiceBtn = null;
let activeVoiceRow = null;
let ttsReady = false;
let ttsState = 'unknown'; // 'ready' | 'offline' | 'not_ready' | 'missing_refs' | 'unknown'
let ttsTimer = null;
let ttsSyncing = false;
let ttsDrivingAudio = false; // TTS 是否正占用舞台音频口型（避免打断口型面板手动试音）
let ttsPlayToken = 0; // 每次开始 / 停止自增，作废过期的异步回调
const ttsCachedUrls = new Set(); // 各气泡已合成的 blob URL，清空对话时统一释放
const voiceRows = new WeakMap(); // bodyEl → 该气泡的语音条句柄

const VOICE_BTN_LABELS = {
  idle: '🔊 朗读',
  loading: '合成中…',
  playing: '■ 停止',
  ready: '🔊 重播',
  blocked: '▶ 点击播放语音',
  error: '语音未就绪（点击重试）'
};

function readVoicePref() {
  try {
    return window.localStorage.getItem(VOICE_STORAGE_KEY) !== '0';
  } catch (err) {
    return true;
  }
}

function writeVoicePref(enabled) {
  try {
    window.localStorage.setItem(VOICE_STORAGE_KEY, enabled ? '1' : '0');
  } catch (err) {
    /* 隐私模式等场景：仅本次会话生效 */
  }
}

// 语音开关按钮：TTS 不可用时如实显示“未开放 / 未就绪”，偏好本身保持不变
function syncVoiceToggleButton() {
  const btn = els.voiceToggleBtn;
  if (!btn) return;
  const cloud = deploymentMode === 'cloud';
  if (!ttsReady) {
    btn.disabled = true;
    btn.classList.add('is-unavailable');
    btn.classList.remove('is-on');
    btn.classList.add('is-off');
    btn.setAttribute('aria-pressed', voiceEnabled ? 'true' : 'false');
    btn.textContent = cloud && ttsState === 'offline' ? '语音：未开放' : '语音：未就绪';
    btn.title = cloud ? TTS_CLOUD_UNAVAILABLE_HINT : TTS_UNAVAILABLE_HINT;
    return;
  }
  btn.disabled = false;
  btn.classList.remove('is-unavailable');
  btn.setAttribute('aria-pressed', voiceEnabled ? 'true' : 'false');
  btn.classList.toggle('is-on', voiceEnabled);
  btn.classList.toggle('is-off', !voiceEnabled);
  btn.textContent = voiceEnabled ? '语音：开' : '语音：关';
  btn.title = TTS_READY_HINT;
}

function stopTtsPoll() {
  if (ttsTimer !== null) {
    clearTimeout(ttsTimer);
    ttsTimer = null;
  }
}

function scheduleTtsPoll() {
  stopTtsPoll(); // 始终只有一个定时器：先清后设，绝不叠加
  ttsTimer = setTimeout(
    () => {
      ttsTimer = null;
      syncTtsStatus();
    },
    deploymentMode === 'cloud' ? TTS_POLL_CLOUD_MS : TTS_POLL_LOCAL_MS
  );
}

// 轻量探测语音服务状态：只更新按钮与状态胶囊，绝不阻塞首屏或影响模型状态判断
async function syncTtsStatus() {
  if (ttsSyncing) return;
  ttsSyncing = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TTS_STATUS_TIMEOUT_MS);
  try {
    const response = await fetch(import.meta.env.BASE_URL + 'api/tts/status', { signal: controller.signal });
    if (!response.ok) {
      throw new Error('HTTP ' + response.status);
    }
    const data = await response.json();
    ttsReady = Boolean(data && data.available && data.ready);
    ttsState =
      data && typeof data.state === 'string'
        ? data.state
        : ttsReady
          ? 'ready'
          : 'not_ready';
    if (data && (data.deployment === 'local' || data.deployment === 'cloud')) {
      deploymentMode = data.deployment;
    }
  } catch (err) {
    ttsReady = false;
    ttsState = 'unknown';
  } finally {
    clearTimeout(timer);
    ttsSyncing = false;
  }
  syncVoiceToggleButton();
  syncVoiceChip();
  scheduleTtsPoll();
}

function ensureTtsAudio() {
  if (ttsAudio) return ttsAudio;
  ttsAudio = new Audio();
  ttsAudio.crossOrigin = 'anonymous';
  ttsAudio.preload = 'auto';
  ttsAudio.addEventListener('ended', () => finishTtsPlayback());
  ttsAudio.addEventListener('error', () => finishTtsPlayback());
  return ttsAudio;
}

function setVoiceBtnState(row, state) {
  if (!row) return;
  row.state = state;
  if (row.row) row.row.classList.remove('is-hidden');
  const btn = row.btn;
  if (!btn) return;
  btn.textContent = VOICE_BTN_LABELS[state] || VOICE_BTN_LABELS.idle;
  btn.setAttribute('data-state', state);
  btn.classList.toggle('is-loading', state === 'loading');
  btn.classList.toggle('is-playing', state === 'playing');
  btn.classList.toggle('is-blocked', state === 'blocked');
  btn.classList.toggle('is-error', state === 'error');
}

function resetVoiceRow(row) {
  if (!row) return;
  setVoiceBtnState(row, row.blobUrl ? 'ready' : 'idle');
}

// 503 / 网络失败：只在气泡小按钮上柔和标记，绝不弹全局错误打断聊天
function failVoiceRow(row) {
  if (row === activeVoiceRow) {
    activeVoiceRow = null;
    activeVoiceBtn = null;
  }
  setVoiceBtnState(row, 'error');
}

// 停止并清理：中止合成、暂停音频、仅在 TTS 自己驱动口型时才 detach、恢复按钮
function stopTtsPlayback() {
  ttsPlayToken += 1;
  if (ttsAbortController) {
    try {
      ttsAbortController.abort();
    } catch (err) {
      /* 忽略 */
    }
    ttsAbortController = null;
  }
  if (ttsAudio) {
    try {
      ttsAudio.pause();
      ttsAudio.currentTime = 0;
    } catch (err) {
      /* 尚未加载音源时忽略 */
    }
  }
  if (ttsDrivingAudio) {
    ttsDrivingAudio = false;
    stage.detachAudio();
    setLipStatus('自动口型');
  }
  const row = activeVoiceRow;
  activeVoiceRow = null;
  activeVoiceBtn = null;
  resetVoiceRow(row);
}

// 播放自然结束 / 出错：释放口型占用并把按钮切回「重播」
function finishTtsPlayback() {
  if (!activeVoiceRow && !ttsDrivingAudio) return;
  const row = activeVoiceRow;
  if (ttsDrivingAudio) {
    ttsDrivingAudio = false;
    stage.detachAudio();
    setLipStatus('自动口型');
  }
  activeVoiceRow = null;
  activeVoiceBtn = null;
  resetVoiceRow(row);
}

function revokeTtsCache() {
  ttsCachedUrls.forEach((url) => {
    try {
      URL.revokeObjectURL(url);
    } catch (err) {
      /* 忽略 */
    }
  });
  ttsCachedUrls.clear();
  ttsObjectUrl = null;
}

function decodeHeaderValue(raw) {
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch (err) {
    return raw;
  }
}

function playTtsBlob(blobUrl, row, token) {
  const audio = ensureTtsAudio();
  if (ttsObjectUrl !== blobUrl) {
    audio.src = blobUrl;
    ttsObjectUrl = blobUrl;
  }
  try {
    audio.currentTime = 0;
  } catch (err) {
    /* 忽略 */
  }
  const attached = stage.attachAudioElement(audio);
  ttsDrivingAudio = Boolean(attached);
  setVoiceBtnState(row, 'playing');
  if (attached) setLipStatus('日语语音口型同步中');
  const playPromise = audio.play();
  if (playPromise && typeof playPromise.catch === 'function') {
    playPromise.catch((err) => {
      if (token !== ttsPlayToken) return;
      if (err && err.name === 'NotAllowedError') {
        // 浏览器自动播放策略拦截：只柔和提示，等待用户点击
        if (ttsDrivingAudio) {
          ttsDrivingAudio = false;
          stage.detachAudio();
          setLipStatus('自动口型');
        }
        setVoiceBtnState(row, 'blocked');
        return;
      }
      finishTtsPlayback();
    });
  }
}

// 合成并播放一条台词：成功才驱动口型；503 / 网络失败一律静默降级
async function requestAndPlayTts({ text, expression, bubbleRow, seq }) {
  const content = typeof text === 'string' ? text.trim() : '';
  if (!content) return;
  const row = bubbleRow || null;
  stopTtsPlayback();

  const token = ++ttsPlayToken;
  if (row) {
    row.text = content;
    row.expression = expression || 'neutral';
    setVoiceBtnState(row, 'loading');
  }
  activeVoiceRow = row;
  activeVoiceBtn = row ? row.btn : null;

  const controller = new AbortController();
  ttsAbortController = controller;
  try {
    const response = await fetch(import.meta.env.BASE_URL + 'api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: content,
        expression: expression || 'neutral',
        speech_ja: null,
        speed: 1.0
      }),
      signal: controller.signal
    });
    if (token !== ttsPlayToken) return; // 已被停止 / 取消
    if (seq !== undefined && seq !== requestSeq) {
      stopTtsPlayback(); // 该回复已被新一轮请求取代
      return;
    }
    if (!response.ok) {
      if (response.status === 503) {
        ttsReady = false;
        ttsState = 'unknown'; // 失败原因未知：如实显示“状态未知”，随后立刻重新探测
        syncVoiceToggleButton();
        syncVoiceChip();
        syncTtsStatus();
      }
      failVoiceRow(row);
      return;
    }
    const speechJa = decodeHeaderValue(response.headers.get('X-Homura-Speech-Ja'));
    const blob = await response.blob();
    if (token !== ttsPlayToken) return;

    ttsReady = true;
    ttsState = 'ready';
    syncVoiceToggleButton();
    syncVoiceChip();
    syncTtsStatus(); // 顺带刷新一次本地语音服务状态（轻量异步）
    if (row) {
      row.speechJa = speechJa;
      row.emotion = response.headers.get('X-Homura-Tts-Emotion') || '';
      if (speechJa && row.jaEl) {
        row.jaEl.textContent = speechJa;
        row.jaEl.classList.remove('is-hidden');
      }
    }
    const blobUrl = URL.createObjectURL(blob);
    ttsCachedUrls.add(blobUrl);
    if (row) row.blobUrl = blobUrl;
    playTtsBlob(blobUrl, row, token);
  } catch (err) {
    if (token !== ttsPlayToken) return; // 已被停止 / 取消
    if (err && err.name === 'AbortError') return;
    failVoiceRow(row);
  } finally {
    if (ttsAbortController === controller) ttsAbortController = null;
  }
}

// 气泡内语音条：点击 = 朗读 / 停止 / 重播（已缓存则秒播，不重复请求后端）
function handleVoiceBtnClick(row) {
  if (!row) return;
  if (row.state === 'loading' || row.state === 'playing') {
    stopTtsPlayback();
    return;
  }
  if (row.blobUrl) {
    stopTtsPlayback();
    const token = ++ttsPlayToken;
    activeVoiceRow = row;
    activeVoiceBtn = row.btn;
    playTtsBlob(row.blobUrl, row, token);
    return;
  }
  requestAndPlayTts({ text: row.text, expression: row.expression, bubbleRow: row });
}

function createBubbleVoiceRow(meta) {
  const row = document.createElement('div');
  row.className = 'bubble-voice-row is-hidden';

  const jaEl = document.createElement('p');
  jaEl.className = 'bubble-ja is-hidden';
  jaEl.setAttribute('lang', 'ja');

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'bubble-audio-btn';
  btn.setAttribute('data-state', 'idle');
  btn.textContent = VOICE_BTN_LABELS.idle;
  btn.title = '朗读这条回复（日语语音 + 实时口型）';

  row.appendChild(jaEl);
  row.appendChild(btn);

  const handle = {
    row,
    jaEl,
    btn,
    text: meta && typeof meta.text === 'string' ? meta.text : '',
    expression: (meta && meta.expression) || 'neutral',
    blobUrl: null,
    speechJa: '',
    emotion: '',
    state: 'idle'
  };
  btn.addEventListener('click', () => handleVoiceBtnClick(handle));
  return handle;
}

function setVoiceEnabled(enabled) {
  const next = Boolean(enabled);
  voiceEnabled = next;
  writeVoicePref(voiceEnabled);
  if (!voiceEnabled) stopTtsPlayback();
  syncVoiceToggleButton();
  setChatStatus(voiceEnabled ? '日语语音：开' : '日语语音：关');
  return voiceEnabled;
}

function speakText(text, expression) {
  requestAndPlayTts({ text, expression: expression || 'neutral', bubbleRow: null });
}

function setSource(source) {
  currentSource = typeof source === 'string' ? source : '';
  const label = source === 'demo' ? 'DEMO' : source === 'llm' ? 'LLM' : String(source || '未知');
  els.sourceBadge.textContent = '来源：' + label;
  els.sourceBadge.classList.remove('is-demo', 'is-llm', 'is-loading');
  if (source === 'demo') els.sourceBadge.classList.add('is-demo');
  if (source === 'llm') els.sourceBadge.classList.add('is-llm');
}

// 本地模型加载中：琥珀色脉冲徽标，不显示刺眼报错
function setSourceLoading() {
  els.sourceBadge.textContent = '本地模型加载中…';
  els.sourceBadge.classList.remove('is-demo', 'is-llm');
  els.sourceBadge.classList.add('is-loading');
}

function syncExpressionButtons() {
  els.exprButtons.forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-expression') === currentExpression);
  });
}

// 发送按钮：请求进行中或模型不可用时禁用（避免加载完成前误发导致 502）
function syncSendDisabled() {
  const disabled = Boolean(inFlight) || modelUnavailable();
  els.sendBtn.disabled = disabled;
  if (els.turnSuggestions) {
    els.turnSuggestions.querySelectorAll('.turn-chip').forEach((btn) => {
      btn.disabled = disabled;
    });
  }
}

function setBusy(busy) {
  els.cancelBtn.disabled = !busy;
  els.chatInput.readOnly = busy;
  syncSendDisabled();
}

// 空闲态文案：优先展示模型不可用 / 后端等待，其次舞台就绪情况
function refreshIdleStatus() {
  if (modelUnavailable()) {
    setChatStatus(modelUnavailableStatus());
    return;
  }
  if (!backendConnected) {
    setChatStatus(BACKEND_WAIT_STATUS);
    return;
  }
  if (deploymentMode === 'cloud' && currentSource === 'llm') {
    setChatStatus(CLOUD_READY_STATUS);
    return;
  }
  setChatStatus(stageReadyText);
}

// ── 健康检查轮询 ─────────────────────────────────────────────────────────
function stopHealthRetry() {
  if (healthTimer !== null) {
    clearTimeout(healthTimer);
    healthTimer = null;
  }
}

// 始终先清后设：任何时刻只有一个轮询定时器，绝不叠加
function scheduleHealthRetry(delayMs) {
  stopHealthRetry();
  healthTimer = setTimeout(() => {
    healthTimer = null;
    syncHealth();
  }, delayMs || HEALTH_RETRY_MS);
}

// 启动时真实同步来源与上游就绪状态；失败只温和提示并自动重试，不影响舞台初始化
async function syncHealth() {
  if (healthSyncing) return; // 已有探测在途：避免并发返回互相覆盖状态
  healthSyncing = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  const wasLoading = modelLoading;
  try {
    const response = await fetch(import.meta.env.BASE_URL + 'api/health?check_upstream=true', {
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error('HTTP ' + response.status);
    }
    const data = await response.json();
    if (!data || typeof data !== 'object') {
      throw new Error('响应格式非法');
    }

    const firstProbe = !healthProbed;
    const wasDisconnected = !backendConnected;
    const prevCloudUnavailable = cloudModelUnavailable;
    backendConnected = true;
    healthProbed = true;
    if (wasDisconnected) {
      if (!remoteSupportState.available) syncRemoteSupport();
      if (!remoteVoiceState.available) syncRemoteVoice();
    }

    if (data.deployment === 'local' || data.deployment === 'cloud') {
      deploymentMode = data.deployment;
    }
    const upstreamChecked = data.upstream_checked === true;
    upstreamState = upstreamChecked
      ? typeof data.upstream_state === 'string'
        ? data.upstream_state
        : data.upstream_ok === true
          ? 'ready'
          : 'not_ready'
      : '';
    const isCloud = deploymentMode === 'cloud';

    if (isCloud) {
      // 云端绝不把“主人电脑没连上”说成“正在加载”：只按真实上游状态区分
      modelLoading = false;
      modelLoadingSince = 0;
      cloudModelUnavailable = data.source === 'llm' && upstreamState !== 'ready';
    } else {
      cloudModelUnavailable = false;
      // LLM 模式 + 已检查上游 + 上游未就绪 = 桌面软件刚启动，本地权重正在后台加载
      modelLoading =
        data.source === 'llm' && upstreamChecked && data.upstream_ok === false;
      modelLoadingSince = modelLoading ? modelLoadingSince || Date.now() : 0;
    }

    setSource(data.source);
    setChatError('');

    if (isCloud) {
      // 云端持续轮询：未就绪 5 秒、在线 10 秒，主人中途开关服务器支持也能及时反映
      scheduleHealthRetry(cloudModelUnavailable ? CLOUD_HEALTH_WAIT_MS : CLOUD_HEALTH_ONLINE_MS);
    } else if (modelLoading) {
      setSourceLoading();
      scheduleHealthRetry(HEALTH_RETRY_MS);
    } else {
      stopHealthRetry();
    }

    syncSendDisabled();
    syncModelChip();

    if (modelUnavailable()) {
      setChatStatus(modelUnavailableStatus());
    } else if (isCloud) {
      // 仅在状态变化 / 首次探测时改写状态栏，避免轮询把“已回复”等提示冲掉
      if (firstProbe || prevCloudUnavailable) {
        setChatStatus(CLOUD_READY_STATUS);
      }
    } else if (wasLoading && data.source === 'llm' && data.upstream_ok === true) {
      setChatStatus(MODEL_READY_STATUS);
    } else {
      refreshIdleStatus();
    }
  } catch (err) {
    // 启动瞬间后端可能尚未就绪：温和提示 + 自动重试，连上后自动清除
    backendConnected = false;
    healthProbed = true;
    modelLoading = false;
    modelLoadingSince = 0;
    cloudModelUnavailable = false;
    stopHealthRetry();
    scheduleHealthRetry(deploymentMode === 'cloud' ? CLOUD_HEALTH_WAIT_MS : HEALTH_RETRY_MS);
    syncSendDisabled();
    syncModelChip();
    refreshIdleStatus();
  } finally {
    clearTimeout(timer);
    healthSyncing = false;
  }
}

// ── 服务器模型支持开关（本地桌面端专属） ───────────────────────────────────
function stopRemoteSupportPoll() {
  if (remoteSupportTimer !== null) {
    clearTimeout(remoteSupportTimer);
    remoteSupportTimer = null;
  }
}

function scheduleRemoteSupportPoll(delayMs) {
  stopRemoteSupportPoll();
  remoteSupportTimer = setTimeout(() => {
    remoteSupportTimer = null;
    syncRemoteSupport();
  }, delayMs);
}

function renderRemoteSupportButton() {
  const btn = els.remoteSupportBtn;
  if (!btn) return;
  if (!remoteSupportState.available) {
    btn.classList.add('is-hidden');
    return;
  }

  btn.classList.remove('is-hidden', 'is-off', 'is-connected', 'is-connecting', 'is-error');
  btn.disabled = remoteSupportBusy;
  const labelEl = btn.querySelector('.remote-support-label');
  const pub = remoteSupportState.public_url || '服务器';
  const st = remoteSupportState.status;
  const err = remoteSupportState.last_error;

  if (st === 'connected') {
    btn.classList.add('is-connected');
    btn.setAttribute('aria-pressed', 'true');
    if (labelEl) labelEl.textContent = '服务器支持：开';
    btn.title = '正在为服务器（' + pub + '）提供本机模型支持，点击关闭';
  } else if (st === 'connecting') {
    btn.classList.add('is-connecting');
    btn.setAttribute('aria-pressed', 'true');
    if (labelEl) labelEl.textContent = '服务器支持：连接中…';
    btn.title = '正在建立到服务器的反向隧道，点击可取消';
  } else if (st === 'reconnecting') {
    btn.classList.add('is-connecting');
    btn.setAttribute('aria-pressed', 'true');
    if (labelEl) labelEl.textContent = '服务器支持：重连中…';
    btn.title = (err ? err + ' · ' : '') + '点击关闭服务器支持';
  } else if (st === 'error') {
    btn.classList.add('is-error');
    btn.setAttribute('aria-pressed', 'false');
    if (labelEl) labelEl.textContent = '服务器支持：异常';
    btn.title = (err || '隧道连接异常') + ' · 点击重试';
  } else {
    btn.classList.add('is-off');
    btn.setAttribute('aria-pressed', 'false');
    if (labelEl) labelEl.textContent = '服务器支持：关';
    btn.title = '点击开启：将本机模型提供给服务器（' + pub + '）';
  }
}

function applyRemoteSupportData(data, announce) {
  if (!data || typeof data !== 'object') return;
  const prevStatus = remoteSupportState.status;
  const prevEnabled = remoteSupportState.enabled;
  remoteSupportState = {
    available: Boolean(data.available),
    enabled: Boolean(data.enabled),
    status: String(data.status || 'unavailable'),
    public_url: String(data.public_url || ''),
    last_error: data.last_error ? String(data.last_error) : null
  };
  renderRemoteSupportButton();

  // 服务器支持状态一变，后端会连带开 / 关语音隧道：顺带刷新一次语音按钮
  if (remoteSupportState.status !== prevStatus || remoteSupportState.enabled !== prevEnabled) {
    syncRemoteVoice();
  }

  if (!remoteSupportState.available) {
    stopRemoteSupportPoll();
    return;
  }

  if (remoteSupportState.status === 'connecting' || remoteSupportState.status === 'reconnecting') {
    scheduleRemoteSupportPoll(1800);
  } else if (remoteSupportState.enabled) {
    scheduleRemoteSupportPoll(5000);
  } else {
    stopRemoteSupportPoll();
  }

  if (remoteSupportState.status === 'connected' && prevStatus !== 'connected') {
    setChatError('');
    setChatStatus('已开启服务器模型支持（' + (remoteSupportState.public_url || '公网可用') + '）');
  } else if (
    (remoteSupportState.status === 'error' || remoteSupportState.status === 'reconnecting') &&
    remoteSupportState.last_error
  ) {
    setChatError('服务器支持提示：' + remoteSupportState.last_error);
  } else if (announce && !remoteSupportState.enabled) {
    setChatError('');
    setChatStatus('已关闭服务器模型支持');
  }
}

async function syncRemoteSupport() {
  if (!els.remoteSupportBtn) return;
  try {
    const response = await fetch(import.meta.env.BASE_URL + 'api/remote-support');
    if (!response.ok) return;
    const data = await response.json();
    applyRemoteSupportData(data, false);
  } catch (err) {
    // 后端尚未就绪时静默等待健康检查连上后再同步
  }
}

async function toggleRemoteSupport() {
  if (!remoteSupportState.available || remoteSupportBusy) return;
  const targetEnabled = !remoteSupportState.enabled;
  remoteSupportBusy = true;
  renderRemoteSupportButton();
  try {
    const response = await fetch(import.meta.env.BASE_URL + 'api/remote-support', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: targetEnabled })
    });
    if (!response.ok) {
      throw new Error('HTTP ' + response.status);
    }
    const data = await response.json();
    if (targetEnabled) {
      setChatError('');
      setChatStatus('正在开启服务器模型支持…');
    }
    applyRemoteSupportData(data, true);
    syncRemoteVoice(); // 后端会连带开关语音隧道：立即取一次真实状态
  } catch (err) {
    setChatError('切换服务器支持失败：' + (err && err.message ? err.message : String(err)));
  } finally {
    remoteSupportBusy = false;
    renderRemoteSupportButton();
  }
}

// ── 服务器语音开关（本地桌面端专属：把本机日语语音提供给网页端） ───────────
function stopRemoteVoicePoll() {
  if (remoteVoiceTimer !== null) {
    clearTimeout(remoteVoiceTimer);
    remoteVoiceTimer = null;
  }
}

function scheduleRemoteVoicePoll(delayMs) {
  stopRemoteVoicePoll();
  remoteVoiceTimer = setTimeout(() => {
    remoteVoiceTimer = null;
    syncRemoteVoice();
  }, delayMs);
}

function renderRemoteVoiceButton() {
  const btn = els.remoteVoiceBtn;
  if (!btn) return;
  if (!remoteVoiceState.available) {
    btn.classList.add('is-hidden');
    return;
  }

  btn.classList.remove('is-hidden', 'is-off', 'is-connected', 'is-connecting', 'is-error');
  btn.disabled = remoteVoiceBusy;
  btn.setAttribute('aria-pressed', remoteVoiceState.wanted ? 'true' : 'false');
  const labelEl = btn.querySelector('.remote-support-label');
  const st = remoteVoiceState.status;
  const err = remoteVoiceState.last_error;

  if (!remoteVoiceState.wanted) {
    btn.classList.add('is-off');
    if (labelEl) labelEl.textContent = '服务器语音：关';
    btn.title = '点击开启：开启服务器支持时一并把本机日语语音提供给网页端';
  } else if (!remoteVoiceState.support_enabled) {
    btn.classList.add('is-off');
    if (labelEl) labelEl.textContent = '服务器语音：待命';
    btn.title = '已开启语音意愿；开启服务器支持后自动连接';
  } else if (st === 'connected') {
    btn.classList.add('is-connected');
    if (labelEl) labelEl.textContent = '服务器语音：开';
    btn.title = '正在为服务器提供本机日语语音，点击关闭';
  } else if (st === 'connecting' || st === 'reconnecting') {
    btn.classList.add('is-connecting');
    if (labelEl) labelEl.textContent = '服务器语音：连接中…';
    btn.title = (err ? err + ' · ' : '') + '正在建立语音反向隧道，点击可关闭';
  } else if (st === 'error') {
    btn.classList.add('is-error');
    if (labelEl) labelEl.textContent = '服务器语音：异常';
    btn.title = (err || '语音隧道连接异常') + ' · 点击关闭';
  } else {
    btn.classList.add('is-off');
    if (labelEl) labelEl.textContent = '服务器语音：待命';
    btn.title = '已开启语音意愿；开启服务器支持后自动连接';
  }
}

function applyRemoteVoiceData(data, announce) {
  if (!data || typeof data !== 'object') return;
  const prevStatus = remoteVoiceState.status;
  const prevWanted = remoteVoiceState.wanted;
  remoteVoiceState = {
    available: Boolean(data.available),
    enabled: Boolean(data.enabled),
    status: String(data.status || 'unavailable'),
    public_url: String(data.public_url || ''),
    last_error: data.last_error ? String(data.last_error) : null,
    wanted: Boolean(data.wanted),
    support_enabled: Boolean(data.support_enabled)
  };
  renderRemoteVoiceButton();

  if (!remoteVoiceState.available) {
    stopRemoteVoicePoll();
    return;
  }

  if (remoteVoiceState.status === 'connecting' || remoteVoiceState.status === 'reconnecting') {
    scheduleRemoteVoicePoll(1800);
  } else if (remoteVoiceState.enabled) {
    scheduleRemoteVoicePoll(5000);
  } else {
    stopRemoteVoicePoll();
  }

  if (remoteVoiceState.status === 'connected' && prevStatus !== 'connected') {
    setChatError('');
    setChatStatus('已为服务器开放日语语音');
  } else if (
    prevStatus === 'connected' &&
    remoteVoiceState.status !== 'connected' &&
    remoteVoiceState.status !== 'connecting' &&
    remoteVoiceState.status !== 'reconnecting'
  ) {
    // 从开到关（重连中不算关闭，避免误报）
    setChatStatus('已关闭服务器语音');
  } else if (announce && prevWanted && !remoteVoiceState.wanted) {
    setChatError('');
    setChatStatus('已关闭服务器语音');
  } else if (
    (remoteVoiceState.status === 'error' || remoteVoiceState.status === 'reconnecting') &&
    remoteVoiceState.last_error
  ) {
    setChatError('服务器语音提示：' + remoteVoiceState.last_error);
  }
}

async function syncRemoteVoice() {
  if (!els.remoteVoiceBtn) return;
  try {
    const response = await fetch(import.meta.env.BASE_URL + 'api/remote-voice');
    if (!response.ok) return;
    const data = await response.json();
    applyRemoteVoiceData(data, false);
  } catch (err) {
    // 后端尚未就绪时静默等待健康检查连上后再同步
  }
}

async function toggleRemoteVoice() {
  if (!remoteVoiceState.available || remoteVoiceBusy) return;
  const targetEnabled = !remoteVoiceState.wanted;
  remoteVoiceBusy = true;
  renderRemoteVoiceButton();
  try {
    const response = await fetch(import.meta.env.BASE_URL + 'api/remote-voice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: targetEnabled })
    });
    if (!response.ok) {
      throw new Error('HTTP ' + response.status);
    }
    const data = await response.json();
    applyRemoteVoiceData(data, true);
  } catch (err) {
    setChatError('切换服务器语音失败：' + (err && err.message ? err.message : String(err)));
  } finally {
    remoteVoiceBusy = false;
    renderRemoteVoiceButton();
  }
}

// ── 空状态欢迎卡 ─────────────────────────────────────────────────────────
function removeWelcome() {
  if (welcomeEl && welcomeEl.parentNode) {
    welcomeEl.parentNode.removeChild(welcomeEl);
  }
  welcomeEl = null;
}

// ── 身份目录 ─────────────────────────────────────────────────────────────
function findProfile(id) {
  for (let i = 0; i < identitiesCatalog.length; i += 1) {
    const profile = identitiesCatalog[i];
    if (profile && profile.id === id) return profile;
  }
  return null;
}

function currentProfile() {
  return findProfile(currentIdentity) || openingProfile;
}

function syncChatInputPlaceholder() {
  if (!els.chatInput) return;
  const profile = currentProfile();
  els.chatInput.placeholder = '以「' + profile.name + '」的身份说点什么…';
}

// ── 对话态顶部快捷切换条 ─────────────────────────────────────────────────
function renderIdentityBar() {
  if (!els.identityBar) return;
  els.identityBar.textContent = '';

  const label = document.createElement('span');
  label.className = 'identity-bar-label';
  label.textContent = '当前身份';
  label.title = '切换身份将清空当前对话上下文';

  const pills = document.createElement('div');
  pills.className = 'identity-pills';

  identitiesCatalog.forEach((profile) => {
    if (!profile || !profile.id) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'identity-pill';
    btn.setAttribute('data-identity', profile.id);
    const active = profile.id === currentIdentity;
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.classList.toggle('is-active', active);
    btn.title = '切换到「' + profile.name + '」（清空当前对话上下文）';
    btn.textContent = profile.name;
    btn.addEventListener('click', () => {
      if (profile.id === currentIdentity) return; // 已是当前身份：不误清空正在聊的记录
      switchIdentity(profile.id);
    });
    pills.appendChild(btn);
  });

  const hint = document.createElement('span');
  hint.className = 'identity-bar-hint';
  hint.textContent = '切换将清空上下文';

  els.identityBar.appendChild(label);
  els.identityBar.appendChild(pills);
  els.identityBar.appendChild(hint);
}

function setIdentityBarVisible(visible) {
  if (!els.identityBar) return;
  if (visible) renderIdentityBar();
  els.identityBar.classList.toggle('is-hidden', !visible);
}

// ── 多轮引导选项（每个角色 4 轮递进台词 + 自由输入共存）──────────────────
function activeTurnRounds(profile) {
  if (profile && Array.isArray(profile.dialogue_turns) && profile.dialogue_turns.length > 0) {
    return profile.dialogue_turns;
  }
  const fallback = profile && Array.isArray(profile.quick_prompts) ? profile.quick_prompts : [];
  return fallback.length > 0 ? [fallback] : [];
}

function resolvedTurnIndex(rounds) {
  if (!Array.isArray(rounds) || rounds.length === 0) return 0;
  if (
    Number.isInteger(selectedTurnOverride) &&
    selectedTurnOverride >= 0 &&
    selectedTurnOverride < rounds.length
  ) {
    return selectedTurnOverride;
  }
  const completedRounds = Math.floor(history.length / 2);
  return Math.min(completedRounds, rounds.length - 1);
}

function renderTurnSuggestions() {
  if (!els.turnSuggestions) return;
  const rounds = activeTurnRounds(currentProfile());
  els.turnSuggestions.textContent = '';
  if (rounds.length === 0) return;

  const activeIdx = resolvedTurnIndex(rounds);
  const head = document.createElement('div');
  head.className = 'turn-suggestions-head';

  const label = document.createElement('span');
  label.className = 'turn-suggestions-label';
  label.textContent = '第 ' + (activeIdx + 1) + ' 轮建议（点选发送或自由输入）';

  const controls = document.createElement('div');
  controls.className = 'turn-suggestions-controls';

  const roundPills = document.createElement('div');
  roundPills.className = 'turn-rounds';
  roundPills.setAttribute('role', 'group');
  roundPills.setAttribute('aria-label', '选择对话轮次');
  rounds.forEach((_prompts, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'turn-round-btn';
    const isActive = idx === activeIdx;
    btn.classList.toggle('is-active', isActive);
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    btn.textContent = '第' + (idx + 1) + '轮';
    btn.addEventListener('click', () => {
      selectedTurnOverride = idx;
      if (suggestionsCollapsed) suggestionsCollapsed = false;
      renderTurnSuggestions();
    });
    roundPills.appendChild(btn);
  });

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'turn-toggle-btn';
  toggleBtn.textContent = suggestionsCollapsed ? '展开' : '收起';
  toggleBtn.addEventListener('click', () => {
    suggestionsCollapsed = !suggestionsCollapsed;
    renderTurnSuggestions();
  });

  controls.appendChild(roundPills);
  controls.appendChild(toggleBtn);
  head.appendChild(label);
  head.appendChild(controls);
  els.turnSuggestions.appendChild(head);

  if (!suggestionsCollapsed) {
    const chips = document.createElement('div');
    chips.className = 'turn-chips';
    const disabled = Boolean(inFlight) || modelUnavailable();
    const roundPrompts = Array.isArray(rounds[activeIdx]) ? rounds[activeIdx] : [];
    roundPrompts.forEach((prompt) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'turn-chip';
      chip.textContent = prompt;
      chip.disabled = disabled;
      chip.addEventListener('click', () => {
        if (inFlight || modelUnavailable()) return;
        selectedTurnOverride = null;
        els.chatInput.value = prompt;
        sendMessage();
      });
      chips.appendChild(chip);
    });
    els.turnSuggestions.appendChild(chips);
  }
}

function setTurnSuggestionsVisible(visible) {
  if (!els.turnSuggestions) return;
  if (visible) renderTurnSuggestions();
  els.turnSuggestions.classList.toggle('is-hidden', !visible);
}

// 启动阶段拉取后端身份目录；失败静默保留本地兜底，不报红字
async function loadIdentities() {
  try {
    const response = await fetch(import.meta.env.BASE_URL + 'api/identities');
    if (!response.ok) return;
    const data = await response.json();
    if (!data || !Array.isArray(data.identities) || data.identities.length === 0) return;
    if (!data.identities.some(p => p?.id === openingProfile.id)) return;
    identitiesCatalog = data.identities;
    syncChatInputPlaceholder();
    // 仅在仍处于欢迎卡且未发起请求时刷新界面，避免打断进行中的对话
    if (welcomeEl && !inFlight) {
      renderWelcome();
      renderIdentityBar();
    } else if (!welcomeEl && els.turnSuggestions && !els.turnSuggestions.classList.contains('is-hidden')) {
      renderTurnSuggestions();
    }
  } catch (err) {
    /* 静默兜底：保留 DEFAULT_IDENTITIES */
  }
}

// ── 核心：切换身份并彻底清空上下文 ───────────────────────────────────────
function switchIdentity(nextId) {
  const profile = findProfile(nextId);
  if (!profile) return;
  if (nextId === currentIdentity) return; // 防止误点清空正在进行的对话

  currentIdentity = nextId;
  selectedTurnOverride = null;

  // 1) 彻底清空上下文与当前对话状态
  cancelRequest();
  stopTyping();
  stopUserTyping();
  stopTtsPlayback();
  revokeTtsCache();
  clearMoodNow();
  resetLinkageTimeline();
  removeThinkingBubble();
  history = [];
  els.chatInput.value = '';
  els.chatLog.textContent = '';
  setChatError('');

  // 2) 回到该身份的开始界面
  setIdentityBarVisible(false);
  setTurnSuggestionsVisible(false);
  syncChatInputPlaceholder();
  renderWelcome();

  // 3) 贴合新身份的轻柔 Live2D 反应（舞台未就绪也安全，不报错）
  const expression = profile.switch_expression || 'neutral';
  const durationMs = expression === 'neutral' ? 0 : 1400;
  try {
    Promise.resolve(applyExpressionFromReply(expression, durationMs)).catch(() => {});
    stage.triggerGesture(profile.switch_gesture || 'nod', { intensity: 0.55 });
  } catch (err) {
    /* 舞台未就绪：忽略 */
  }

  setChatStatus('已切换身份为「' + profile.name + '」，上下文已清空');
}

// 全部文本一律 textContent，杜绝 XSS
function renderWelcome() {
  removeWelcome();

  const profile = currentProfile();

  const card = document.createElement('div');
  card.className = 'welcome-card';

  const head = document.createElement('div');
  head.className = 'welcome-head';

  const avatar = document.createElement('img');
  avatar.className = 'welcome-avatar';
  avatar.src = import.meta.env.BASE_URL + 'favicon.png?v=flip1222';
  avatar.alt = '晓美焰';
  avatar.addEventListener('error', () => {
    avatar.classList.add('is-hidden');
  });

  const headText = document.createElement('div');
  headText.className = 'welcome-head-text';

  const name = document.createElement('span');
  name.className = 'welcome-name';
  name.textContent = '晓美焰 · Homura';

  const text = document.createElement('p');
  text.className = 'welcome-text';
  text.textContent = '选择你的对话身份开始交流（切换将清空上下文）';

  headText.appendChild(name);
  headText.appendChild(text);
  head.appendChild(avatar);
  head.appendChild(headText);

  // 身份选择卡片网格
  const grid = document.createElement('div');
  grid.className = 'identity-grid';
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', '选择对话身份');

  identitiesCatalog.forEach((item) => {
    if (!item || !item.id) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'identity-card';
    btn.setAttribute('data-identity', item.id);
    const active = item.id === currentIdentity;
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.classList.toggle('is-active', active);

    const top = document.createElement('span');
    top.className = 'identity-card-top';

    const itemName = document.createElement('span');
    itemName.className = 'identity-card-name';
    itemName.textContent = item.name;
    top.appendChild(itemName);

    const label = item.id === openingProfile.id ? '默认' : item.badge === '推荐' ? '' : item.badge;
    if (label) {
      const badge = document.createElement('span');
      badge.className = 'identity-card-badge';
      badge.textContent = label;
      top.appendChild(badge);
    }

    const sub = document.createElement('span');
    sub.className = 'identity-card-sub';
    sub.textContent = item.subtitle || '';

    btn.appendChild(top);
    btn.appendChild(sub);

    btn.addEventListener('click', () => {
      if (item.id === currentIdentity) return;
      switchIdentity(item.id);
    });

    grid.appendChild(btn);
  });

  // 当前身份专属开场白
  const greeting = document.createElement('p');
  greeting.className = 'welcome-greeting';
  greeting.textContent = profile.greeting || '';

  // 当前身份第 1 轮开场快捷提问（第 2–4 轮将在对话条中自动递进出现）
  const quickHeading = document.createElement('p');
  quickHeading.className = 'quick-heading';
  quickHeading.textContent = '第 1 轮 · 点选开场对话（或在下方自由输入）';

  const list = document.createElement('div');
  list.className = 'quick-list';
  const roundOne = activeTurnRounds(profile)[0] || [];
  roundOne.forEach((prompt) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn quick-btn';
    btn.textContent = prompt;
    btn.addEventListener('click', () => {
      // 忙碌或模型不可用不发送
      if (inFlight || modelUnavailable()) return;
      selectedTurnOverride = null;
      els.chatInput.value = prompt;
      sendMessage();
    });
    list.appendChild(btn);
  });

  card.appendChild(head);
  card.appendChild(grid);
  card.appendChild(greeting);
  card.appendChild(quickHeading);
  card.appendChild(list);

  els.chatLog.appendChild(card);
  welcomeEl = card;
  scrollToBottom();
}

// ── “思考中”指示气泡 ─────────────────────────────────────────────────────
function removeThinkingBubble() {
  if (thinkingEl && thinkingEl.parentNode) {
    thinkingEl.parentNode.removeChild(thinkingEl);
  }
  thinkingEl = null;
}

function showThinkingBubble() {
  removeThinkingBubble();

  const wrap = document.createElement('div');
  wrap.className = 'bubble is-assistant is-thinking';

  const roleEl = document.createElement('span');
  roleEl.className = 'bubble-role';
  roleEl.textContent = 'Homura';

  const dots = document.createElement('span');
  dots.className = 'thinking-dots';
  dots.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 3; i += 1) {
    dots.appendChild(document.createElement('span'));
  }

  const label = document.createElement('span');
  label.className = 'thinking-label';
  label.textContent = '正在思考…';

  wrap.appendChild(roleEl);
  wrap.appendChild(dots);
  wrap.appendChild(label);

  els.chatLog.appendChild(wrap);
  thinkingEl = wrap;
  scrollToBottom();
}

// 所有文本一律用 textContent，避免 XSS
// meta（可选）：{ text, expression } —— 助手气泡据此挂载底部语音条；返回值仍是 bodyEl（向后兼容）
function appendBubble(role, text, meta) {
  const wrap = document.createElement('div');
  wrap.className = 'bubble ' + (role === 'user' ? 'is-user' : 'is-assistant');

  const roleEl = document.createElement('span');
  roleEl.className = 'bubble-role';
  roleEl.textContent = role === 'user' ? currentProfile().speaker_label || '你' : 'Homura';

  const body = document.createElement('span');
  body.className = 'bubble-body';
  body.textContent = text;

  wrap.appendChild(roleEl);
  wrap.appendChild(body);
  // 欢迎卡 / 思考气泡不走 appendBubble，因此这里只会是真正的助手回复
  if (role === 'assistant') {
    const voiceRow = createBubbleVoiceRow(meta);
    wrap.appendChild(voiceRow.row);
    voiceRows.set(body, voiceRow);
  }
  els.chatLog.appendChild(wrap);
  scrollToBottom();
  return body;
}

function stopTyping() {
  if (typingTimer !== null) {
    clearTimeout(typingTimer);
    typingTimer = null;
  }
  typingActive = false;
  stage.stopTyping();
}

// ── 联动轨迹条（全部 textContent，绝不使用 innerHTML）────────────────────
function resetLinkageTimeline() {
  if (!els.linkageTimeline) return;
  els.linkageTimeline.textContent = '';
  const hint = document.createElement('span');
  hint.className = 'linkage-hint';
  hint.textContent = '对话联动待命';
  els.linkageTimeline.appendChild(hint);
  els.linkageTimeline.classList.add('is-idle');
  els.linkageTimeline.classList.remove('is-live');
  linkagePills = [];
}

function renderLinkageTimeline(beats, endLabel) {
  if (!els.linkageTimeline) return;
  const list = Array.isArray(beats) ? beats : [];
  if (list.length === 0) {
    resetLinkageTimeline();
    return;
  }
  els.linkageTimeline.textContent = '';
  linkagePills = [];
  const appendArrow = () => {
    const arrow = document.createElement('span');
    arrow.className = 'linkage-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '→';
    els.linkageTimeline.appendChild(arrow);
  };
  const appendPill = (label) => {
    const pill = document.createElement('span');
    pill.className = 'linkage-beat';
    pill.textContent = label;
    els.linkageTimeline.appendChild(pill);
    linkagePills.push(pill);
  };
  list.forEach((beat, i) => {
    if (i > 0) appendArrow();
    appendPill(beat && beat.label ? beat.label : '停顿');
  });
  if (endLabel) {
    appendArrow();
    appendPill(endLabel);
  }
  els.linkageTimeline.classList.remove('is-idle');
  els.linkageTimeline.classList.add('is-live');
}

function highlightLinkageBeat(index) {
  for (let i = 0; i < linkagePills.length; i++) {
    linkagePills[i].classList.toggle('is-active', i === index);
    linkagePills[i].classList.toggle('is-done', i < index);
  }
}

// ── 情绪基调（舞台氛围 + 控制器基线）────────────────────────────────────
function setStageMood(mood) {
  if (!els.host) return;
  if (mood && mood !== 'calm') {
    els.host.setAttribute('data-mood', mood);
  } else {
    els.host.removeAttribute('data-mood');
  }
}

function clearMoodNow() {
  if (moodClearTimer !== null) {
    clearTimeout(moodClearTimer);
    moodClearTimer = null;
  }
  stage.clearMood();
  setStageMood('calm');
}

function scheduleMoodClear(delayMs) {
  if (moodClearTimer !== null) clearTimeout(moodClearTimer);
  moodClearTimer = setTimeout(() => {
    moodClearTimer = null;
    stage.clearMood();
    setStageMood('calm');
  }, delayMs);
}

// ── 用户打字实时倾听 ─────────────────────────────────────────────────────
function detectTypingHint(text) {
  for (let i = 0; i < TYPING_HINT_RULES.length; i++) {
    if (TYPING_HINT_RULES[i].re.test(text)) return TYPING_HINT_RULES[i].hint;
  }
  return 'neutral';
}

// 句意"刚刚出现"时给一次克制的微反应（≥2.5s 冷却）
function maybeMicroReact(hint) {
  if (hint === lastTypingHint || hint === 'neutral') return;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (now - lastMicroReactionMs < MICRO_REACTION_COOLDOWN_MS) return;
  if (inFlight || typingActive) return;
  lastMicroReactionMs = now;
  if (hint === 'question') {
    stage.triggerGesture('tilt', { intensity: 0.45 });
  } else if (hint === 'alert') {
    stage.triggerGesture('scan', { intensity: 0.5 });
  } else if (hint === 'warm') {
    stage.triggerGesture('blink_slow', { intensity: 0.4 });
  }
}

function handleUserTyping() {
  if (inFlight) return;
  const value = els.chatInput.value || '';
  if (!value.trim()) {
    stopUserTyping();
    return;
  }
  const hint = detectTypingHint(value);
  stage.setUserTyping(true, hint);
  maybeMicroReact(hint); // 内部已保证：回复播放期间不抢戏
  lastTypingHint = hint;
}

function stopUserTyping() {
  stage.setUserTyping(false);
  lastTypingHint = 'neutral';
}

// ── 节拍回放 ─────────────────────────────────────────────────────────────
// 触发单个节拍：手势（含强度与注视覆盖）+ 可选表情 + 高亮胶囊
function fireBeat(beat, index, holdMs) {
  highlightLinkageBeat(index);
  if (beat.expression && beat.expression !== 'neutral') {
    // 节拍表情只做短暂停留，随后由计时器回 neutral（不触发清场，避免打断当前手势）
    applyExpressionFromReply(beat.expression, holdMs > 0 ? holdMs : 1800, beat.label);
  }
  if (beat.gesture) {
    stage.triggerGesture(beat.gesture, {
      intensity: beat.intensity,
      gazeX: beat.gazeX === null || beat.gazeX === undefined ? undefined : beat.gazeX,
      gazeY: beat.gazeY === null || beat.gazeY === undefined ? undefined : beat.gazeY
    });
  }
  setExpressionStatus('联动：' + (beat.label || '停顿'));
}

// 文本打字机：按舞台分时轴逐字展示回复，并在到达每个 beat.atIndex 时触发手势 / 表情 / 胶囊高亮。
// 口型变化仅由真实日语 TTS 语音播放（Web Audio 实时分析）驱动，文字输出阶段不再触发伪口型。
function startTyping(bodyEl, text, timeline, beats, onDone, holdMs) {
  stopTyping();
  const steps =
    Array.isArray(timeline) && timeline.length > 0
      ? timeline
      : buildSpeechTimeline(text, TYPE_INTERVAL_MS);
  const beatList = Array.isArray(beats) ? beats : [];
  const beatHoldMs = Number.isFinite(holdMs) && holdMs > 0 ? holdMs : 1800;
  if (steps.length === 0) {
    bodyEl.textContent = '';
    for (let b = 0; b < beatList.length; b++) fireBeat(beatList[b], b, beatHoldMs);
    if (typeof onDone === 'function') onDone();
    return;
  }
  typingActive = true;
  let i = 0;
  let beatIdx = 0;
  let rendered = '';
  const fireBeatsUpTo = (index) => {
    while (beatIdx < beatList.length && beatList[beatIdx].atIndex <= index) {
      fireBeat(beatList[beatIdx], beatIdx, beatHoldMs);
      beatIdx += 1;
    }
  };
  const stepFn = () => {
    if (!typingActive) return;
    if (i >= steps.length) {
      // 兜底：把尚未触发的节拍全部补完
      while (beatIdx < beatList.length) {
        fireBeat(beatList[beatIdx], beatIdx, beatHoldMs);
        beatIdx += 1;
      }
      stopTyping();
      if (typeof onDone === 'function') onDone();
      return;
    }
    fireBeatsUpTo(i);
    const step = steps[i];
    i += 1;
    rendered += step.char;
    bodyEl.textContent = rendered;
    scrollToBottom();
    typingTimer = setTimeout(stepFn, step.delayMs);
  };
  stepFn();
}

function resolveDuration(name, fromResponse) {
  if (Number.isFinite(fromResponse) && fromResponse > 0) return fromResponse;
  const def = PROTOCOL.expressions && PROTOCOL.expressions[name];
  if (def && Number.isFinite(def.duration_ms)) return def.duration_ms;
  return 0;
}

// 应用表情：立即生效；timer 到期回 neutral；新回复取消旧 timer
async function applyExpressionFromReply(name, durationMs, gestureLabel = '') {
  const expressionRequest = ++expressionSeq;
  stage.controller.scheduler.cancel();
  const valid = isValidExpression(name) ? name : 'neutral';
  const ms = resolveDuration(valid, durationMs);
  const label = EXPRESSION_LABELS[valid] || valid;

  if (valid === 'neutral') {
    stage.controller.reset();
  }
  currentExpression = valid;
  syncExpressionButtons();

  const result = await stage.applyExpression(valid);
  if (expressionRequest !== expressionSeq) return result;

  if (valid === 'neutral') {
    setExpressionStatus(
      gestureLabel ? '联动：' + label + ' · ' + gestureLabel : '表情：' + label + '（已清场）'
    );
  } else {
    stage.controller.scheduler.schedule(valid, ms, () => {
      applyExpressionFromReply('neutral', 0);
    });
    const prefix = gestureLabel ? '联动：' + label + ' · ' + gestureLabel : '表情：' + label;
    setExpressionStatus(prefix + '（' + ms + 'ms 后回到平静）');
  }

  if (!result.ok) {
    setExpressionStatus('表情：' + label + ' — ' + result.reason);
  }
  return result;
}

async function sendMessage() {
  const message = els.chatInput.value.trim();
  if (!message) {
    setChatError('请输入内容后再发送。');
    return;
  }
  if (message.length > 2000) {
    setChatError('消息超过 2000 字上限。');
    return;
  }
  if (inFlight) {
    // 重复发送禁用
    return;
  }
  if (modelUnavailable()) {
    // 本地模型仍在加载 / 云端主人电脑未连接或模型未就绪：如实提示，不发请求
    setChatStatus(modelUnavailableStatus());
    return;
  }

  setChatError('');
  stopTyping();
  stopUserTyping();
  stopTtsPlayback(); // 新一轮发送：停止上一条语音，避免串音
  els.chatInput.value = '';
  removeWelcome(); // 首条消息发出后欢迎卡自动移除
  setIdentityBarVisible(true); // 进入对话态：顶部展示身份快捷切换条
  setTurnSuggestionsVisible(true); // 展示递进轮次推荐对话条
  appendBubble('user', message);

  const seq = ++requestSeq;
  const requestIdentity = currentIdentity; // 发送前记住身份，等待期间若被切换则丢弃回复
  const abortController = new AbortController();
  inFlight = { controller: abortController, seq };
  setBusy(true);
  // LLM 推理可能耗时数秒：明确告知正在等待本地模型，而不是笼统的“请求中”
  setChatStatus(currentSource === 'llm' ? '等待本地模型回复中…' : '请求中…');

  let response;
  let data;
  // 等待 LLM 回复期间：轻点头回应 + 进入"思考"姿态（轻微歪头 + 向上/侧方一瞥）+ 三点指示气泡
  stage.triggerGesture('nod');
  stage.setThinking(true);
  showThinkingBubble();
  try {
    response = await fetch(import.meta.env.BASE_URL + 'api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, history, identity: requestIdentity }),
      signal: abortController.signal
    });
  } catch (err) {
    if (seq !== requestSeq) return; // 旧请求，已被新请求取代
    removeThinkingBubble();
    inFlight = null;
    setBusy(false);
    if (err && err.name === 'AbortError') {
      setChatStatus('已取消');
      return;
    }
    setChatError('请求失败：' + (err && err.message ? err.message : String(err)));
    setChatStatus('请求失败');
    return;
  } finally {
    // 只有仍是最新请求时才收掉"思考"姿态，避免旧请求的收尾关掉新请求的思考
    if (seq === requestSeq) stage.setThinking(false);
  }

  if (seq !== requestSeq || currentIdentity !== requestIdentity) return; // 旧回复丢弃

  if (!response.ok) {
    removeThinkingBubble();
    inFlight = null;
    setBusy(false);
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 200);
    } catch (err) {
      detail = '';
    }
    setChatError('HTTP ' + response.status + (detail ? '：' + detail : ''));
    setChatStatus('请求失败');
    return;
  }

  try {
    data = await response.json();
  } catch (err) {
    removeThinkingBubble();
    inFlight = null;
    setBusy(false);
    setChatError('响应解析失败：' + (err && err.message ? err.message : String(err)));
    setChatStatus('请求失败');
    return;
  }

  if (seq !== requestSeq || currentIdentity !== requestIdentity) return;

  removeThinkingBubble();

  const text = typeof data.text === 'string' ? data.text : '';
  const expression = typeof data.expression === 'string' ? data.expression : 'neutral';
  const durationMs = Number(data.expression_duration_ms);
  const source = typeof data.source === 'string' ? data.source : '未知';

  setSource(source);
  // 真实 LLM 回复成功即说明上游已就绪，清除启动时的“加载中 / 云端不可用”状态
  if (source === 'llm') {
    modelLoading = false;
    modelLoadingSince = 0;
    cloudModelUnavailable = false;
    upstreamState = 'ready';
    // 云端保持持续轮询（主人中途关停服务器支持仍能及时感知），本地则停止加载轮询
    if (deploymentMode !== 'cloud') {
      stopHealthRetry();
    }
    syncModelChip();
  }

  // history 只在成功一轮后追加，最多 12 条，并自动递进下一轮引导台词
  history.push({ role: 'user', content: message });
  history.push({ role: 'assistant', content: text });
  if (history.length > MAX_HISTORY) {
    history = history.slice(history.length - MAX_HISTORY);
  }
  selectedTurnOverride = null;
  renderTurnSuggestions();

  const perf = planDialoguePerformance({
    text,
    expression,
    actions: data.actions,
    durationMs,
    baseIntervalMs: TYPE_INTERVAL_MS,
    performance: data.performance
  });

  const bodyEl = appendBubble('assistant', '', { text, expression: perf.expression });
  // 无论语音开关与否都绑定可点击的「朗读」按钮（重播 / 手动触发）
  const bubbleRow = voiceRows.get(bodyEl) || null;
  if (bubbleRow && text.trim()) {
    bubbleRow.text = text;
    bubbleRow.expression = perf.expression;
    bubbleRow.row.classList.remove('is-hidden');
  }
  // 回复期间：情绪基调 + 呼吸节奏 + 舞台氛围；倾听态立即收起
  stopUserTyping();
  if (moodClearTimer !== null) {
    clearTimeout(moodClearTimer);
    moodClearTimer = null;
  }
  stage.setMood(perf.mood, perf.moodIntensity, perf.breathRate);
  setStageMood(perf.mood);
  renderLinkageTimeline(perf.beats, perf.endGestureLabel);
  await applyExpressionFromReply(perf.expression, perf.holdDurationMs, perf.gestureLabel);
  if (seq !== requestSeq || currentIdentity !== requestIdentity) return;
  inFlight = null;
  setBusy(false);
  startTyping(bodyEl, text, perf.timeline, perf.beats, () => {
    // 台词打完：执行收尾姿态（如 settle_sigh → 垂眸），随后情绪基调淡回 calm
    if (perf.endGesture) {
      highlightLinkageBeat(linkagePills.length - 1);
      stage.triggerGesture(perf.endGesture, { intensity: 0.6 });
      setExpressionStatus('联动：' + (perf.endGestureLabel || '落定'));
    } else {
      highlightLinkageBeat(linkagePills.length);
    }
    scheduleMoodClear(MOOD_CLEAR_DELAY_MS);
  }, perf.holdDurationMs);
  // 语音开关开启且语音服务就绪：与打字机并行合成日语语音，并驱动 Live2D 实时口型
  // （语音未开放 / 未就绪时不自动请求；气泡里的 🔊 按钮仍可手动点击尝试）
  if (bubbleRow && voiceEnabled && ttsReady && text.trim()) {
    requestAndPlayTts({ text, expression: perf.expression, bubbleRow, seq });
  }
  setChatStatus('已回复（' + (source === 'demo' ? 'DEMO' : source === 'llm' ? 'LLM' : source) + '）');
}

function cancelRequest() {
  stopTtsPlayback(); // 取消时一并停止语音（可能没有进行中的请求但仍在播放）
  if (!inFlight) return;
  requestSeq += 1;
  inFlight.controller.abort();
  inFlight = null;
  setBusy(false);
  stopTyping();
  stopUserTyping();
  clearMoodNow();
  resetLinkageTimeline();
  removeThinkingBubble();
  setChatStatus('已取消');
}

// 清空对话：保留当前身份，重置历史、停止打字、回到当前身份的开始界面
function clearChat() {
  cancelRequest();
  stopTyping();
  stopUserTyping();
  stopTtsPlayback();
  revokeTtsCache(); // 气泡已全部移除：释放缓存的语音 blob
  clearMoodNow();
  resetLinkageTimeline();
  removeThinkingBubble();
  history = [];
  selectedTurnOverride = null;
  els.chatInput.value = '';
  els.chatLog.textContent = '';
  setIdentityBarVisible(false);
  setTurnSuggestionsVisible(false);
  syncChatInputPlaceholder();
  renderWelcome();
  setChatError('');
  applyExpressionFromReply('neutral', 0);
  refreshIdleStatus();
}

function bindEvents() {
  els.chatForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    sendMessage();
  });

  // ── 用户打字实时联动：倾听微姿态 + 克制的句意微反应 ─────────────────────
  els.chatInput.addEventListener('input', handleUserTyping);
  els.chatInput.addEventListener('focus', handleUserTyping);
  els.chatInput.addEventListener('blur', () => {
    stopUserTyping();
  });

  els.cancelBtn.addEventListener('click', () => {
    cancelRequest();
  });

  if (els.remoteSupportBtn) {
    els.remoteSupportBtn.addEventListener('click', () => {
      toggleRemoteSupport();
    });
  }

  if (els.remoteVoiceBtn) {
    els.remoteVoiceBtn.addEventListener('click', () => {
      toggleRemoteVoice();
    });
  }

  if (els.voiceToggleBtn) {
    els.voiceToggleBtn.addEventListener('click', () => {
      setVoiceEnabled(!voiceEnabled);
    });
  }

  if (els.clearChatBtn) {
    els.clearChatBtn.addEventListener('click', () => {
      clearChat();
    });
  }

  els.resetExpressionBtn.addEventListener('click', () => {
    applyExpressionFromReply('neutral', 0);
  });

  els.exprButtons.forEach((btn) => {
    const name = btn.getAttribute('data-expression');
    const hint = EXPRESSION_HINTS[name];
    if (hint) btn.title = hint;
    btn.addEventListener('click', () => {
      if (!isValidExpression(name)) return;
      const def = PROTOCOL.expressions && PROTOCOL.expressions[name];
      applyExpressionFromReply(name, def ? Number(def.duration_ms) : 0);
    });
  });

  // ── 标题栏动作：视线跟随 / 视角 / 口型面板 ────────────────────────────────
  if (els.pointerTrackBtn) {
    els.pointerTrackBtn.addEventListener('click', () => {
      pointerTracking = !pointerTracking;
      stage.setPointerTracking(pointerTracking);
      syncPointerTrackButton();
      setChatStatus(pointerTracking ? '视线跟随：开' : '视线跟随：关');
    });
  }

  els.artModeBtn.addEventListener('click',switchArt);
  if (els.viewModeBtn) {
    els.viewModeBtn.addEventListener('click', () => {
      const next = stage.viewMode === 'fullbody' ? 'halfbody' : 'fullbody';
      stage.setViewMode(next);
      syncViewModeButton();
      setChatStatus(stage.viewMode === 'fullbody' ? '视角：全身' : '视角：半身');
    });
  }

  // ── 口型 / TTS 试控面板（默认收起）──────────────────────────────────────
  if (els.lipPanelBtn) {
    els.lipPanelBtn.addEventListener('click', () => {
      setLipPanelOpen(!lipPanelOpen);
    });
  }
  if (els.lipPanelClose) {
    els.lipPanelClose.addEventListener('click', () => setLipPanelOpen(false));
  }
  els.lipVisemeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      applyViseme(btn.getAttribute('data-viseme'));
    });
  });
  for (const slider of [els.lipOpen, els.lipForm, els.lipWidth]) {
    if (slider) slider.addEventListener('input', applyLipSliders);
  }
  if (els.lipAudioFile) els.lipAudioFile.addEventListener('change', handleLipAudioFile);
  if (els.lipDemoBtn) els.lipDemoBtn.addEventListener('click', playVisemeDemo);
  if (els.lipAutoBtn) els.lipAutoBtn.addEventListener('click', restoreAutoLip);

  // Esc 收起面板
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && lipPanelOpen) setLipPanelOpen(false);
  });

  els.fullscreenBtn.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen();
      return;
    }
    const req = document.documentElement.requestFullscreen;
    if (typeof req === 'function') {
      Promise.resolve(req.call(document.documentElement)).catch((err) => {
        setChatError('全屏失败：' + (err && err.message ? err.message : String(err)));
      });
    } else {
      setChatError('当前环境不支持全屏。');
    }
  });

  document.addEventListener('fullscreenchange', () => {
    stage.resize();
  });

  // 页面隐藏时嘴部回 0
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopTyping();
    }
  });

  window.addEventListener('pagehide', () => {
    stopHealthRetry(); // 清理轮询定时器
    stopTtsPoll();
    stopRemoteSupportPoll();
    stopRemoteVoicePoll();
    cancelRequest();
    stopTyping();
    stopUserTyping();
    clearMoodNow();
    stage.dispose();
  });

  // 离开页面前同样清理全部轮询定时器，避免残留探测
  window.addEventListener('beforeunload', () => {
    stopHealthRetry();
    stopTtsPoll();
    stopRemoteSupportPoll();
    stopRemoteVoicePoll();
  });
}

// 运行时错误文本提示
window.addEventListener('error', (ev) => {
  const msg = ev && ev.message ? ev.message : '未知运行时错误';
  setChatError('运行时错误：' + msg);
});

window.addEventListener('unhandledrejection', (ev) => {
  const reason = ev && ev.reason;
  const msg = reason && reason.message ? reason.message : String(reason || '未知错误');
  setChatError('运行时错误：' + msg);
});

if (els.referenceImg) {
  els.referenceImg.addEventListener('error', () => {
    setChatError('魔法少女立绘加载失败。');
  });
}

bindEvents();
syncArtButton();
syncPointerTrackButton();
syncVoiceToggleButton();
syncExpressionButtons();
syncLipSliderOutputs();
setLipPanelOpen(false);
resetLinkageTimeline();
syncChatInputPlaceholder();
renderIdentityBar(); // 预渲染但保持隐藏（is-hidden），进入对话态才展示
renderWelcome();
stage.init().then((ok) => {
  syncArtButton();
  stageReadyText = ok ? '就绪（模型已就绪）' : '就绪（静态预览，聊天可用）';
  refreshIdleStatus();
  syncViewModeButton();
  // 布局稳定后再校正一次画布尺寸，保证角色居中、头顶与肩部完整
  requestAnimationFrame(() => stage.resize());
});
// 健康检查与舞台初始化并行，互不阻塞
syncHealth();
// 语音服务状态探测：轻量异步，仅用于按钮提示与状态胶囊
syncTtsStatus();
// 本地桌面端服务器模型支持按钮状态同步（公网服务器自动隐藏）
syncRemoteSupport();
// 本地桌面端服务器语音按钮状态同步（公网服务器自动隐藏）
syncRemoteVoice();
// 身份目录与舞台初始化并行；失败静默保留本地兜底
loadIdentities();

// 供人工调试 / 外部 TTS 模块接入：暴露标准口型与视角控制入口
window.__coolHomura = {
  stage,
  // ── 口型控制（外部 TTS 一行接入）──
  setLipSync(spec) {
    stage.setLipSync(spec);
  },
  setViseme(name) {
    return stage.setViseme(name);
  },
  clearLipSync() {
    stage.clearLipSync();
  },
  attachAudioElement(audioEl) {
    return stage.attachAudioElement(audioEl);
  },
  attachMediaStream(stream) {
    return stage.attachMediaStream(stream);
  },
  detachAudio() {
    stage.detachAudio();
  },
  playVisemeDemo() {
    return stage.playVisemeDemo();
  },
  // ── 日语 TTS 语音 ──
  setVoiceEnabled(enabled) {
    return setVoiceEnabled(enabled);
  },
  isVoiceEnabled() {
    return voiceEnabled;
  },
  speakText(text, expression) {
    speakText(text, expression);
  },
  // ── 视角 / 表情 / 画风 / QA 控制 ──
  async setArt(name) {
    const ok = await stage.setArt(name);
    syncArtButton();
    syncViewModeButton();
    return ok;
  },
  get art() {
    return stage.art;
  },
  setPoseOverride(override) {
    return stage.setPoseOverride(override);
  },
  clearPoseOverride() {
    stage.clearPoseOverride();
  },
  stepAnimation(dtSec) {
    return stage.stepAnimation(dtSec);
  },
  setCameraZoom(zoom) {
    stage.setCameraZoom(zoom);
  },
  getRigMetrics() {
    return stage.getRigMetrics();
  },
  setViewMode(mode) {
    const resolved = stage.setViewMode(mode);
    syncViewModeButton();
    return resolved;
  },
  applyExpression(name) {
    return stage.applyExpression(name);
  },
  get expressionNames() {
    return EXPRESSION_NAMES.slice();
  },
  get gestureNames() {
    return GESTURE_NAMES.slice();
  },
  get visemeNames() {
    return Object.keys(VISEME_PRESETS);
  },
  get visemePresets() {
    return VISEME_PRESETS;
  },
  get viewMode() {
    return stage.viewMode;
  },
  get currentIdentity() {
    return currentIdentity;
  }
};
