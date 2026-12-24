import { speechShape } from './speech_shape.js';
import { duskParts, duskShader, projectDusk, duskLayout } from './dusk.js';
import { createMagicalRig, buildMagicalLayers, magicalLayout, easeMagicalEntrance } from './magical_rig.js';
// stage.js — Live2D 舞台：动态加载 Cubism Core、动态 import pixi-live2d-display/cubism4、
// 模型加载/超时/失败降级为静态预览、容器 resize、参数写入（仅使用锁定版本的内部 API）。
import * as PIXI from 'pixi.js';
import {
  createController,
  computeEyeOpen,
  isValidExpression
} from './controller.js';
import { createRigEngine, installRigHook, TUNING as RIG_TUNING } from './rig_engine.js';
import {
  FULLBODY_TUNING,
  createMeshGrid,
  computeFullbodyHipMotion,
  deformLegsMesh,
  deformSkirtMesh,
  deformHandMesh,
  deformHairBackLowerMesh,
  deformTorsoFullMesh,
  deformArmFullMesh,
  deformHairBackFullMesh
} from './fullbody_mesh.js';

const CORE_URL = import.meta.env.BASE_URL + 'vendor/live2dcubismcore.min.js';
const MAGICAL_ONLY = true; // Both desktop and web use only the two magical rigs.
const CORE_TIMEOUT_MS = 8000;
const MODEL_TIMEOUT_MS = 15000;
const POINTER_THROTTLE_MS = 50;

// 全身混合舞台：分件清单（由 WorkBuddy 产出；缺失时优雅回退半身，绝不报错降级）
const FULLBODY_RIG_URL = import.meta.env.BASE_URL + 'assets/live2d/Cool_Homura/fullbody/fullbody_rig.json';
const MAGICAL_ARTS = {
  magical: import.meta.env.BASE_URL + 'assets/live2d/Cool_Homura/magical/',
  magical_flip: import.meta.env.BASE_URL + 'assets/live2d/Cool_Homura/magical_flip/'
};
function isMagicalArt(name) {
  return Object.prototype.hasOwnProperty.call(MAGICAL_ARTS, name);
}
const FULLBODY_TIMEOUT_MS = 6000;
const MAGICAL_SPEC_TIMEOUT_MS = 12000;
const MAGICAL_TEXTURE_TIMEOUT_MS = 25000;
const MAGICAL_TEXTURE_CONCURRENCY = 8;

// 全身分件的网格密度（SimplePlane 的 verticesX / verticesY = 分段数 + 1）
const FULLBODY_MESH_SEGS = {
  legs: { segsX: 10, segsY: 24 },
  skirt: { segsX: 14, segsY: 12 },
  hand_l: { segsX: 8, segsY: 16 },
  hand_r: { segsX: 8, segsY: 16 },
  hairback_lower: { segsX: 12, segsY: 12 },
  // 统一全身模型（fullbody_rig.json v2）
  hairback_full: { segsX: 14, segsY: 22 },
  torso_full: { segsX: 12, segsY: 18 },
  arm_r_full: { segsX: 10, segsY: 24 },
  arm_l_full: { segsX: 10, segsY: 24 }
};

// 统一全身模型默认接管的 .moc3 部件（rig.hide_moc3_drawables 缺省时使用）
const DEFAULT_UNIFIED_HIDE = [
  'HairBack_C',
  'HairBack_L',
  'HairBack_R',
  'Torso',
  'ShoulderArm_L',
  'ShoulderArm_R'
];

const LOCKED = {
  pixi: '6.5.10',
  live2dDisplay: '0.4.0'
};

const PROTOCOL =
  typeof __PROTOCOL__ !== 'undefined' && __PROTOCOL__
    ? __PROTOCOL__
    : {
        model_url: '/assets/live2d/Cool_Homura/Cool_Homura.model3.json',
        expressions: {}
      };

function assertInternal(condition, message) {
  if (!condition) {
    throw new Error('内部 API 断言失败（仅支持锁定版本）：' + message);
  }
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(label + ' 超时（' + ms + 'ms）'));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

// 动态加载 Cubism Core（不使用 CDN、不捆绑伪文件）
function loadCubismCore(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (window.Live2DCubismCore) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Cubism Core 加载超时（' + timeoutMs + 'ms）：' + url));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
    }

    script.src = url;
    script.async = true;
    script.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (window.Live2DCubismCore) {
        resolve();
      } else {
        reject(new Error('Cubism Core 脚本已加载但未暴露 Live2DCubismCore：' + url));
      }
    };
    script.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Cubism Core 加载失败（文件缺失或被拒绝）：' + url));
    };
    document.head.appendChild(script);
  });
}

export function createStage(options) {
  const opts = options || {};
  const host = opts.host;
  const canvas = opts.canvas;
  const referenceImg = opts.referenceImg;
  let tuckInk;
  function getTuckInk(PIXI) {
    if (tuckInk) return tuckInk;
    const art = host.querySelector('#tuck-ink');
    if (!art || !window.Path2D) return null;
    const canvas = document.createElement('canvas');
    canvas.width = 112;
    canvas.height = 208;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.translate(-424, -116);
    for (const path of art.querySelectorAll('path')) {
      ctx.globalAlpha = Number(path.getAttribute('opacity'));
      ctx.fillStyle = path.getAttribute('fill');
      ctx.fill(new Path2D(path.getAttribute('d')));
    }
    tuckInk = PIXI.Texture.from(canvas);
    return tuckInk;
  }
  const statusEl = opts.statusEl;
  const controller = createController();

  let app = null;
  let model = null;
  let internalModel = null;
  let coreModel = null;
  let resizeObserver = null;
  let onWindowResize = null;
  let onPointerMove = null;
  let onPointerLeave = null;
  let onCanvasClick = null;
  let pointerThrottleTimer = null;
  let lastPointerEvent = null;
  let disposed = false;
  let mode = 'static'; // 'static' | 'live2d'
  let ready = false;
  let expressionSerial = 0;
  let expressionQueue = Promise.resolve();

  // ── 全身混合舞台 ───────────────────────────────────────────────────────────
  // rigContainer：根舞台容器（承担全身/半身缩放居中 + 双脚着地的 legs）；
  // upperBodyContainer：以腰中 (1024, 2048) 为枢轴的整体上半身+腰裙+袖手+下发容器，
  // 骑在双腿髋顶之上，使鼠标跟随与重心转移自脚踝→膝→髋→裙→上身→手臂浑然一体。
  let rigContainer = null;
  let artMode = 'magical_flip';
  let magicalRig = null;
  let magicalLastSec = null;
  let entranceStartSec = 0;
  let standaloneTickerFn = null;
  let poseOverride = null;
  let cameraZoom = null;
  let classicRig = null;
  const artCache = new Map();
  let changingArt = false;
  let upperBodyContainer = null;
  let fullbodyRig = null; // 解析后的 fullbody_rig.json
  let fullbodyLayers = []; // { id, group, sprite, base:{x,y}, pivot:{x,y}, width, height }
  let fullbodyAvailable = false;
  // 统一全身模型（rig.unified === true）：6 张全尺寸分件取代 .moc3 的半身部件，
  // 半身视角只是同一个模型的镜头上半裁切 —— 绝不再隐藏任何分件。
  let unifiedFullbody = false;
  let viewMode = 'halfbody'; // 'fullbody' | 'halfbody'
  let viewModeListeners = [];
  // 半身构图：.moc3 自身 bounds；全身构图：bounds ∪ 全身画布
  let halfbodyBounds = null;
  let fullbodyBounds = null;

  // ── Web Audio 实时 TTS 驱动 ───────────────────────────────────────────────
  let audioCtx = null;
  let analyser = null;
  let audioSource = null;
  let audioData = null;
  let audioFreq = null;
  let audioAttached = false;
  let audioKind = ''; // 'element' | 'stream' | ''
  let audioElement = null;
  let audioStream = null;

  // 层级网格形变 + 次级物理引擎（零依赖，见 rig_engine.js）
  const rigEngine = createRigEngine();

  function setStatus(text, isError) {
    if (!statusEl) return;
    statusEl.textContent = text;
    if (isError) {
      statusEl.classList.add('is-error');
    } else {
      statusEl.classList.remove('is-error');
    }
  }

  function showStatic(reason) {
    mode = 'static';
    ready = false;
    if (canvas) canvas.classList.add('is-hidden');
    if (referenceImg) referenceImg.classList.remove('is-hidden');
    setStatus('静态预览 / 模型未就绪：' + reason, true);
    if (typeof opts.onMode === 'function') opts.onMode('static', reason);
  }

  // 视角模式：'fullbody' 完整展示头顶到鞋底；'halfbody' 还原原半身特写构图。
  function setViewMode(next) {
    const want = next === 'halfbody' ? 'halfbody' : 'fullbody';
    // 没有全身分件时强制回退半身（绝不出现"下半身是空的全身构图"）
    const resolved = want === 'fullbody' && fullbodyAvailable ? 'fullbody' : 'halfbody';
    if (resolved === viewMode) return viewMode;
    viewMode = resolved;
    computeScale(true);
    for (let i = 0; i < viewModeListeners.length; i++) {
      try {
        viewModeListeners[i](viewMode);
      } catch (err) {
        /* 监听器异常不影响舞台 */
      }
    }
    return viewMode;
  }

  function onViewModeChange(fn) {
    if (typeof fn !== 'function') return () => {};
    viewModeListeners.push(fn);
    return () => {
      const i = viewModeListeners.indexOf(fn);
      if (i > -1) viewModeListeners.splice(i, 1);
    };
  }

  // 视角切换过渡：220ms 缓动插值 scale 与 pivot，消除全身 ↔ 半身的瞬切跳变。
  const VIEW_TWEEN_MS = 220;
  let viewTween = null; // { rafId, from, to }

  function cancelViewTween() {
    if (!viewTween) return;
    if (typeof cancelAnimationFrame === 'function') {
      try {
        cancelAnimationFrame(viewTween.rafId);
      } catch (err) {
        /* 忽略销毁期错误 */
      }
    }
    viewTween = null;
  }

  // 用原始 bounds（未缩放）重算 scale，保证头顶与肩部完整可见
  function computeLayout() {
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    const padX = 0.94;
    const padY = 0.96;
    let bounds;
    if (viewMode === 'fullbody' && fullbodyBounds) {
      bounds = fullbodyBounds;
    } else if (unifiedFullbody) {
      // 统一全身模型：半身 = 同一个模型的镜头上半裁切（画面边缘自然截断，
      // 绝不存在 y=2048 的模型切割缝）
      const c = (fullbodyRig && fullbodyRig.canvas) || {};
      const cw = Number(c.fullbody_width) > 0 ? Number(c.fullbody_width) : 2048;
      const ch = Number(c.halfbody_view_height) > 0 ? Number(c.halfbody_view_height) : 2180;
      bounds = { x: 0, y: 0, width: cw, height: ch };
    } else {
      bounds = halfbodyBounds;
    }
    // In portrait windows crop the outer hair before zooming out past the waist.
    const portrait = unifiedFullbody && viewMode === 'halfbody';
    if (isMagicalArt(artMode) && magicalRig) {
      return magicalLayout(w, h, portrait, magicalRig.spec, cameraZoom);
    }
    if (artMode === 'dusk') return duskLayout(w,h,portrait);
    const fitWidth = portrait ? Math.min(bounds.width,1580) : bounds.width;
    return {
      scale: Math.min((w * padX) / fitWidth, (h * padY) / bounds.height),
      pivotX: bounds.x + bounds.width / 2,
      pivotY: bounds.y + bounds.height / 2 + (portrait ? Math.min(185, Math.max(0, (h * fitWidth / (w * padX) - bounds.height) / 2)) : 0),
      posX: w / 2,
      posY: h / 2
    };
  }

  // model 与所有分件精灵 / 腮红层都挂在 rigContainer 下且各自保持单位变换，
  // 因此只需给 rigContainer 施加缩放与居中：全部分件自动与 .moc3 严丝合缝。
  function applyLayout(layout) {
    rigContainer.scale.set(layout.scale, layout.scale);
    rigContainer.pivot.set(layout.pivotX, layout.pivotY);
    rigContainer.position.set(layout.posX, layout.posY);
    syncFullbodyLayers();
  }

  // animate=true（仅视角切换）走 220ms 缓动；初始化与 resize 立即到位。
  function computeScale(animate) {
    if ((!model && !magicalRig) || (!halfbodyBounds && !fullbodyBounds) || !host || !rigContainer) return;
    cancelViewTween();
    const target = computeLayout();
    const from = {
      scale: rigContainer.scale.x,
      pivotX: rigContainer.pivot.x,
      pivotY: rigContainer.pivot.y,
      posX: rigContainer.position.x,
      posY: rigContainer.position.y
    };
    const canTween =
      animate === true &&
      typeof requestAnimationFrame === 'function' &&
      from.scale > 0 &&
      Number.isFinite(from.pivotX) &&
      Number.isFinite(from.pivotY) &&
      Number.isFinite(from.posX) &&
      Number.isFinite(from.posY);
    if (!canTween) {
      applyLayout(target);
      return;
    }
    const startMs =
      typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const mix = (a, b, e) => a + (b - a) * e;
    const step = (nowMs) => {
      if (!viewTween) return;
      const t = Math.min(1, Math.max(0, (nowMs - startMs) / VIEW_TWEEN_MS));
      if (t >= 1) {
        viewTween = null;
        applyLayout(target);
        return;
      }
      // easeInOutCubic：起止平缓、中段略快
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      applyLayout({
        scale: mix(from.scale, target.scale, e),
        pivotX: mix(from.pivotX, target.pivotX, e),
        pivotY: mix(from.pivotY, target.pivotY, e),
        posX: mix(from.posX, target.posX, e),
        posY: mix(from.posY, target.posY, e)
      });
      viewTween.rafId = requestAnimationFrame(step);
    };
    viewTween = { rafId: 0, from, to: target };
    viewTween.rafId = requestAnimationFrame(step);
  }

  // ── 全身混合舞台：加载 fullbody_rig.json + 挂载 5 个下身分件精灵 ─────────────
  // 任何失败都优雅回退半身：绝不抛错、绝不降级为静态预览。
  async function loadFullbodyRig() {
    try {
      const res = await withTimeout(
        fetch(FULLBODY_RIG_URL, { cache: 'no-cache' }),
        FULLBODY_TIMEOUT_MS,
        '全身分件清单加载'
      );
      if (!res || !res.ok) return null;
      const json = await res.json();
      if (!json || typeof json !== 'object' || !Array.isArray(json.layers)) return null;
      return json;
    } catch (err) {
      // 文件暂不存在 / 网络失败 / JSON 非法 → 静默回退半身
      return null;
    }
  }

  // 把 2048 宽全身画布像素坐标映射到 model 的本地坐标系。
  // model 的本地单位 = 画布像素（originalWidth × originalHeight），因此 1:1 映射。
  // 挂载 5 个下身分件精灵。贴图是异步加载的：必须等每张贴图真正就绪后才计入
  // mounted，否则一张加载失败的 PNG 会让"全身视角"显示成空的下半身。
  // Build the inactive set off-screen. Swap only after every part is ready,
  // retaining the live controller, audio analyser, conversation and camera.
  async function loadMagicalSpec(artName) {
    const baseUrl = MAGICAL_ARTS[artName];
    if (!baseUrl) return null;
    try {
      const url = baseUrl + 'rig_spec.json?t=' + Date.now();
      const res = await withTimeout(
        fetch(url, { cache: 'no-store' }),
        MAGICAL_SPEC_TIMEOUT_MS,
        '魔法少女分件清单加载'
      );
      if (!res || !res.ok) return null;
      const json = await res.json();
      if (!json || typeof json !== 'object' || !Array.isArray(json.layers)) return null;
      return json;
    } catch (err) {
      return null;
    }
  }

  async function setArt(name) {
    if (disposed || changingArt || !isMagicalArt(name)) return false;
    changingArt = true;
    try {
      if (!artCache.has(name)) {
        let rig = classicRig;
        let nextMagical = null;
        if (isMagicalArt(name)) {
          const ids = coreModel?._model?.drawables?.ids || (MAGICAL_ONLY ? [] : null);
          if (!ids) return false;
          const rawSpec = await loadMagicalSpec(name);
          if (disposed || !rawSpec) return false;
          nextMagical = createMagicalRig(rawSpec);
          const defs = nextMagical.spec.layers;
          if (!defs.length) return false;
          const baseUrl = MAGICAL_ARTS[name];
          const rev = nextMagical.spec.assetRev || String(nextMagical.spec.version || '');
          const revQuery = rev ? '?v=' + encodeURIComponent(rev) : '';
          const texturesById = new Map();
          const loadBatch = async (items, retryTag) => {
            let cursor = 0;
            const workerCount = Math.min(MAGICAL_TEXTURE_CONCURRENCY, items.length);
            const workers = Array.from({ length: workerCount }, async () => {
              while (!disposed) {
                const idx = cursor++;
                if (idx >= items.length) break;
                const def = items[idx];
                const q = retryTag ? (revQuery ? revQuery + '&r=' + retryTag : '?r=' + retryTag) : revQuery;
                const tex = await loadTexture(baseUrl + def.file + q, MAGICAL_TEXTURE_TIMEOUT_MS);
                if (tex && tex.valid) {
                  texturesById.set(def.id, tex);
                }
              }
            });
            await Promise.all(workers);
          };
          // Reuse the already displayed authoring plate for detail on moving layers.
          const plateReady = loadTexture(baseUrl+'preview_full.png',4500);
          await loadBatch(defs, 0);
          const plate=await plateReady;
          const {width, height} = nextMagical.spec.canvas;
          if (plate?.valid && plate.width === width && plate.height === height) {
            texturesById.set('originalPlate', plate);
            if (!disposed && width === 1200 && height === 1800) {
              texturesById.set('tuckInk', getTuckInk(PIXI));
            }
          }
          if (disposed) return false;
          // Retry any missing textures once before giving up, so slow public links never render partial layers
          const missing = defs.filter((def) => !texturesById.has(def.id));
          if (missing.length > 0) {
            await loadBatch(missing, 1);
            if (disposed) return false;
          }
          if (defs.some(def => !texturesById.has(def.id))) return false;
          const builtLayers = buildMagicalLayers(PIXI, nextMagical.spec, texturesById);
          if (!builtLayers.length) return false;
          rig = {
            unified: true,
            canvas: {
              fullbody_width: nextMagical.spec.canvas.width,
              fullbody_height: nextMagical.spec.canvas.height
            },
            layers: builtLayers,
            hide_moc3_drawables: Array.from(ids)
          };
        } else if (name === 'dusk') {
          const ids = coreModel?._model?.drawables?.ids;
          if (!rig.unified || !ids) return false;
          // Keep single-atlas studio comparisons readable. The production rig
          // registers its body and high-resolution expression plate together.
          const tex = duskParts.assets
            ? await Promise.all(duskParts.assets.map(file=>loadTexture(import.meta.env.BASE_URL + 'assets/live2d/Cool_Homura/' + file)))
            : await loadTexture(import.meta.env.BASE_URL + 'assets/live2d/Cool_Homura/dusk-v2.png');
          if (disposed || !(Array.isArray(tex) ? tex.every(t=>t?.valid) : tex?.valid)) return false;
          rig = {...classicRig,layers:duskParts(tex),hide_moc3_drawables:Array.from(ids)};
        }
        const layers = [];
        if (!await mountFullbodyLayers(rig,layers) || disposed) return false;
        artCache.set(name,{rig,layers,magical:nextMagical});
      }
      const next = artCache.get(name);
      for (const layer of fullbodyLayers) layer.display.visible = false;
      artMode = name;
      magicalRig = next.magical || null;
      magicalLastSec = null;
      entranceStartSec = controller.state.elapsedSec;
      if (magicalRig && poseOverride) {
        magicalRig.setPoseOverride(poseOverride);
      }
      fullbodyLayers = next.layers;
      fullbodyRig = next.rig;
      unifiedFullbody = fullbodyRig.unified === true;
      const c = fullbodyRig.canvas || {};
      fullbodyBounds = unifiedFullbody
        ? {x:0,y:0,width:Number(c.fullbody_width)||2048,height:Number(c.fullbody_height)||4253}
        : computeFullbodyBounds(fullbodyRig);
      fullbodyAvailable = Boolean(fullbodyBounds);
      const hidden = fullbodyRig.hide_moc3_drawables;
      if (coreModel) {
        rigEngine.setHiddenDrawables(unifiedFullbody ? (hidden?.length ? hidden : DEFAULT_UNIFIED_HIDE) : null);
      }
      if (ready) {
        computeScale(false);
        if (app) app.render();
      }
      return true;
    } catch (error) {
      console.warn('[stage] 立绘加载失败',error);
      return false;
    } finally {
      changingArt = false;
    }
  }

  async function mountFullbodyLayers(rig, target) {
    if (!rigContainer || !rig || !Array.isArray(rig.layers) || rig.layers.length === 0) {
      return false;
    }
    const layers = rig.layers.filter(
      (l) => l && typeof l.id === 'string' && (l.texture || typeof l.file === 'string')
    );
    if (layers.length === 0) return false;

    // 按 z_order 升序插入（均为负值 → 自然置于 .moc3 之后）
    layers.sort((a, b) => (Number(a.z_order) || 0) - (Number(b.z_order) || 0));

    let mounted = 0;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      try {
        const url = import.meta.env.BASE_URL + 'assets/live2d/Cool_Homura/fullbody/' + layer.file;
        const texture = layer.texture || await loadTexture(url);
        // 贴图加载失败 → 跳过该分件（不计入 mounted）
        if (disposed) return false;
        if (!texture || !texture.valid) continue;
        const w = Number(layer.width) > 0 ? Number(layer.width) : 1;
        const h = Number(layer.height) > 0 ? Number(layer.height) : 1;
        const x = Number.isFinite(Number(layer.x)) ? Number(layer.x) : 0;
        const y = Number.isFinite(Number(layer.y)) ? Number(layer.y) : 0;
        const group = String(layer.group || layer.id);
        let px = Number.isFinite(Number(layer.pivot_x)) ? Number(layer.pivot_x) : 0;
        let py = Number.isFinite(Number(layer.pivot_y)) ? Number(layer.pivot_y) : 0;
        // 双手分件把锚点上移至袖口接缝（y=1960，位于 .moc3 ShoulderArm_R/L 内），
        // 这样每一帧都能直接焊接到手臂网格形变终点，永不脱节或僵直。
        if (group === 'hand_r' || group === 'hand_l') {
          px = group === 'hand_r' ? Math.round(x + w * 0.56) : Math.round(x + w * 0.44);
          py = 1960;
        }

        // 袖口（手腕）枢轴：v2 统一手臂与 v1 分件手共用同一套手腕拖尾
        let cuffX = px;
        if (group === 'arm_r_full') cuffX = Math.round(x + w * 0.56);
        else if (group === 'arm_l_full') cuffX = Math.round(x + w * 0.44);
        if (Number.isFinite(Number(layer.cuff_x))) cuffX = Number(layer.cuff_x);
        const cuffY = Number.isFinite(Number(layer.cuff_y))
          ? Number(layer.cuff_y)
          : FULLBODY_TUNING.handCuffY;

        // 优先用 SimplePlane 网格（逐顶点形变）；PIXI 版本不含 mesh-extras 时优雅回退 Sprite
        const segs = layer.segments || FULLBODY_MESH_SEGS[group] || (layer.texture && {segsX:24,segsY:27});
        let display = null;
        let grid = null;
        let meshOut = null;
        let texScale = { x: 1, y: 1 };
        const box = { x, y, w, h };
        if (segs && typeof PIXI.SimplePlane === 'function') {
          try {
            const plane = layer.shader
              ? new PIXI.Mesh(new PIXI.PlaneGeometry(texture.width,texture.height,segs.segsX+1,segs.segsY+1),layer.shader)
              : group === 'duskHead'
                ? new PIXI.Mesh(new PIXI.PlaneGeometry(texture.width,texture.height,segs.segsX+1,segs.segsY+1),duskShader(texture))
                : new PIXI.SimplePlane(texture, segs.segsX + 1, segs.segsY + 1);
            // PlaneGeometry 的本地坐标跨度 = 贴图尺寸；缩放到 layer 声明的宽高即与 .moc3 1:1
            const tw = texture.width > 0 ? texture.width : w;
            const th = texture.height > 0 ? texture.height : h;
            texScale = { x: w / tw, y: h / th };
            plane.position.set(x, y);
            plane.scale.set(texScale.x, texScale.y);
            display = plane;
            grid = createMeshGrid(box, segs.segsX, segs.segsY);
            meshOut = new Float32Array(grid.vertexCount * 2);
          } catch (err) {
            display = null;
            grid = null;
          }
        }
        if (!display && (group.startsWith('dusk') || group === 'magical')) throw Error('Mesh unavailable for ' + group);
        if (!display) {
          const sprite = new PIXI.Sprite(texture);
          sprite.anchor.set((px - x) / w, (py - y) / h);
          sprite.position.set(px, py);
          sprite.width = w;
          sprite.height = h;
          display = sprite;
          texScale = { x: sprite.scale.x, y: sprite.scale.y };
        }

        display.zIndex = Number(layer.z_order) || 0;
        display.name = 'fullbody:' + layer.id;
        // legs 挂在 rigContainer 底部（双脚稳立地面做整体重心偏移），
        // 其余腰/袖/后发下段均随 .moc3 同挂在 upperBodyContainer 内共享移动髋部。
        const hostContainer = group === 'legs' || !upperBodyContainer ? rigContainer : upperBodyContainer;
        display.visible = false;
        hostContainer.addChild(display);
        target.push({
          id: layer.id,
          role: layer.role || group,
          depth: Number.isFinite(Number(layer.depth)) ? Number(layer.depth) : 0,
          group,
          display,
          isMesh: grid !== null,
          grid,
          meshOut,
          texScale,
          base: { x: px, y: py },
          pivot: { x: px, y: py },
          cuff: { x: cuffX, y: cuffY },
          box,
          baseScale: { x: texScale.x, y: texScale.y },
          texture
        });
        mounted += 1;
      } catch (err) {
        // 单个分件失败不影响其余分件
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[stage] 全身分件挂载失败：' + layer.id, err);
        }
      }
    }
    if (mounted !== layers.length) {
      // 全部失败：清掉可能残留的半成品精灵
      for (let i = 0; i < target.length; i++) {
        try {
          target[i].display.destroy();
        } catch (err) {
          /* 忽略 */
        }
      }
      target.length = 0;
      return false;
    }
    if (upperBodyContainer && upperBodyContainer.sortableChildren) upperBodyContainer.sortChildren();
    if (rigContainer.sortableChildren) rigContainer.sortChildren();
    return true;
  }

  // 等待 PIXI 贴图真正加载完成（失败 / 超时返回 null，绝不抛错）
  function loadTexture(url, timeoutMs = FULLBODY_TIMEOUT_MS) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (tex) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(tex);
      };
      const timer = setTimeout(() => finish(null), timeoutMs);
      try {
        const texture = PIXI.Texture.from(url);
        if (texture.valid) {
          finish(texture);
          return;
        }
        const base = texture.baseTexture;
        base.once('loaded', () => finish(texture.valid ? texture : null));
        base.once('error', () => finish(null));
      } catch (err) {
        finish(null);
      }
    });
  }

  // 计算全身包围盒（.moc3 bounds ∪ 全身画布），用于 fullbody 视角的缩放与居中
  function computeFullbodyBounds(rig) {
    if (!halfbodyBounds) return null;
    const canvas = (rig && rig.canvas) || {};
    const height = Number(canvas.fullbody_height);
    const width = Number(canvas.fullbody_width);
    let minX = halfbodyBounds.x;
    let maxX = halfbodyBounds.x + halfbodyBounds.width;
    let minY = halfbodyBounds.y;
    let maxY = halfbodyBounds.y + halfbodyBounds.height;
    if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
      // 全身画布与半身画布 1:1 对齐（y = 0..2048），只需扩展下边界
      maxY = Math.max(maxY, minY + height);
      maxX = Math.max(maxX, minX + width);
    }
    for (let i = 0; i < fullbodyLayers.length; i++) {
      const box = fullbodyLayers[i].box;
      minX = Math.min(minX, box.x);
      maxX = Math.max(maxX, box.x + box.w);
      minY = Math.min(minY, box.y);
      maxY = Math.max(maxY, box.y + box.h);
    }
    if (!(maxX > minX) || !(maxY > minY)) return null;
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  // 把 fullbody_mesh.js 输出的画布坐标写进 PIXI.SimplePlane 的本地顶点缓冲并通知 GPU 更新
  function uploadMeshVertices(layer, canvasVerts) {
    const plane = layer.display;
    const geom = plane && plane.geometry;
    if (!geom || typeof geom.getBuffer !== 'function') return;
    const buf = geom.getBuffer('aVertexPosition');
    if (!buf || !buf.data) return;
    const data = buf.data;
    const ox = layer.box.x;
    const oy = layer.box.y;
    const invSx = layer.texScale.x > 1e-6 ? 1 / layer.texScale.x : 1;
    const invSy = layer.texScale.y > 1e-6 ? 1 / layer.texScale.y : 1;
    const len = Math.min(data.length, canvasVerts.length);
    for (let k = 0; k < len; k += 2) {
      data[k] = (canvasVerts[k] - ox) * invSx;
      data[k + 1] = (canvasVerts[k + 1] - oy) * invSy;
    }
    buf.update();
  }

  // 逐帧：全身整体站姿联动（双脚着地 → 柔顺网格腿部 S 形重心与膝盖让位 → 髋部弹簧平动/侧倾 →
  // 裙摆/袖手/下段后发逐顶点与 .moc3 焊接 + 二阶拖尾波动）；
  // 半身视角下复位 upperBodyContainer 并隐藏下身分件，杜绝任何露边。
  const _hipMotion = {
    hipShiftX: 0,
    hipShiftY: 0,
    hipRoll: 0,
    kneeFlex: 0,
    contrapposto: 0,
    hipVelocity: 0,
    legHeight: 2124.3
  };

  function syncFullbodyLayers() {
    if (!model && !(isMagicalArt(artMode) && magicalRig)) return;
    // 统一全身模型：半身视角只是镜头上半裁切，6 张分件永远可见并照常形变
    const showFullbody =
      (viewMode === 'fullbody' || unifiedFullbody) && fullbodyLayers.length > 0;
    const WAIST_X = 1024;
    const WAIST_Y = 2048;

    if (!showFullbody) {
      if (upperBodyContainer) {
        upperBodyContainer.position.set(WAIST_X, WAIST_Y);
        upperBodyContainer.rotation = 0;
        upperBodyContainer.scale.set(1, 1);
      }
      for (let i = 0; i < fullbodyLayers.length; i++) {
        fullbodyLayers[i].display.visible = false;
      }
      return;
    }

    const params = rigEngine.params;
    const springs = rigEngine.springs;
    if (isMagicalArt(artMode) && magicalRig) {
      if (upperBodyContainer) {
        upperBodyContainer.position.set(WAIST_X, WAIST_Y);
        upperBodyContainer.rotation = 0;
        upperBodyContainer.scale.set(1, 1);
      }
      const nowSec = controller.state.elapsedSec;
      const dtSec = magicalLastSec === null ? 1 / 60 : Math.max(0, Math.min(0.05, nowSec - magicalLastSec));
      magicalLastSec = nowSec;
      const ctrlParams = controller.params(nowSec);
      const eyeOpen = computeEyeOpen(ctrlParams.blinkOpen, ctrlParams.eyeOpenFactor);
      const mergedParams = model
        ? Object.assign({}, params, { ParamMouthWidth: ctrlParams.ParamMouthWidth })
        : Object.assign({}, ctrlParams, { ParamEyeLOpen: eyeOpen, ParamEyeROpen: eyeOpen });
      const ambient = !poseOverride && !model && !controller.state.gesture &&
        controller.state.expression === 'neutral';
      const input = ambient ? easeMagicalEntrance(mergedParams, nowSec - entranceStartSec) : mergedParams;
      magicalRig.update(input, controller.state, dtSec);
      for (let i = 0; i < fullbodyLayers.length; i++) {
        const layer = fullbodyLayers[i];
        layer.display.visible = true;
        magicalRig.deformLayer(layer, layer.meshOut);
        magicalRig.syncLayerShader(layer);
        uploadMeshVertices(layer, layer.meshOut);
      }
      return;
    }
    if (artMode === 'dusk') {
      upperBodyContainer.position.set(WAIST_X, WAIST_Y);
      upperBodyContainer.rotation = 0;
      const width = controller.params(controller.state.elapsedSec).ParamMouthWidth;
      for (const layer of fullbodyLayers) {
        layer.display.visible = true;
        projectDusk(layer,rigEngine,controller.state,width);
        uploadMeshVertices(layer,layer.meshOut);
      }
      return;
    }
    const breath = params.ParamBreath || 0;
    const bx = (params.ParamBodyAngleX || 0) / 10;
    const bodyYaw = (params.ParamBodyAngleX || 0) * (Math.PI / 180);
    const bodyRoll = (params.ParamBodyAngleZ || 0) * (Math.PI / 180);

    // 1) 双脚着地的全身重心转移（通过 hipSpring 二阶滞后，方向与上身完全同号协调）
    let soleY = 4172.3;
    for (let i = 0; i < fullbodyLayers.length; i++) {
      if (fullbodyLayers[i].group === 'legs') {
        soleY = fullbodyLayers[i].base.y;
        break;
      }
    }
    const hip = computeFullbodyHipMotion(params, springs, soleY, WAIST_Y, _hipMotion);

    if (upperBodyContainer) {
      upperBodyContainer.position.set(WAIST_X + hip.hipShiftX, WAIST_Y + hip.hipShiftY);
      upperBodyContainer.rotation = hip.hipRoll;
      upperBodyContainer.scale.set(1, 1);
    }

    const canProject =
      rigEngine.calibrated &&
      typeof rigEngine.projectBackHairPoint === 'function' &&
      typeof rigEngine.projectBodyPoint === 'function' &&
      typeof rigEngine.projectArmPoint === 'function';

    const m0 = { x: 0, y: 0 };
    const m1 = { x: 0, y: 0 };
    const p0 = { x: 0, y: 0 };
    const p1 = { x: 0, y: 0 };
    const c0 = { x: 0, y: 0 };
    const c1 = { x: 0, y: 0 };

    const projectBodyCanvas = canProject
      ? (cx, cy, out) => {
          canvasToModel(cx, cy, m0);
          rigEngine.projectBodyPoint(m0.x, m0.y, p0);
          return modelToCanvas(p0.x, p0.y, out);
        }
      : null;

    const projectArmCanvas = canProject
      ? (side, cx, cy, out) => {
          canvasToModel(cx, cy, m0);
          rigEngine.projectArmPoint(side, m0.x, m0.y, p0);
          return modelToCanvas(p0.x, p0.y, out);
        }
      : null;

    const projectBackHairCanvas = canProject
      ? (cx, cy, out) => {
          canvasToModel(cx, cy, m0);
          rigEngine.projectBackHairPoint(m0.x, m0.y, p0);
          return modelToCanvas(p0.x, p0.y, out);
        }
      : null;

    const skSpring = springs.skirtSpring;
    const hbSpring = springs.hairBackSpring;

    for (let i = 0; i < fullbodyLayers.length; i++) {
      const layer = fullbodyLayers[i];
      const d = layer.display;
      d.visible = true;

      if (layer.isMesh && layer.grid && layer.meshOut) {
        switch (layer.group) {
          case 'legs': {
            deformLegsMesh(
              layer.grid,
              {
                hipShiftX: hip.hipShiftX,
                hipShiftY: hip.hipShiftY,
                hipRoll: hip.hipRoll,
                kneeFlex: hip.kneeFlex,
                contrapposto: hip.contrapposto,
                bodyYaw,
                waistX: WAIST_X,
                waistY: WAIST_Y,
                soleY,
                centerX: WAIST_X
              },
              layer.meshOut
            );
            uploadMeshVertices(layer, layer.meshOut);
            break;
          }
          case 'skirt': {
            const skX = skSpring ? skSpring.x : 0;
            const skV = skSpring ? skSpring.v : 0;
            const skPhase = skSpring ? skSpring.wavePhase : 0;
            const skMotion = Math.min(
              1,
              Math.abs(skX) * FULLBODY_TUNING.skirtMotionX +
                Math.abs(skV) * FULLBODY_TUNING.skirtMotionV
            );
            // PIXI Y 向下：重力垂坠（skX）与惯性滞后（-bodyRoll）同向叠加，绝不相消
            const skirtSwing = skX * 6.0 - bodyRoll * 0.22;
            deformSkirtMesh(
              layer.grid,
              {
                skirtSwing,
                skirtVel: skV,
                wavePhase: skPhase,
                motion: skMotion,
                breath,
                bodyYaw,
                waistX: WAIST_X,
                waistY: WAIST_Y
              },
              projectBodyCanvas,
              layer.meshOut
            );
            uploadMeshVertices(layer, layer.meshOut);
            break;
          }
          case 'hand_r':
          case 'hand_l':
          case 'arm_r_full':
          case 'arm_l_full': {
            const side =
              layer.group === 'hand_l' || layer.group === 'arm_l_full' ? 1 : -1;
            const armSp = side >= 0 ? springs.armSpringL : springs.armSpringR;
            const wrSp = side >= 0 ? springs.wristSpringL : springs.wristSpringR;
            const ax = armSp ? armSp.x : 0;
            const av = armSp ? armSp.v : 0;
            const wx = wrSp ? wrSp.x : ax;
            const wristSwing = (wx - ax) * 9.2 * FULLBODY_TUNING.handWristLagGain;
            const armSwing = -av * FULLBODY_TUNING.handArmVelGain;
            const hMotion = Math.min(
              1,
              Math.abs(ax) * FULLBODY_TUNING.handMotionX +
                Math.abs(av) * FULLBODY_TUNING.handMotionV
            );
            const handState = {
              wristSwing,
              armSwing,
              motion: hMotion,
              breath,
              cuffX: layer.cuff ? layer.cuff.x : layer.base.x,
              cuffY: layer.cuff ? layer.cuff.y : FULLBODY_TUNING.handCuffY
            };
            if (layer.group === 'arm_r_full' || layer.group === 'arm_l_full') {
              deformArmFullMesh(layer.grid, side, handState, projectArmCanvas, layer.meshOut);
            } else {
              deformHandMesh(layer.grid, side, handState, projectArmCanvas, layer.meshOut);
            }
            uploadMeshVertices(layer, layer.meshOut);
            break;
          }
          case 'hairback_lower':
          case 'hairback_full': {
            const hbx = hbSpring ? hbSpring.x : 0;
            const hbv = hbSpring ? hbSpring.v : 0;
            const hbPhase = hbSpring ? hbSpring.wavePhase : 0;
            const hbMotion = Math.min(
              1,
              Math.abs(hbx) * FULLBODY_TUNING.hairMotionX +
                Math.abs(hbv) * FULLBODY_TUNING.hairMotionV
            );
            const whip = Math.max(
              -FULLBODY_TUNING.hairWhip,
              Math.min(FULLBODY_TUNING.hairWhip, -hbv * FULLBODY_TUNING.hairWhipGain)
            );
            const hairState = {
              wavePhase: hbPhase,
              motion: hbMotion,
              whip,
              seamY: WAIST_Y
            };
            if (layer.group === 'hairback_full') {
              deformHairBackFullMesh(layer.grid, hairState, projectBackHairCanvas, layer.meshOut);
            } else {
              deformHairBackLowerMesh(layer.grid, hairState, projectBackHairCanvas, layer.meshOut);
            }
            uploadMeshVertices(layer, layer.meshOut);
            break;
          }
          case 'torso_full': {
            deformTorsoFullMesh(
              layer.grid,
              {
                breath,
                tipSwing: skSpring ? skSpring.x * 2.4 : 0,
                waistX: WAIST_X,
                waistY: WAIST_Y
              },
              projectBodyCanvas,
              layer.meshOut
            );
            uploadMeshVertices(layer, layer.meshOut);
            break;
          }
          default:
            break;
        }
        continue;
      }

      // 回退路径：无 PIXI.SimplePlane 时使用刚性精灵（保持优雅降级）
      let px = layer.base.x;
      let py = layer.base.y;
      let rot = 0;
      let skewX = 0;
      let sx = 1;
      let sy = 1;

      switch (layer.group) {
        case 'hairback_lower':
        case 'hairback_full': {
          if (canProject) {
            canvasToModel(layer.base.x, layer.base.y, m0);
            canvasToModel(layer.base.x, layer.base.y - 140, m1);
            rigEngine.projectBackHairPoint(m0.x, m0.y, p0);
            rigEngine.projectBackHairPoint(m1.x, m1.y, p1);
            modelToCanvas(p0.x, p0.y, c0);
            modelToCanvas(p1.x, p1.y, c1);
            px = c0.x;
            py = c0.y;
            rot = Math.atan2(-(c0.x - c1.x), c0.y - c1.y);
          }
          break;
        }
        case 'skirt': {
          const sk = skSpring ? skSpring.x : 0;
          if (canProject) {
            canvasToModel(layer.base.x, layer.base.y, m0);
            canvasToModel(layer.base.x, layer.base.y - 140, m1);
            rigEngine.projectBodyPoint(m0.x, m0.y, p0);
            rigEngine.projectBodyPoint(m1.x, m1.y, p1);
            modelToCanvas(p0.x, p0.y, c0);
            modelToCanvas(p1.x, p1.y, c1);
            px = c0.x;
            py = c0.y;
            const bodyTanRot = Math.atan2(-(c0.x - c1.x), c0.y - c1.y);
            rot = bodyTanRot * 0.85 - sk * 5.2;
          } else {
            rot = -bodyRoll * 0.65 - sk * 5.2;
          }
          skewX = Math.max(-0.14, Math.min(0.14, -sk * 3.4 - bx * 0.035));
          sx = Math.cos(bodyYaw * 0.65);
          sy = 1 + breath * 0.008;
          break;
        }
        case 'torso_full': {
          if (canProject) {
            canvasToModel(layer.base.x, layer.base.y, m0);
            canvasToModel(layer.base.x, layer.base.y - 140, m1);
            rigEngine.projectBodyPoint(m0.x, m0.y, p0);
            rigEngine.projectBodyPoint(m1.x, m1.y, p1);
            modelToCanvas(p0.x, p0.y, c0);
            modelToCanvas(p1.x, p1.y, c1);
            px = c0.x;
            py = c0.y;
            rot = Math.atan2(-(c0.x - c1.x), c0.y - c1.y);
          }
          sx = Math.cos(bodyYaw * 0.65);
          sy = 1 + breath * 0.008;
          break;
        }
        case 'hand_r':
        case 'hand_l':
        case 'arm_r_full':
        case 'arm_l_full': {
          const side =
            layer.group === 'hand_l' || layer.group === 'arm_l_full' ? 1 : -1;
          const arm = side >= 0 ? springs.armSpringL : springs.armSpringR;
          const armSp = arm ? arm.x : 0;
          if (canProject) {
            canvasToModel(layer.base.x, layer.base.y, m0);
            canvasToModel(layer.base.x, layer.base.y - 160, m1);
            rigEngine.projectArmPoint(side, m0.x, m0.y, p0);
            rigEngine.projectArmPoint(side, m1.x, m1.y, p1);
            modelToCanvas(p0.x, p0.y, c0);
            modelToCanvas(p1.x, p1.y, c1);
            px = c0.x;
            py = c0.y;
            rot = Math.atan2(-(c0.x - c1.x), c0.y - c1.y) - armSp * 1.6;
          } else {
            rot = -bodyRoll * 0.7 - armSp * 4;
          }
          sx = Math.cos(bodyYaw * 0.55);
          break;
        }
        case 'legs': {
          const legSkewX = Math.asin(Math.max(-0.18, Math.min(0.18, -hip.hipShiftX / hip.legHeight)));
          px = layer.base.x;
          py = layer.base.y;
          rot = 0;
          skewX = legSkewX;
          sx = 1 - Math.abs(bx) * 0.025;
          sy = Math.max(0.94, Math.min(1.06, (hip.legHeight - hip.hipShiftY) / hip.legHeight));
          break;
        }
        default:
          break;
      }
      d.position.set(px, py);
      d.rotation = rot;
      d.skew.set(skewX, 0);
      d.scale.set(layer.baseScale.x * sx, layer.baseScale.y * sy);
    }
  }

  // 坐标换算：rig_engine 的模型单位 ↔ 2048 画布像素（与 .moc3 本地坐标 1:1）
  function canvasToModel(cx, cy, out) {
    const o = out || { x: 0, y: 0 };
    const ppu = internalModel && Number.isFinite(internalModel.pixelsPerUnit)
      ? internalModel.pixelsPerUnit
      : 2048;
    const w = internalModel && Number.isFinite(internalModel.originalWidth)
      ? internalModel.originalWidth
      : 2048;
    const h = internalModel && Number.isFinite(internalModel.originalHeight)
      ? internalModel.originalHeight
      : 2048;
    o.x = (cx - w / 2) / ppu;
    o.y = (h / 2 - cy) / ppu;
    return o;
  }

  function modelToCanvas(x, y, out) {
    const o = out || { x: 0, y: 0 };
    const ppu = internalModel && Number.isFinite(internalModel.pixelsPerUnit)
      ? internalModel.pixelsPerUnit
      : 2048;
    const w = internalModel && Number.isFinite(internalModel.originalWidth)
      ? internalModel.originalWidth
      : 2048;
    const h = internalModel && Number.isFinite(internalModel.originalHeight)
      ? internalModel.originalHeight
      : 2048;
    o.x = x * ppu + w / 2;
    // 模型 Y 轴向上，画布 Y 轴向下
    o.y = -y * ppu + h / 2;
    return o;
  }

  // ── Web Audio API 实时 TTS 驱动（零外部依赖）────────────────────────────────
  const mediaElementSources = typeof WeakMap === 'function' ? new WeakMap() : null;

  function ensureAudioContext() {
    if (audioCtx) return audioCtx;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (typeof Ctor !== 'function') return null;
    audioCtx = new Ctor();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0;
    audioData = new Float32Array(analyser.fftSize);
    audioFreq = new Float32Array(analyser.frequencyBinCount);
    return audioCtx;
  }

  function disconnectAudioSource() {
    if (audioSource) {
      try {
        audioSource.disconnect();
      } catch (err) {
        /* 忽略已断开 */
      }
      audioSource = null;
    }
  }

  // 接入 <audio> 元素：TTS 播放即可自动精准对口型（同一元素可安全反复挂载）
  function attachAudioElement(audioEl) {
    const ctx = ensureAudioContext();
    if (!ctx || !audioEl) return false;
    detachAudio();
    try {
      let src = mediaElementSources ? mediaElementSources.get(audioEl) : null;
      if (!src) {
        src = ctx.createMediaElementSource(audioEl);
        if (mediaElementSources) mediaElementSources.set(audioEl, src);
      }
      audioSource = src;
      audioSource.connect(analyser);
      analyser.connect(ctx.destination);
      audioElement = audioEl;
      audioKind = 'element';
      audioAttached = true;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        Promise.resolve(ctx.resume()).catch(() => {});
      }
      return true;
    } catch (err) {
      audioSource = null;
      audioAttached = false;
      audioKind = '';
      return false;
    }
  }

  // 接入 MediaStream（WebRTC / 麦克风 / 实时 TTS 流）
  function attachMediaStream(stream) {
    const ctx = ensureAudioContext();
    if (!ctx || !stream) return false;
    detachAudio();
    try {
      audioSource = ctx.createMediaStreamSource(stream);
      audioSource.connect(analyser);
      audioStream = stream;
      audioKind = 'stream';
      audioAttached = true;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        Promise.resolve(ctx.resume()).catch(() => {});
      }
      return true;
    } catch (err) {
      audioSource = null;
      audioAttached = false;
      audioKind = '';
      return false;
    }
  }

  function detachAudio() {
    disconnectAudioSource();
    audioAttached = false;
    audioKind = '';
    audioElement = null;
    audioStream = null;
    controller.clearLipSync();
  }

  function updateAudioLipSync() {
    if (!audioAttached || !analyser || !audioData || !audioFreq) return;
    analyser.getFloatTimeDomainData(audioData);
    analyser.getFloatFrequencyData(audioFreq);
    controller.setLipSync(speechShape(audioData, audioFreq, audioCtx.sampleRate));
  }

  // 内置 2 秒纯 Web Audio 合成的 A-I-U-E-O 连续元音演示（无需用户准备音频文件）
  function playVisemeDemo() {
    const ctx = ensureAudioContext();
    if (!ctx) return false;
    detachAudio();
    try {
      const duration = 2;
      const sr = ctx.sampleRate;
      const buffer = ctx.createBuffer(1, Math.floor(sr * duration), sr);
      const data = buffer.getChannelData(0);
      // 每个元音 0.4s：基频 + 两个共振峰（formant）近似
      const VISEMES = [
        { f0: 210, f1: 800, f2: 1200 }, // A
        { f0: 230, f1: 300, f2: 2300 }, // I
        { f0: 200, f1: 350, f2: 800 }, // U
        { f0: 220, f1: 500, f2: 1900 }, // E
        { f0: 205, f1: 500, f2: 900 } // O
      ];
      const seg = duration / VISEMES.length;
      for (let i = 0; i < data.length; i++) {
        const t = i / sr;
        const vi = Math.min(VISEMES.length - 1, Math.floor(t / seg));
        const v = VISEMES[vi];
        const local = t - vi * seg;
        // 段首 30ms 淡入、段尾 60ms 淡出，避免爆音
        const env =
          Math.min(1, local / 0.03) * Math.min(1, (seg - local) / 0.06);
        const glottal = Math.sin(2 * Math.PI * v.f0 * t);
        const f1 = Math.sin(2 * Math.PI * v.f1 * t) * 0.5;
        const f2 = Math.sin(2 * Math.PI * v.f2 * t) * 0.28;
        data[i] = (glottal * 0.5 + f1 + f2) * env * 0.32;
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(analyser);
      analyser.connect(ctx.destination);
      audioSource = src;
      audioKind = 'element';
      audioAttached = true;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        Promise.resolve(ctx.resume()).catch(() => {});
      }
      src.onended = () => {
        if (audioSource === src) detachAudio();
      };
      src.start();
      return true;
    } catch (err) {
      return false;
    }
  }

  function resize() {
    if (disposed || !app || !host) return;
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
    app.renderer.resolution = dpr;
    app.renderer.resize(w, h);
    computeScale();
  }

  // 覆盖库自带 updateNaturalMovements：原实现呼吸会造成过大头摆，必须替换而不是叠加。
  // 该方法在 physics.evaluate 之前被调用，因此这里写入的头/上身/眼球/呼吸输入会先于物理生效。
  function customUpdateNaturalMovements(dt, now) {
    if (disposed || !coreModel) return;
    const dtMs = Number.isFinite(dt) ? Math.max(0, Math.min(100, dt)) : 16.7;
    const tSec = controller.state.elapsedSec + dtMs / 1000;
    const params = controller.update(dtMs, tSec);
    const duskScale = artMode === 'dusk';
    coreModel.setParameterValueById('ParamBreath', duskScale ? .5 + (params.ParamBreath-.5)*.65 : params.ParamBreath);
    coreModel.setParameterValueById('ParamAngleX', params.ParamAngleX);
    coreModel.setParameterValueById('ParamAngleY', params.ParamAngleY);
    coreModel.setParameterValueById('ParamAngleZ', params.ParamAngleZ);
    coreModel.setParameterValueById('ParamBodyAngleX', params.ParamBodyAngleX * (duskScale ? 0.4 : 1));
    coreModel.setParameterValueById('ParamBodyAngleY', params.ParamBodyAngleY * (duskScale ? 0.55 : 1));
    coreModel.setParameterValueById('ParamBodyAngleZ', params.ParamBodyAngleZ * (duskScale ? 0.32 : 1));
    coreModel.setParameterValueById('ParamEyeBallX', params.ParamEyeBallX);
    coreModel.setParameterValueById('ParamEyeBallY', params.ParamEyeBallY);
    coreModel.setParameterValueById('ParamMouthForm', params.ParamMouthForm);
    // 口型宽窄：当前 .moc3 无此原生参数，走 rig_engine 的显式覆盖入口
    rigEngine.setMouthWidth(params.ParamMouthWidth);
    // 头发弹簧外激励（甩发）：rig_engine 的后发 / 两鬓二阶弹簧读取这些参数
    coreModel.setParameterValueById('ParamHairBack', params.ParamHairBack);
    coreModel.setParameterValueById('ParamHairSide', params.ParamHairSide);
    coreModel.setParameterValueById('ParamHairFront', params.ParamHairFront);

    // 全身混合舞台：Web Audio 口型驱动（下身分件已挂接至 rigEngine 逐帧零延迟后回调）
    updateAudioLipSync();
  }

  // beforeModelUpdate 只处理眼睑与嘴；头/上身/眼球/呼吸已在上面写入。
  // 眼睑 = 库 autoBlink 的原始值 × 控制器自主眨眼 × 表情系数（闭眼永远保留）。
  function onBeforeModelUpdate() {
    if (disposed || !coreModel) return;
    const params = controller.params(controller.state.elapsedSec);
    const factor = params.eyeOpenFactor;
    const blink = params.blinkOpen;

    const left = coreModel.getParameterValueById('ParamEyeLOpen');
    const right = coreModel.getParameterValueById('ParamEyeROpen');
    coreModel.setParameterValueById('ParamEyeLOpen', computeEyeOpen(left * blink, factor));
    coreModel.setParameterValueById('ParamEyeROpen', computeEyeOpen(right * blink, factor));
    coreModel.setParameterValueById('ParamMouthOpenY', params.ParamMouthOpenY);
  }

  // ── 指针视线跟随 ───────────────────────────────────────────────────────────
  // 以舞台容器中心为原点归一化到 [-1, 1]（ny = -1 为画面上方）。
  function normalizePointer(ev) {
    if (!host || !ev || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return null;
    const rect = host.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const nx = ((ev.clientX - rect.left) / w) * 2 - 1;
    const ny = ((ev.clientY - rect.top) / h) * 2 - 1;
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
    return {
      nx: Math.min(1, Math.max(-1, nx)),
      ny: Math.min(1, Math.max(-1, ny))
    };
  }

  function applyPointerEvent(ev) {
    const n = normalizePointer(ev);
    if (!n) return;
    controller.setPointer(n.nx, n.ny, true);
  }

  function bindPointerEvents() {
    if (disposed || onPointerMove) return;
    let lastApplyMs = -Infinity;

    onPointerMove = (ev) => {
      if (disposed) return;
      lastPointerEvent = ev;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now - lastApplyMs >= POINTER_THROTTLE_MS) {
        lastApplyMs = now;
        applyPointerEvent(ev);
        return;
      }
      // 节流尾部：保证指针停下时最后一次位置不会丢
      if (pointerThrottleTimer === null) {
        pointerThrottleTimer = setTimeout(() => {
          pointerThrottleTimer = null;
          if (disposed || !lastPointerEvent) return;
          lastApplyMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
          applyPointerEvent(lastPointerEvent);
        }, POINTER_THROTTLE_MS);
      }
    };

    onPointerLeave = () => {
      lastPointerEvent = null;
      controller.setPointer(0, 0, false);
    };

    onCanvasClick = () => {
      if (disposed) return;
      // 说话时点一下 → 侧目；否则轻点头
      controller.triggerGesture(controller.state.typing ? 'glance' : 'nod');
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerleave', onPointerLeave, { passive: true });
    document.addEventListener('pointerleave', onPointerLeave, { passive: true });
    if (canvas) canvas.addEventListener('click', onCanvasClick);
  }

  function unbindPointerEvents() {
    if (pointerThrottleTimer !== null) {
      clearTimeout(pointerThrottleTimer);
      pointerThrottleTimer = null;
    }
    lastPointerEvent = null;
    if (onPointerMove) {
      window.removeEventListener('pointermove', onPointerMove);
      onPointerMove = null;
    }
    if (onPointerLeave) {
      window.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('pointerleave', onPointerLeave);
      onPointerLeave = null;
    }
    if (onCanvasClick) {
      if (canvas) canvas.removeEventListener('click', onCanvasClick);
      onCanvasClick = null;
    }
  }

  async function initStandaloneMagical() {
    setStatus('正在加载魔法少女立绘…', false);
    try {
      if (PIXI.VERSION !== LOCKED.pixi) {
        throw new Error('pixi.js 版本不匹配，期望 ' + LOCKED.pixi + '，实际 ' + PIXI.VERSION);
      }
      const w = Math.max(1, host.clientWidth);
      const h = Math.max(1, host.clientHeight);
      app = new PIXI.Application({
        view: canvas,
        width: w,
        height: h,
        backgroundAlpha: 0,
        antialias: true,
        resolution: Math.min(Math.max(window.devicePixelRatio || 1, 2), 3),
        autoDensity: true
      });
      if (disposed) return false;

      rigContainer = new PIXI.Container();
      rigContainer.name = 'cool-homura-rig';
      rigContainer.sortableChildren = true;
      upperBodyContainer = new PIXI.Container();
      upperBodyContainer.name = 'cool-homura-upper';
      upperBodyContainer.sortableChildren = true;
      upperBodyContainer.zIndex = 0;
      upperBodyContainer.pivot.set(1024, 2048);
      upperBodyContainer.position.set(1024, 2048);
      rigContainer.addChild(upperBodyContainer);

      let mounted = await setArt('magical_flip');
      if (!mounted && !disposed) {
        mounted = await setArt('magical');
      }
      if (disposed) return false;
      if (!mounted) throw new Error('魔法少女动态立绘加载失败，保留全身预览');

      viewMode = 'fullbody';
      if (typeof opts.onViewMode === 'function') opts.onViewMode(viewMode);

      standaloneTickerFn = () => {
        if (disposed || !magicalRig) return;
        const dtMs = Math.max(0, Math.min(100, (app && app.ticker ? app.ticker.deltaMS : 16.7) || 16.7));
        const tSec = controller.state.elapsedSec + dtMs / 1000;
        updateAudioLipSync();
        controller.update(dtMs, tSec);
        syncFullbodyLayers();
      };
      app.ticker.add(standaloneTickerFn);

      resize();
      onWindowResize = () => resize();
      window.addEventListener('resize', onWindowResize);
      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => resize());
        resizeObserver.observe(host);
      }

      bindPointerEvents();

      app.stage.addChild(rigContainer);
      syncFullbodyLayers();
      app.render();
      mode = 'live2d';
      ready = true;
      if (canvas) canvas.classList.remove('is-hidden');
      if (referenceImg) referenceImg.classList.add('is-hidden');
      setStatus('模型已就绪（Live2D 渲染 · 魔法少女全身模型）', false);
      if (typeof opts.onMode === 'function') opts.onMode('live2d', '');
      return true;
    } catch (err) {
      teardownRuntime();
      showStatic(err && err.message ? err.message : String(err));
      return false;
    }
  }

  async function init() {
    if (MAGICAL_ONLY) {
      return initStandaloneMagical();
    }
    setStatus('正在加载 Cubism Core…', false);

    try {
      if (PIXI.VERSION !== LOCKED.pixi) {
        throw new Error('pixi.js 版本不匹配，期望 ' + LOCKED.pixi + '，实际 ' + PIXI.VERSION);
      }
      await loadCubismCore(CORE_URL, CORE_TIMEOUT_MS);
      if (disposed) return false;
    } catch (err) {
      showStatic(err && err.message ? err.message : String(err));
      return false;
    }

    let Live2DModel;
    try {
      window.PIXI = PIXI;
      const mod = await import('pixi-live2d-display/cubism4');
      Live2DModel = mod.Live2DModel;
      assertInternal(typeof Live2DModel === 'function', 'pixi-live2d-display/cubism4 未导出 Live2DModel');
      assertInternal(
        typeof Live2DModel.registerTicker === 'function',
        'Live2DModel.registerTicker 缺失'
      );
      Live2DModel.registerTicker(PIXI.Ticker);
      if (disposed) return false;
    } catch (err) {
      showStatic('live2d-display 初始化失败：' + (err && err.message ? err.message : String(err)));
      return false;
    }

    setStatus('正在加载模型…', false);

    try {
      const w = Math.max(1, host.clientWidth);
      const h = Math.max(1, host.clientHeight);
      app = new PIXI.Application({
        view: canvas,
        width: w,
        height: h,
        backgroundAlpha: 0,
        antialias: true,
        resolution: Math.min(Math.max(window.devicePixelRatio || 1, 2), 3),
        autoDensity: true
      });

      // autoInteract:false —— 不做指针驱动；不叠加随机 motion，避免双驱动
      let acceptingModel = true;
      const pendingModel = Live2DModel.from(PROTOCOL.model_url.replace(/^\//, import.meta.env.BASE_URL), { autoInteract: false });
      pendingModel.then((loaded) => {
        if (!acceptingModel || disposed) loaded.destroy();
      }, () => {});
      try {
        model = await withTimeout(pendingModel, MODEL_TIMEOUT_MS, '模型加载');
      } finally {
        acceptingModel = false;
      }
      if (disposed) return false;

      internalModel = model.internalModel;
      assertInternal(internalModel && typeof internalModel === 'object', 'model.internalModel 缺失');
      coreModel = internalModel.coreModel;
      assertInternal(coreModel && typeof coreModel === 'object', 'internalModel.coreModel 缺失');
      assertInternal(
        typeof coreModel.setParameterValueById === 'function' &&
          typeof coreModel.getParameterValueById === 'function',
        'coreModel.get/setParameterValueById 缺失'
      );

      // Core renderOrders 只读兼容兜底：部分 Core 暴露 getRenderOrders() 而没有 drawables.renderOrders，
      // 这里仅做只读转发；若原本已有 drawables.renderOrders（如 Cubism 4 Core）则不做任何改动。
      const nativeModel = coreModel._model;
      if (
        nativeModel?.drawables &&
        !nativeModel.drawables.renderOrders &&
        typeof nativeModel.getRenderOrders === 'function'
      ) {
        Object.defineProperty(nativeModel.drawables, 'renderOrders', {
          configurable: true,
          get() {
            return nativeModel.getRenderOrders();
          }
        });
      }
      assertInternal(
        typeof internalModel.updateNaturalMovements === 'function',
        'internalModel.updateNaturalMovements 缺失'
      );
      assertInternal(
        typeof internalModel.on === 'function' && typeof internalModel.off === 'function',
        'internalModel 事件接口 on/off 缺失'
      );
      assertInternal(
        typeof model.expression === 'function',
        'model.expression 缺失'
      );

      // 关闭随机 motion（仅本锁定版本的内部方法）
      const motionManager = internalModel.motionManager;
      if (motionManager) {
        assertInternal(
          typeof motionManager.startRandomMotion === 'function',
          'motionManager.startRandomMotion 缺失'
        );
        motionManager.startRandomMotion = () => Promise.resolve(false);
        if (typeof motionManager.stopAllMotions === 'function') {
          motionManager.stopAllMotions();
        }
      }

      // 层级网格形变 + 次级物理：包装 coreModel.update，在其后改写顶点。
      // 必须在首帧之前完成标定（抓取"全参数回默认值"的静止姿态）。
      assertInternal(
        typeof coreModel.update === 'function',
        'coreModel.update 缺失'
      );
      const nativeDrawables = coreModel._model && coreModel._model.drawables;
      if (installRigHook(internalModel, rigEngine, syncFullbodyLayers)) {
        // 传入 drawables 容器本身：此刻全部参数仍在默认值，直接快照即为静止姿态
        if (nativeDrawables) {
          rigEngine.calibrate(nativeDrawables);
        } else {
          rigEngine.calibrate(coreModel);
        }
      } else if (typeof console !== 'undefined' && console.warn) {
        // 挂接失败不降级为静态预览：模型仍按原生参数渲染，只是失去自定义形变
        console.warn('[stage] installRigHook 未能挂接，rig_engine 未启用');
      }

      // 取未缩放的原始 bounds
      model.scale.set(1, 1);
      model.position.set(0, 0);
      model.anchor.set(0, 0);
      model.zIndex = 0;
      const bounds = model.getLocalBounds();
      halfbodyBounds = {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height
      };
      assertInternal(
        halfbodyBounds.width > 0 && halfbodyBounds.height > 0,
        '模型原始 bounds 非法'
      );

      // rigContainer（根容器，挂 legs 与 upperBodyContainer）+
      // upperBodyContainer（以腰中 (1024, 2048) 为枢轴，承载 .moc3 与裙/袖手/下发分件）。
      rigContainer = new PIXI.Container();
      rigContainer.name = 'cool-homura-rig';
      rigContainer.sortableChildren = true;
      upperBodyContainer = new PIXI.Container();
      upperBodyContainer.name = 'cool-homura-upper';
      upperBodyContainer.sortableChildren = true;
      upperBodyContainer.zIndex = 0;
      upperBodyContainer.pivot.set(1024, 2048);
      upperBodyContainer.position.set(1024, 2048);
      upperBodyContainer.addChild(model);
      rigContainer.addChild(upperBodyContainer);


      internalModel.updateNaturalMovements = customUpdateNaturalMovements;
      internalModel.on('beforeModelUpdate', onBeforeModelUpdate);

      // Do not render the underlying Cubism art during asynchronous loading.
      classicRig = await loadFullbodyRig();
      if (disposed) return false;
      let mounted = await setArt('magical_flip');
      if (disposed) return false;
      if (!mounted) {
        mounted = await setArt('magical');
        if (disposed) return false;
      }
      if (!mounted && classicRig) {
        mounted = await setArt('dusk');
        if (disposed) return false;
      }
      if (!mounted) throw new Error('动态立绘加载失败，保留全身预览');
      viewMode = 'fullbody';
      if (typeof opts.onViewMode === 'function') opts.onViewMode(viewMode);

      resize();
      onWindowResize = () => resize();
      window.addEventListener('resize', onWindowResize);
      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => resize());
        resizeObserver.observe(host);
      }

      bindPointerEvents();

      app.stage.addChild(rigContainer);
      app.render();
      mode = 'live2d';
      ready = true;
      if (canvas) canvas.classList.remove('is-hidden');
      if (referenceImg) referenceImg.classList.add('is-hidden');
      setStatus(
        unifiedFullbody
          ? '模型已就绪（Live2D 渲染 · 统一全身模型）'
          : fullbodyAvailable
            ? '模型已就绪（Live2D 渲染 · 全身混合舞台）'
            : '模型已就绪（Live2D 渲染 · 半身）',
        false
      );
      if (typeof opts.onMode === 'function') opts.onMode('live2d', '');
      return true;
    } catch (err) {
      teardownRuntime();
      showStatic(err && err.message ? err.message : String(err));
      return false;
    }
  }

  function teardownRuntime() {
    const detachedModel = model;
    cancelViewTween();
    unbindPointerEvents();
    detachAudio();
    if (audioCtx) {
      try {
        audioCtx.close();
      } catch (err) {
        /* 忽略销毁期错误 */
      }
      audioCtx = null;
      analyser = null;
      audioData = null;
      audioFreq = null;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (onWindowResize) {
      window.removeEventListener('resize', onWindowResize);
      onWindowResize = null;
    }
    if (internalModel) {
      try {
        internalModel.off('beforeModelUpdate', onBeforeModelUpdate);
      } catch (err) {
        /* 忽略销毁期错误 */
      }
      internalModel = null;
    }
    coreModel = null;
    artMode = 'magical_flip';
    magicalRig = null;
    magicalLastSec = null;
    poseOverride = null;
    cameraZoom = null;
    classicRig = null;
    artCache.clear();
    model = null;
    halfbodyBounds = null;
    fullbodyBounds = null;
    fullbodyLayers = [];
    fullbodyRig = null;
    fullbodyAvailable = false;
    unifiedFullbody = false;
    rigEngine.setHiddenDrawables(null);
    upperBodyContainer = null;
    rigContainer = null;
    viewMode = 'halfbody';
    if (app) {
      try {
        if (standaloneTickerFn && app.ticker) {
          app.ticker.remove(standaloneTickerFn);
        }
        standaloneTickerFn = null;
        if (detachedModel && !detachedModel.parent) detachedModel.destroy();
        app.ticker.stop();
        tuckInk?.destroy(true);
        app.destroy(true, { children: true });
      } catch (err) {
        /* 忽略销毁期错误 */
      }
      app = null;
    }
    standaloneTickerFn = null;
  }

  // 应用表情：同时设定 controller 目标并 await model.expression(name)
  async function applyExpression(name) {
    if (!isValidExpression(name)) {
      return { ok: false, applied: 'neutral', reason: '未知表情名：' + String(name) };
    }
    const serial = ++expressionSerial;
    controller.setExpression(name);
    if (mode !== 'live2d') {
      return { ok: false, applied: name, reason: '模型未就绪（静态预览），仅更新控制器目标' };
    }
    if (!model && isMagicalArt(artMode) && magicalRig) {
      return { ok: true, applied: name, reason: '' };
    }
    if (!model) {
      return { ok: false, applied: name, reason: '模型未就绪（静态预览），仅更新控制器目标' };
    }
    let modelOk = false;
    const currentModel = model;
    try {
      expressionQueue = expressionQueue.catch(() => {}).then(() => {
        if (disposed || serial !== expressionSerial || !currentModel) return false;
        return currentModel.expression(name);
      });
      modelOk = await expressionQueue;
    } catch (err) {
      return {
        ok: false,
        applied: name,
        reason: 'model.expression 调用异常：' + (err && err.message ? err.message : String(err))
      };
    }
    if (disposed || serial !== expressionSerial) return { ok: false, applied: name, reason: '已被更新的表情替代' };
    if (modelOk === false) {
      // pixi-live2d-display@0.4.0 在目标表情已是 currentExpression 时会返回 false（库内部 no-op），
      // 此时模型已处于该表情，应视为成功而不是误报失败。
      const exprMgr = currentModel.internalModel?.motionManager?.expressionManager;
      if (
        exprMgr &&
        typeof exprMgr.getExpressionIndex === 'function' &&
        Array.isArray(exprMgr.expressions)
      ) {
        const idx = exprMgr.getExpressionIndex(name);
        if (idx > -1 && exprMgr.expressions[idx] && exprMgr.expressions[idx] === exprMgr.currentExpression) {
          return { ok: true, applied: name, reason: '' };
        }
      }
      return { ok: false, applied: name, reason: '模型未接受表情 ' + name };
    }
    return { ok: true, applied: name, reason: '' };
  }

  function setTyping(typing, char) {
    controller.setTyping(typing, char);
  }

  function stopTyping() {
    controller.stopTyping();
    coreModel?.setParameterValueById('ParamMouthOpenY', 0);
  }

  // ── 外部 TTS 口型控制入口（stage 转发到 controller 的优先级栈）──────────────
  function setLipSync(spec) {
    controller.setLipSync(spec);
  }

  function setViseme(name) {
    return controller.setViseme(name);
  }

  function clearLipSync() {
    controller.clearLipSync();
  }

  function resetExpression() {
    controller.reset();
  }

  // 视线跟随开关（默认开）
  function setPointerTracking(enabled) {
    controller.setPointerTracking(enabled);
  }

  // 等待 LLM 回复时的"思考"姿态
  function setThinking(thinking) {
    controller.setThinking(thinking);
  }

  // 手势脉冲：'nod' | 'shake' | 'glance' | 'scan' | 'tilt' | 'lean_in' | 'sigh' | 'sway' |
  //          'blink_slow' | 'hair_toss'
  // opts（可选）= { intensity, gazeX, gazeY }
  function triggerGesture(type, opts) {
    return controller.triggerGesture(type, opts);
  }

  // 用户打字倾听态：active=true 时平滑进入轻微注视对话框侧 + 倾听微姿态；
  // hint = 'neutral' | 'question' | 'alert' | 'warm'
  function setUserTyping(active, hint) {
    controller.setUserTyping(active, hint);
  }

  // 动态情绪基调与呼吸节奏（breathRate 仅改变呼吸相位增量）
  function setMood(mood, intensity, breathRate) {
    controller.setMood(mood, intensity, breathRate);
  }

  function clearMood() {
    controller.clearMood();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    ready = false;
    controller.dispose();
    teardownRuntime();
    mode = 'static';
  }

  return {
    init,
    applyExpression,
    setTyping,
    stopTyping,
    resetExpression,
    setPointerTracking,
    setThinking,
    triggerGesture,
    setUserTyping,
    setMood,
    clearMood,
    resize,
    dispose,
    controller,
    rigEngine,
    // ── 视角切换 ──
    setArt,
    get art() { return artMode; },
    get canSwitchArt() { return ready && (MAGICAL_ONLY ? (artCache.has('magical_flip') || artCache.has('magical')) : (!!classicRig?.unified || artCache.has('magical') || artCache.has('magical_flip'))); },
    // ── QA / 调试控制 ──
    setPoseOverride(override) {
      poseOverride = override && typeof override === 'object' ? Object.assign({}, override) : null;
      if (magicalRig) {
        magicalRig.setPoseOverride(poseOverride);
        syncFullbodyLayers();
        if (app) app.render();
      }
      return Boolean(poseOverride);
    },
    clearPoseOverride() {
      poseOverride = null;
      if (magicalRig) {
        magicalRig.clearPoseOverride();
        syncFullbodyLayers();
        if (app) app.render();
      }
    },
    stepAnimation(dtSec) {
      const dt = Number.isFinite(Number(dtSec)) ? Math.max(0, Math.min(0.1, Number(dtSec))) : 1 / 60;
      if (isMagicalArt(artMode) && magicalRig) {
        const nowSec = controller.state.elapsedSec + dt;
        const ctrlParams = controller.update(dt * 1000, nowSec);
        const eyeOpen = computeEyeOpen(ctrlParams.blinkOpen, ctrlParams.eyeOpenFactor);
        const mergedParams = Object.assign({}, rigEngine.params, ctrlParams, { ParamEyeLOpen: eyeOpen, ParamEyeROpen: eyeOpen });
        magicalRig.update(mergedParams, controller.state, dt);
        magicalLastSec = controller.state.elapsedSec;
        for (let i = 0; i < fullbodyLayers.length; i++) {
          const layer = fullbodyLayers[i];
          layer.display.visible = true;
          magicalRig.deformLayer(layer, layer.meshOut);
          magicalRig.syncLayerShader(layer);
          uploadMeshVertices(layer, layer.meshOut);
        }
        if (app) app.render();
        return true;
      }
      return false;
    },
    setCameraZoom(zoom) {
      cameraZoom = zoom && typeof zoom === 'object' ? Object.assign({}, zoom) : null;
      if (ready) {
        computeScale(false);
        if (app) app.render();
      }
    },
    getRigMetrics() {
      let screenBounds = null;
      if (rigContainer && magicalRig) {
        const b = magicalRig.spec.bounds;
        const s = rigContainer.scale.x;
        const x0 = (b.minX - rigContainer.pivot.x) * s + rigContainer.position.x;
        const y0 = (b.minY - rigContainer.pivot.y) * s + rigContainer.position.y;
        const x1 = (b.maxX - rigContainer.pivot.x) * s + rigContainer.position.x;
        const y1 = (b.maxY - rigContainer.pivot.y) * s + rigContainer.position.y;
        screenBounds = {
          x: Number(x0.toFixed(2)),
          y: Number(y0.toFixed(2)),
          width: Number((x1 - x0).toFixed(2)),
          height: Number((y1 - y0).toFixed(2))
        };
      }
      return Object.assign(
        { art: artMode, viewMode, ready, screenBounds },
        magicalRig ? magicalRig.getMetrics() : {}
      );
    },
    get magicalRig() { return magicalRig; },
    setViewMode,
    onViewModeChange,
    // ── 口型 / TTS ──
    setLipSync,
    setViseme,
    clearLipSync,
    attachAudioElement,
    attachMediaStream,
    detachAudio,
    playVisemeDemo,
    get mode() {
      return mode;
    },
    get ready() {
      return ready;
    },
    get model() {
      return model;
    },
    get viewMode() {
      return viewMode;
    },
    get fullbodyAvailable() {
      return fullbodyAvailable;
    },
    get audioAttached() {
      return audioAttached;
    }
  };
}


