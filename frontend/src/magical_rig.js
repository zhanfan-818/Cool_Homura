// magical_rig.js — Data-driven 2D Skeletal Bone + Smooth-Skinned Mesh Deformation
// + Coupled Spring-Damper Physics Engine for Akemi Homura (Magical Girl).
//
// Zero PIXI/DOM dependencies in all math/kinematics/physics/layout exports so
// every invariant can be verified directly under `node --test`.

import {
  FACE_TUNING,
  createFaceState,
  updateFaceState,
  computeEyelidCurves,
  computeBrowOffset,
  computeVisemeShape,
  jawGuides,
  createJawShader,
  createRibbonShader,
  createBowShader,
  createTuckHandShader,
  createTrimShader,
  createCollarShader,
  createTempleShader,
  createBackLockShader,
  createNapeShader,
  createRaisedHairShader,
  createMagicalEyeShader,
  createMagicalLashShader,
  createMagicalBrowOverShader,
  createMagicalHairShader,
  createMagicalMouthShader
} from './magical_face.js';

export const MAGICAL_TUNING = Object.freeze({
  dtMax: 0.05,
  substepMax: 1 / 240,
  springPosLimit: 1.8,
  springVelLimit: 18,
  angVelLimit: 420,

  // Ground-pinned lower body & hip sway
  hipShiftMaxPx: 26,
  hipDropMaxPx: 10,
  hipRollMaxRad: 0.032,
  kneeFlexMaxPx: 14,
  solePinBandPx: 54,

  // Torso & breathing (calm, restrained Akemi Homura posture)
  breathChestLiftPx: 5.2,
  breathRibExpand: 0.0085,
  torsoRollGain: 0.0062, // rad per degree of bodyZ
  torsoYawPersp: 0.011, // foreshortening strength per degree of bodyX
  torsoShiftXPerDeg: 1.45,
  torsoShiftYPerDeg: 1.15,

  // Multi-joint Arm chains (gentle, natural, expressive elbow flexion without flapping)
  armShoulderBreathPx: 4.0,
  armUpperSwingMaxRad: 0.11,
  armElbowBendMaxRad: 0.15,
  armWristLagMaxRad: 0.16,
  armSkinBlendPx: 76,

  // True 2.5D Head Turn & Tilt (supports full QA stress ±25° yaw, ±18° pitch, ±15° roll)
  headYawMaxDeg: 30,
  headPitchMaxDeg: 25,
  headRollMaxDeg: 20,
  headYawParallaxPx: 42.0, // calibrated to rig_spec depth range [-0.45..+0.42]
  headPitchParallaxPx: 30.0, // vertical shift per depth unit at pitch = 18°
  headJawForeshorten: 0.11, // far-cheek compression at 25° yaw
  headRollRadPerDeg: Math.PI / 180,

  // Spring parameters: (omega rad/s, damping ratio zeta)
  springs: Object.freeze({
    hip: Object.freeze({ omega: 4.2, zeta: 0.66 }),
    armL: Object.freeze({ omega: 5.4, zeta: 0.62 }),
    armR: Object.freeze({ omega: 5.9, zeta: 0.60 }),
    elbowL: Object.freeze({ omega: 6.8, zeta: 0.56 }),
    elbowR: Object.freeze({ omega: 7.2, zeta: 0.54 }),
    wristL: Object.freeze({ omega: 8.2, zeta: 0.52 }),
    wristR: Object.freeze({ omega: 8.6, zeta: 0.50 }),
    capelet: Object.freeze({ omega: 7.8, zeta: 0.60 }),
    bowL: Object.freeze({ omega: 7.6, zeta: 0.48 }),
    bowR: Object.freeze({ omega: 8.1, zeta: 0.46 }),
    ribbonL: Object.freeze({ omega: 5.7, zeta: 0.42 }),
    ribbonR: Object.freeze({ omega: 6.1, zeta: 0.40 }),
    skirt: Object.freeze({ omega: 4.9, zeta: 0.52 }),
    blouseHem: Object.freeze({ omega: 6.4, zeta: 0.50 }),
    bangsC: Object.freeze({ omega: 10.6, zeta: 0.42 }),
    bangsL: Object.freeze({ omega: 10.2, zeta: 0.44 }),
    bangsR: Object.freeze({ omega: 10.8, zeta: 0.44 }),
    sidelockL_mid: Object.freeze({ omega: 7.4, zeta: 0.46 }),
    sidelockL_tip: Object.freeze({ omega: 5.9, zeta: 0.42 }),
    sidelockR_mid: Object.freeze({ omega: 7.7, zeta: 0.45 }),
    sidelockR_tip: Object.freeze({ omega: 6.2, zeta: 0.41 }),
    backhairC_mid: Object.freeze({ omega: 5.0, zeta: 0.46 }),
    backhairC_tip: Object.freeze({ omega: 3.9, zeta: 0.42 }),
    backhairL_mid: Object.freeze({ omega: 4.8, zeta: 0.44 }),
    backhairL_tip: Object.freeze({ omega: 3.7, zeta: 0.40 }),
    backhairR_mid: Object.freeze({ omega: 5.1, zeta: 0.44 }),
    backhairR_tip: Object.freeze({ omega: 4.0, zeta: 0.40 })
  })
});

// Anatomical 2.5D depth values for head layers (aligned to rig_spec.json scale [-0.45..+0.42])
export const LAYER_DEPTH = Object.freeze({
  backhair_c: -0.45,
  backhair_l: -0.35,
  backhair_r: -0.35,
  backhair_tips: -0.48,
  head_hair_back: 0.04,
  head_base: 0.10,
  hair_crown: 0.16,
  eye_white_l: 0.24,
  eye_white_r: 0.24,
  iris_l: 0.24,
  iris_r: 0.24,
  upper_lash_l: 0.24,
  upper_lash_r: 0.24,
  headband: 0.24,
  mouth_closed: 0.26,
  mouth_open: 0.26,
  brow_l: 0.28,
  brow_r: 0.28,
  bangs_l: 0.34,
  bangs_r: 0.34,
  bangs_c: 0.36,
  sidelock_l: 0.42,
  sidelock_r: 0.42
});

function num(v, fallback = 0) {
  return Number.isFinite(Number(v)) ? Number(v) : fallback;
}

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  if (edge1 === edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function parsePoint(raw, fallbackX, fallbackY) {
  if (Array.isArray(raw) && raw.length >= 2) {
    return { x: num(raw[0], fallbackX), y: num(raw[1], fallbackY) };
  }
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.pivot) && raw.pivot.length >= 2) {
      return { x: num(raw.pivot[0], fallbackX), y: num(raw.pivot[1], fallbackY) };
    }
    if (raw.pivot && typeof raw.pivot === 'object') {
      return { x: num(raw.pivot.x, fallbackX), y: num(raw.pivot.y, fallbackY) };
    }
    return { x: num(raw.x, fallbackX), y: num(raw.y, fallbackY) };
  }
  return { x: fallbackX, y: fallbackY };
}

function parseBox(layer, cw, ch) {
  if (Array.isArray(layer.bbox) && layer.bbox.length >= 4) {
    return {
      x: num(layer.bbox[0], 0),
      y: num(layer.bbox[1], 0),
      w: Math.max(1, num(layer.bbox[2], cw)),
      h: Math.max(1, num(layer.bbox[3], ch))
    };
  }
  if (layer.bbox && typeof layer.bbox === 'object') {
    return {
      x: num(layer.bbox.x, 0),
      y: num(layer.bbox.y, 0),
      w: Math.max(1, num(layer.bbox.w ?? layer.bbox.width, cw)),
      h: Math.max(1, num(layer.bbox.h ?? layer.bbox.height, ch))
    };
  }
  return {
    x: num(layer.x, 0),
    y: num(layer.y, 0),
    w: Math.max(1, num(layer.w ?? layer.width, cw)),
    h: Math.max(1, num(layer.h ?? layer.height, ch))
  };
}

/**
 * Classify a layer id/name into a canonical semantic role so `magical_rig.js`
 * works seamlessly across any layer naming variations in `rig_spec.json`.
 */
export function classifyMagicalLayer(idRaw, roleRaw) {
  const s = String(roleRaw || idRaw || '')
    .toLowerCase()
    .replace(/\.png$/, '')
    .replace(/[\s-]+/g, '_');

  if (s === 'head_hair_back' || s === 'temple_back' || s === 'head_back_hair' || s === 'inner_hair_back') {
    return 'head_hair_back';
  }
  if (s === 'backhair_c' || s === 'hair_back_c' || s === 'back_hair_c') return 'backhair_c';
  if (s === 'backhair_l' || s === 'hair_back_l' || s === 'back_hair_l') return 'backhair_l';
  if (s === 'backhair_r' || s === 'hair_back_r' || s === 'back_hair_r') return 'backhair_r';
  if (s.includes('backhair') || s.includes('back_hair') || s.includes('hairback')) {
    if (s.endsWith('_l')) return 'backhair_l';
    if (s.endsWith('_r')) return 'backhair_r';
    if (s.includes('tip')) return 'backhair_tips';
    return 'backhair_c';
  }
  if (s.includes('sidelock') || s.includes('side_lock')) {
    return s.endsWith('_r') ? 'sidelock_r' : 'sidelock_l';
  }
  if (s.includes('bang') || s.includes('fringe')) {
    if (s.endsWith('_l')) return 'bangs_l';
    if (s.endsWith('_r')) return 'bangs_r';
    return 'bangs_c';
  }
  if (s.includes('headband')) return 'headband';
  if (s.includes('crown') || s === 'hair_top') return 'hair_crown';
  if (s.includes('head_base') || s === 'face' || s === 'head') return 'head_base';
  if (s.includes('eye_white') || s.includes('eyewhite') || s.includes('sclera')) {
    return s.endsWith('_r') ? 'eye_white_r' : 'eye_white_l';
  }
  if (s.includes('iris') || s.includes('pupil')) {
    return s.endsWith('_r') ? 'iris_r' : 'iris_l';
  }
  if (s.includes('lash') || s.includes('eyelid') || s.includes('lid')) {
    return s.endsWith('_r') ? 'upper_lash_r' : 'upper_lash_l';
  }
  if (s.includes('brow')) {
    return s.endsWith('_r') ? 'brow_r' : 'brow_l';
  }
  if (s.includes('mouth_open')) return 'mouth_open';
  if (s.includes('mouth')) return 'mouth_closed';
  if (s.includes('neck')) return 'neck';
  if (s.includes('ribbon')) return s.endsWith('_r') ? 'ribbon_r' : 'ribbon_l';
  if (s.includes('bow_knot') || s === 'knot') return 'bow_knot';
  if (s.includes('bow')) return s.endsWith('_r') ? 'bow_r' : s.endsWith('_l') ? 'bow_l' : 'bow_knot';
  if (s.includes('cape')) return 'capelet';
  if (s.includes('torso') || s.includes('blouse') || s.includes('body')) return 'torso_blouse';
  if (s.includes('upper_arm') || s.includes('upperarm')) return s.endsWith('_r') ? 'upper_arm_r' : 'upper_arm_l';
  if (s.includes('forearm') || s.includes('lower_arm')) return s.endsWith('_r') ? 'forearm_r' : 'forearm_l';
  if (s.includes('hand')) return s.endsWith('_r') ? 'hand_r' : 'hand_l';
  if (s.includes('arm')) return s.endsWith('_r') ? 'arm_r' : 'arm_l';
  if (s.includes('skirt')) return 'skirt';
  if (s.includes('leg')) return s.endsWith('_r') ? 'leg_r' : s.endsWith('_l') ? 'leg_l' : 'legs';
  return s || 'unknown';
}

export function defaultMeshSegmentsForRole(role) {
  switch (role) {
    case 'backhair_c':
    case 'backhair_l':
    case 'backhair_r':
    case 'backhair_tips':
      return { segsX: 10, segsY: 20 };
    case 'sidelock_l':
    case 'sidelock_r':
      return { segsX: 6, segsY: 16 };
    case 'bangs_c':
    case 'bangs_l':
    case 'bangs_r':
      return { segsX: 8, segsY: 12 };
    case 'skirt':
      return { segsX: 16, segsY: 12 };
    case 'leg_l':
    case 'leg_r':
    case 'legs':
      return { segsX: 8, segsY: 22 };
    case 'arm_l':
    case 'arm_r':
      return { segsX: 8, segsY: 22 };
    case 'upper_arm_l':
    case 'upper_arm_r':
    case 'forearm_l':
    case 'forearm_r':
      return { segsX: 6, segsY: 12 };
    case 'hand_l':
    case 'hand_r':
      return { segsX: 6, segsY: 8 };
    case 'torso_blouse':
      return { segsX: 12, segsY: 16 };
    case 'capelet':
      return { segsX: 12, segsY: 10 };
    case 'ribbon_l':
    case 'ribbon_r':
      return { segsX: 6, segsY: 14 };
    case 'bow_l':
    case 'bow_r':
      return { segsX: 6, segsY: 6 };
    case 'head_base':
    case 'head_hair_back':
      return { segsX: 14, segsY: 14 };
    case 'upper_lash_l':
    case 'upper_lash_r':
      return { segsX: 12, segsY: 6 };
    case 'brow_l':
    case 'brow_r':
      return { segsX: 10, segsY: 4 };
    case 'mouth_closed':
    case 'mouth_open':
      return { segsX: 10, segsY: 6 };
    case 'eye_white_l':
    case 'eye_white_r':
    case 'iris_l':
    case 'iris_r':
      return { segsX: 8, segsY: 8 };
    case 'neck':
      return { segsX: 8, segsY: 10 };
    default:
      return { segsX: 8, segsY: 8 };
  }
}

/**
 * Normalize `rig_spec.json` into a clean canonical specification object
 * with validated canvas size, layers, anatomical joints, eyes, mouth, and framing bounds.
 */
export function normalizeRigSpec(rawSpec) {
  const raw = rawSpec && typeof rawSpec === 'object' ? rawSpec : {};
  const cRaw = raw.canvas || {};
  const width = Math.max(
    64,
    num(
      Array.isArray(cRaw) ? cRaw[0] : cRaw.width ?? raw.canvas_width ?? raw.width,
      1364
    )
  );
  const height = Math.max(
    64,
    num(
      Array.isArray(cRaw) ? cRaw[1] : cRaw.height ?? raw.canvas_height ?? raw.height,
      2048
    )
  );
  const sx = width / 1364;
  const sy = height / 2048;

  const rawLayers = Array.isArray(raw.layers) ? raw.layers : [];
  const layers = rawLayers
    .filter((l) => l && typeof l === 'object' && (l.id || l.file))
    .map((l, idx) => {
      const id = String(l.id || l.name || 'layer_' + idx);
      const role = classifyMagicalLayer(id, l.role);
      const box = parseBox(l, width, height);
      const pivot = parsePoint(l.pivot ?? [l.pivot_x, l.pivot_y], box.x + box.w * 0.5, box.y + box.h * 0.5);
      const segs = l.segments && l.segments.segsX && l.segments.segsY
        ? { segsX: Math.max(2, Math.floor(l.segments.segsX)), segsY: Math.max(2, Math.floor(l.segments.segsY)) }
        : defaultMeshSegmentsForRole(role);
      // The pinch crosses two independently triangulated layers. Resolve
      // its short bend at the thumb without subdividing the entire portrait.
      if (role === 'hand_l' && box.x === 371 && box.w === 125) {
        segs.segsX = Math.max(14, segs.segsX);
        segs.segsY = Math.max(24, segs.segsY);
      }
      if (role === 'sidelock_l' && box.x === 427 && box.w === 148) {
        segs.segsX = Math.max(18, segs.segsX);
        segs.segsY = Math.max(42, segs.segsY);
      }
      return {
        id,
        role,
        file: String(l.file || id + '.png'),
        box,
        pivot,
        zOrder: num(l.z_order ?? l.zOrder, idx),
        parentBone: String(l.parent_bone || l.parentBone || l.bone || ''),
        depth: Number.isFinite(Number(l.depth)) ? Number(l.depth) : (LAYER_DEPTH[role] ?? 0),
        physicsWeight: clamp(num(l.physics_weight ?? l.physicsWeight, 1), 0, 2),
        segments: segs
      };
    });

  layers.sort((a, b) => a.zOrder - b.zOrder);
  const byRole = new Map();
  for (const l of layers) {
    if (!byRole.has(l.role)) byRole.set(l.role, l);
  }

  // Compute overall silhouette foreground bounds (prefer explicit fullbody_bounds in rig_spec.json)
  let minX = width, minY = height, maxX = 0, maxY = 0;
  if (Array.isArray(cRaw.fullbody_bounds) && cRaw.fullbody_bounds.length >= 4) {
    minX = num(cRaw.fullbody_bounds[0], 0);
    minY = num(cRaw.fullbody_bounds[1], 0);
    maxX = minX + Math.max(1, num(cRaw.fullbody_bounds[2], width));
    maxY = minY + Math.max(1, num(cRaw.fullbody_bounds[3], height));
  } else {
    for (const l of layers) {
      minX = Math.min(minX, l.box.x);
      minY = Math.min(minY, l.box.y);
      maxX = Math.max(maxX, l.box.x + l.box.w);
      maxY = Math.max(maxY, l.box.y + l.box.h);
    }
  }
  if (!(maxX > minX) || !(maxY > minY)) {
    minX = 280 * sx;
    maxX = 1120 * sx;
    minY = 20 * sy;
    maxY = 2030 * sy;
  }

  let halfbodyCrop = null;
  if (Array.isArray(cRaw.halfbody_crop) && cRaw.halfbody_crop.length >= 4) {
    halfbodyCrop = {
      x: num(cRaw.halfbody_crop[0], 0),
      y: num(cRaw.halfbody_crop[1], 0),
      w: Math.max(64, num(cRaw.halfbody_crop[2], width * 0.68)),
      h: Math.max(64, num(cRaw.halfbody_crop[3], height * 0.56))
    };
  }

  const jRaw = raw.joints || raw.bones || raw.skeleton || {};
  const chains = raw.joint_chains || raw.chains || jRaw.chains || {};

  // Helper to read joint from multiple common schema layouts (bones[k].pivot or joints[k])
  const joint = (keys, fx, fy) => {
    for (const k of keys) {
      if (jRaw[k] != null) return parsePoint(jRaw[k], fx, fy);
      if (raw[k] != null) return parsePoint(raw[k], fx, fy);
    }
    return { x: fx, y: fy };
  };

  // Derive accurate defaults from the uploaded Homura artwork proportions (1364x2048)
  const headLayer = byRole.get('head_base');
  const torsoLayer = byRole.get('torso_blouse');
  const skirtLayer = byRole.get('skirt');
  const legLLayer = byRole.get('leg_l');
  const legRLayer = byRole.get('leg_r');
  const armLLayer = byRole.get('arm_l') || byRole.get('upper_arm_l');
  const armRLayer = byRole.get('arm_r') || byRole.get('upper_arm_r');

  const centerX = Number.isFinite(Number(cRaw.center_x))
    ? Number(cRaw.center_x)
    : headLayer
      ? headLayer.box.x + headLayer.box.w * 0.5
      : 676 * sx;

  const headPivot = joint(
    ['head', 'head_pivot', 'head_base', 'neck_top'],
    centerX,
    headLayer ? headLayer.box.y + headLayer.box.h * 0.88 : 378 * sy
  );
  const neckBase = joint(
    ['neck', 'neck_base', 'collar'],
    centerX,
    headPivot.y + 44 * sy
  );
  const chest = joint(
    ['chest', 'spine_upper', 'upper_torso'],
    centerX,
    torsoLayer ? torsoLayer.box.y + torsoLayer.box.h * 0.34 : 580 * sy
  );
  const waist = parsePoint(
    chains.skirt?.waist_center ?? jRaw.waist ?? jRaw.spine ?? jRaw.pelvis,
    centerX,
    skirtLayer ? skirtLayer.box.y + skirtLayer.box.h * 0.14 : 835 * sy
  );
  const pelvis = joint(['pelvis', 'hip_center', 'waist'], waist.x, waist.y + 40 * sy);

  // Arms (screen-left = _l, screen-right = _r)
  const armLChain = chains.arm_l || chains.left_arm || {};
  const armRChain = chains.arm_r || chains.right_arm || {};
  const armLMode = String(
    armLChain.mode || (raw.pose_style === 'hair_tuck_l' ? 'raised_hair_tuck' : 'hanging')
  );

  const shoulderL = parsePoint(
    armLChain.shoulder ?? jRaw.shoulder_l,
    armLLayer ? armLLayer.box.x + armLLayer.box.w * 0.72 : 520 * sx,
    armLLayer ? armLLayer.box.y + armLLayer.box.h * 0.08 : 515 * sy
  );
  const elbowL = parsePoint(
    armLChain.elbow ?? jRaw.elbow_l,
    armLLayer ? armLLayer.box.x + armLLayer.box.w * 0.48 : 492 * sx,
    armLLayer ? armLLayer.box.y + armLLayer.box.h * 0.48 : 735 * sy
  );
  const wristL = parsePoint(
    armLChain.wrist ?? jRaw.wrist_l,
    armLLayer ? armLLayer.box.x + armLLayer.box.w * 0.32 : 450 * sx,
    armLLayer ? armLLayer.box.y + armLLayer.box.h * 0.79 : 955 * sy
  );
  const handL = parsePoint(
    armLChain.hand ?? armLChain.fingertips ?? jRaw.hand_l ?? jRaw.fingertips_l,
    armLLayer ? armLLayer.box.x + armLLayer.box.w * 0.28 : 444 * sx,
    armLLayer ? armLLayer.box.y + armLLayer.box.h * 0.96 : 1110 * sy
  );

  const shoulderR = parsePoint(
    armRChain.shoulder ?? jRaw.shoulder_r,
    armRLayer ? armRLayer.box.x + armRLayer.box.w * 0.28 : 815 * sx,
    armRLayer ? armRLayer.box.y + armRLayer.box.h * 0.08 : 515 * sy
  );
  const elbowR = parsePoint(
    armRChain.elbow ?? jRaw.elbow_r,
    armRLayer ? armRLayer.box.x + armRLayer.box.w * 0.52 : 856 * sx,
    armRLayer ? armRLayer.box.y + armRLayer.box.h * 0.48 : 735 * sy
  );
  const wristR = parsePoint(
    armRChain.wrist ?? jRaw.wrist_r,
    armRLayer ? armRLayer.box.x + armRLayer.box.w * 0.68 : 900 * sx,
    armRLayer ? armRLayer.box.y + armRLayer.box.h * 0.79 : 955 * sy
  );
  const handR = parsePoint(
    armRChain.hand ?? armRChain.fingertips ?? jRaw.hand_r ?? jRaw.fingertips_r,
    armRLayer ? armRLayer.box.x + armRLayer.box.w * 0.72 : 906 * sx,
    armRLayer ? armRLayer.box.y + armRLayer.box.h * 0.96 : 1110 * sy
  );

  // Legs
  const legLChain = chains.leg_l || chains.left_leg || {};
  const legRChain = chains.leg_r || chains.right_leg || {};
  const soleDefaultY = Math.max(
    legLLayer ? legLLayer.box.y + legLLayer.box.h : 0,
    legRLayer ? legRLayer.box.y + legRLayer.box.h : 0,
    maxY
  ) || 2020 * sy;

  const hipL = parsePoint(
    legLChain.hip ?? jRaw.hip_l,
    legLLayer ? legLLayer.box.x + legLLayer.box.w * 0.45 : 592 * sx,
    legLLayer ? legLLayer.box.y + 30 * sy : 1070 * sy
  );
  const kneeL = parsePoint(
    legLChain.knee ?? jRaw.knee_l,
    legLLayer ? legLLayer.box.x + legLLayer.box.w * 0.46 : 604 * sx,
    legLLayer ? legLLayer.box.y + legLLayer.box.h * 0.44 : 1465 * sy
  );
  const ankleL = parsePoint(
    legLChain.ankle ?? jRaw.ankle_l,
    legLLayer ? legLLayer.box.x + legLLayer.box.w * 0.56 : 640 * sx,
    legLLayer ? legLLayer.box.y + legLLayer.box.h * 0.87 : 1875 * sy
  );
  const toeL = parsePoint(
    legLChain.floor_pin ?? legLChain.toe ?? jRaw.toe_l,
    ankleL.x,
    legLLayer ? legLLayer.box.y + legLLayer.box.h : soleDefaultY
  );

  const hipR = parsePoint(
    legRChain.hip ?? jRaw.hip_r,
    legRLayer ? legRLayer.box.x + legRLayer.box.w * 0.55 : 746 * sx,
    legRLayer ? legRLayer.box.y + 30 * sy : 1070 * sy
  );
  const kneeR = parsePoint(
    legRChain.knee ?? jRaw.knee_r,
    legRLayer ? legRLayer.box.x + legRLayer.box.w * 0.50 : 756 * sx,
    legRLayer ? legRLayer.box.y + legRLayer.box.h * 0.44 : 1465 * sy
  );
  const ankleR = parsePoint(
    legRChain.ankle ?? jRaw.ankle_r,
    legRLayer ? legRLayer.box.x + legRLayer.box.w * 0.55 : 795 * sx,
    legRLayer ? legRLayer.box.y + legRLayer.box.h * 0.85 : 1855 * sy
  );
  const toeR = parsePoint(
    legRChain.floor_pin ?? legRChain.toe ?? jRaw.toe_r,
    ankleR.x,
    legRLayer ? legRLayer.box.y + legRLayer.box.h : soleDefaultY
  );

  // Eyes & Mouth landmarks (prefer exact face_metrics from rig_spec.json)
  const fm = raw.face_metrics || {};
  const parseEye = (key, fmKey, layerRole, fallbackCx, fallbackCy) => {
    const rawEye = fm[fmKey] || (raw.eyes && raw.eyes[key]) || (raw.face && raw.face[key]) || raw[key] || {};
    const whiteLayer = byRole.get(layerRole);
    const box = whiteLayer
      ? whiteLayer.box
      : { x: fallbackCx - 33 * sx, y: fallbackCy - 18 * sy, w: 66 * sx, h: 36 * sy };
    const clip = Array.isArray(rawEye.clip_bounds) && rawEye.clip_bounds.length >= 4
      ? { x: num(rawEye.clip_bounds[0]), y: num(rawEye.clip_bounds[1]), w: Math.max(8, num(rawEye.clip_bounds[2])), h: Math.max(8, num(rawEye.clip_bounds[3])) }
      : null;
    const center = parsePoint(
      rawEye.center ?? [rawEye.cx, rawEye.cy],
      clip ? clip.x + clip.w * 0.5 : box.x + box.w * 0.5,
      clip ? clip.y + clip.h * 0.5 : box.y + box.h * 0.5
    );
    const rx = Math.max(8, num(rawEye.rx ?? rawEye.radius_x, clip ? clip.w * 0.5 : box.w * 0.46));
    const ry = Math.max(6, num(rawEye.ry ?? rawEye.radius_y, clip ? clip.h * 0.52 : box.h * 0.44));
    const gazeRange = Array.isArray(rawEye.gaze_range) && rawEye.gaze_range.length >= 2
      ? [Math.max(2, num(rawEye.gaze_range[0], 9.5)), Math.max(1.5, num(rawEye.gaze_range[1], 5.5))]
      : null;
    const blinkCloseY = Number.isFinite(Number(rawEye.blink_close_y)) ? Number(rawEye.blink_close_y) : null;
    const closeBase = blinkCloseY !== null
      ? clamp((blinkCloseY - center.y) / ry, 0.35, 0.78)
      : 0.62;
    return {
      cx: center.x,
      cy: center.y,
      rx,
      ry,
      gazeRange,
      gazeRangeX: gazeRange ? gazeRange[0] : undefined,
      gazeRangeY: gazeRange ? gazeRange[1] : undefined,
      closeBase,
      box
    };
  };

  const eyeL = parseEye('left', 'eye_l', 'eye_white_l', 614 * sx, 250 * sy);
  const eyeR = parseEye('right', 'eye_r', 'eye_white_r', 739 * sx, 255 * sy);

  // Lock eye_white, iris, and upper_lash to a shared depth right on the face surface (<= head_base + 0.03)
  // so eyes NEVER drift outside the cheek silhouette on ±25° yaw / ±18° pitch!
  const faceBaseDepth = byRole.get('head_base')?.depth ?? 0.10;
  const rawEyeDepth = byRole.get('iris_l')?.depth ?? byRole.get('eye_white_l')?.depth ?? 0.24;
  const sharedEyeDepth = Math.min(rawEyeDepth, faceBaseDepth + 0.03);
  for (const l of layers) {
    if (
      l.role === 'eye_white_l' || l.role === 'eye_white_r' ||
      l.role === 'iris_l' || l.role === 'iris_r' ||
      l.role === 'upper_lash_l' || l.role === 'upper_lash_r'
    ) {
      l.depth = sharedEyeDepth;
    }
  }

  const rawMouth = fm.mouth || raw.mouth || (raw.face && raw.face.mouth) || {};
  const mouthClosedLayer = byRole.get('mouth_closed');
  const mouthBox = mouthClosedLayer
    ? mouthClosedLayer.box
    : { x: centerX - 18 * sx, y: 311 * sy, w: 36 * sx, h: 16 * sy };
  const mouthCenter = parsePoint(
    rawMouth.center ?? [rawMouth.cx, rawMouth.cy],
    mouthBox.x + mouthBox.w * 0.5,
    mouthBox.y + mouthBox.h * 0.5
  );
  const openSize = Array.isArray(rawMouth.open_size) && rawMouth.open_size.length >= 2 ? rawMouth.open_size : null;
  const mouth = {
    cx: mouthCenter.x,
    cy: mouthCenter.y,
    halfW: Math.max(10, num(rawMouth.half_w ?? rawMouth.rx, openSize ? openSize[0] * 0.60 : 15 * sx)),
    maxOpenH: Math.max(12, num(rawMouth.max_open_h ?? rawMouth.ry, openSize ? openSize[1] * 1.05 : 21 * sy)),
    box: mouthBox
  };

  // Bow & Ribbons anchor
  const bowKnotLayer = byRole.get('bow_knot');
  const bowPivot = joint(
    ['bow', 'bow_knot', 'ribbon_root'],
    bowKnotLayer ? bowKnotLayer.box.x + bowKnotLayer.box.w * 0.5 : centerX,
    bowKnotLayer ? bowKnotLayer.box.y + bowKnotLayer.box.h * 0.5 : 428 * sy
  );

  // Face center for 2.5D head foreshortening
  const fcPoint = parsePoint(fm.head_center ?? cRaw.head_center, (eyeL.cx + eyeR.cx) * 0.5, (eyeL.cy + mouth.cy) * 0.5);
  const faceCenter = {
    x: fcPoint.x,
    y: fcPoint.y,
    halfW: Math.max(55 * sx, headLayer ? headLayer.box.w * 0.48 : 110 * sx),
    halfH: Math.max(70 * sy, headLayer ? headLayer.box.h * 0.48 : 125 * sy)
  };

  const floorY = Number.isFinite(Number(cRaw.floor_y)) ? Number(cRaw.floor_y) : Math.max(toeL.y, toeR.y, soleDefaultY);

  return {
    version: raw.version || 1,
    assetRev: String(raw.asset_rev || raw.assetRev || raw.version || ''),
    poseStyle: String(raw.pose_style || 'standing'),
    armLMode,
    canvas: { width, height, scaleX: sx, scaleY: sy, floorY, halfbodyCrop },
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: maxX - minX,
      height: maxY - minY
    },
    layers,
    byRole,
    joints: {
      centerX,
      headPivot,
      neckBase,
      chest,
      waist,
      pelvis,
      bowPivot,
      shoulderL,
      elbowL,
      wristL,
      handL,
      shoulderR,
      elbowR,
      wristR,
      handR,
      hipL,
      kneeL,
      ankleL,
      toeL,
      hipR,
      kneeR,
      ankleR,
      toeR,
      soleY: floorY
    },
    eyes: { left: eyeL, right: eyeR },
    mouth,
    faceCenter
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Layout Framing (Full-body & Half-body Portrait)
// ─────────────────────────────────────────────────────────────────────────────

// Start in the same pose as the loading image. Ease only ambient motion.
// Blink, speech, expressions and explicit pose overrides stay responsive.
export function easeMagicalEntrance(params, seconds) {
  if (seconds >= .86) return params;
  const weight = smoothstep(0, .86, seconds);
  const posed = { ...params, ParamBreeze: weight };
  for (const key of ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ',
    'ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ',
    'ParamEyeBallX', 'ParamEyeBallY']) {
    posed[key] = num(params[key], 0) * weight;
  }
  posed.ParamBreath = .5 + (num(params.ParamBreath, .5) - .5) * weight;
  return posed;
}

export function magicalLayout(hostW, hostH, portrait, spec, cameraZoom) {
  const w = Math.max(1, num(hostW, 800));
  const h = Math.max(1, num(hostH, 800));
  const cw = spec?.canvas?.width || 1364;
  const ch = spec?.canvas?.height || 2048;
  const b = spec?.bounds || { minX: 250, minY: 16, maxX: 1120, maxY: 2024, width: 870, height: 2008 };
  const zoom = cameraZoom && typeof cameraZoom === 'object' ? cameraZoom : null;

  let layout;
  if (portrait) {
    // Half-body portrait framing: use rig_spec halfbody_crop if provided;
    // on narrow mobile portrait screens (w/h < 0.72), frame head + shoulders/bow cleanly
    // instead of letting wide lower backhair shrink the bust.
    const crop = spec?.canvas?.halfbodyCrop;
    const headTop = crop ? crop.y : Math.max(0, b.minY - ch * 0.025);
    const bustH = crop ? crop.h : Math.max(200, Math.min(ch, headTop + ch * 0.54) - headTop);
    const baseBustW = crop ? crop.w : Math.max(cw * 0.54, Math.min(b.width * 0.84, cw * 0.68));
    const narrowPortrait = w / h < 0.72;
    const bustW = narrowPortrait ? Math.min(baseBustW, cw * 0.56) : baseBustW;
    const scale = Math.min((w * 0.94) / bustW, (h * 0.95) / bustH);
    const cx = crop ? crop.x + crop.w * 0.5 : (spec?.faceCenter?.x || (b.minX + b.maxX) * 0.5);
    layout = {
      scale,
      pivotX: cx,
      pivotY: headTop + bustH * 0.5,
      posX: w * 0.5,
      posY: narrowPortrait ? h * 0.47 : h * 0.505
    };
  } else {
    // Full-body framing: entire silhouette from top of hair to bottom of shoes (matches .stage-reference CSS 1:1)
    const padW = Math.max(b.width * 1.02, cw * 0.62);
    const padH = Math.max(b.height * 1.02, ch * 0.96);
    const scale = Math.min((w * 0.96) / padW, (h * 0.96) / padH);
    layout = {
      scale,
      pivotX: (b.minX + b.maxX) * 0.5,
      pivotY: (b.minY + b.maxY) * 0.5,
      posX: w * 0.5,
      posY: h * 0.5
    };
  }

  if (zoom) {
    const zScale = clamp(num(zoom.scale, 1), 0.3, 6);
    layout.scale *= zScale;
    if (Number.isFinite(Number(zoom.pivotX))) layout.pivotX = Number(zoom.pivotX);
    if (Number.isFinite(Number(zoom.pivotY))) layout.pivotY = Number(zoom.pivotY);
    if (Number.isFinite(Number(zoom.offsetX))) layout.posX += Number(zoom.offsetX);
    if (Number.isFinite(Number(zoom.offsetY))) layout.posY += Number(zoom.offsetY);
  }
  return layout;
}

// ─────────────────────────────────────────────────────────────────────────────
// Sub-stepped Semi-Implicit Euler Spring-Damper Physics
// ─────────────────────────────────────────────────────────────────────────────

function createSpring(omega, zeta) {
  return { x: 0, v: 0, omega, zeta };
}

function stepSpring(sp, target, impulse, dt) {
  const limP = MAGICAL_TUNING.springPosLimit;
  const limV = MAGICAL_TUNING.springVelLimit;
  const k = sp.omega * sp.omega;
  const c = 2 * sp.zeta * sp.omega;
  const acc = k * (target - sp.x) - c * sp.v + impulse;
  sp.v = clamp(sp.v + acc * dt, -limV, limV);
  sp.x = clamp(sp.x + sp.v * dt, -limP, limP);
  if (!Number.isFinite(sp.x)) sp.x = 0;
  if (!Number.isFinite(sp.v)) sp.v = 0;
}

function createSpringBank() {
  const bank = {};
  for (const [key, cfg] of Object.entries(MAGICAL_TUNING.springs)) {
    bank[key] = createSpring(cfg.omega, cfg.zeta);
  }
  return bank;
}

function resetSpringBank(bank) {
  for (const sp of Object.values(bank)) {
    sp.x = 0;
    sp.v = 0;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2D Transform & Bone Kinematics Helpers
// ─────────────────────────────────────────────────────────────────────────────

function rotatePoint(px, py, cx, cy, angle, out) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dx = px - cx;
  const dy = py - cy;
  out.x = cx + dx * c - dy * s;
  out.y = cy + dx * s + dy * c;
  return out;
}

function evalBoneTransform(px, py, bone, out) {
  const c = Math.cos(bone.rot);
  const s = Math.sin(bone.rot);
  const dx = (px - bone.restX) * bone.scaleX;
  const dy = (py - bone.restY) * bone.scaleY;
  out.x = bone.x + dx * c - dy * s;
  out.y = bone.y + dx * s + dy * c;
  return out;
}

function projectAlongSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const len2 = abx * abx + aby * aby;
  if (len2 < 1e-6) return 0;
  return ((px - ax) * abx + (py - ay) * aby) / len2;
}

/**
 * Exact analytical 2-bone 2D IK solver preserving limb segment lengths and natural elbow bend direction.
 * Guarantees exact identity when target == rest wrist and shoulder == rest shoulder.
 */
function solveTwoBoneIK(shX, shY, tgtX, tgtY, len1, len2, bendSign) {
  const dx = tgtX - shX;
  const dy = tgtY - shY;
  const rawDist = Math.hypot(dx, dy);
  const minDist = Math.max(8, Math.abs(len1 - len2) + 4);
  const maxDist = Math.max(minDist + 1, (len1 + len2) * 0.992);
  const d = clamp(rawDist, minDist, maxDist);
  const baseAng = Math.atan2(dy, dx);
  const cosA = clamp((len1 * len1 + d * d - len2 * len2) / Math.max(1e-6, 2 * len1 * d), -1, 1);
  const ang1 = baseAng + bendSign * Math.acos(cosA);
  const elX = shX + Math.cos(ang1) * len1;
  const elY = shY + Math.sin(ang1) * len1;
  const wrX = shX + Math.cos(baseAng) * d;
  const wrY = shY + Math.sin(baseAng) * d;
  const ang2 = Math.atan2(wrY - elY, wrX - elX);
  return { elX, elY, wrX, wrY, ang1, ang2 };
}

function wrapAngleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// ─────────────────────────────────────────────────────────────────────────────
// Core Magical Rig Engine Instance
// ─────────────────────────────────────────────────────────────────────────────

export function createMagicalRig(rawSpec) {
  const spec = normalizeRigSpec(rawSpec);
  const faceState = createFaceState();
  const springs = createSpringBank();

  const state = {
    timeSec: 0,
    prevYaw: 0,
    prevPitch: 0,
    prevRoll: 0,
    prevBodyX: 0,
    prevBodyZ: 0,
    breezePhase: 0,
    speechEnergy: 0,
    speechPosture: 0,
    override: null,
    // Latest solved pose & metrics for inspection / QA
    pose: {
      yaw: 0,
      pitch: 0,
      roll: 0,
      bodyX: 0,
      bodyY: 0,
      bodyZ: 0,
      breath: 0.5,
      breezeAmp: 1,
      hairSway: 0,
      skirtSway: 0,
      armSwingL: 0,
      armSwingR: 0
    },
    bones: {},
    footDrift: {
      left: { dx: 0, dy: 0 },
      right: { dx: 0, dy: 0 },
      maxDriftPx: 0
    }
  };

  function setPoseOverride(override) {
    if (!override || typeof override !== 'object') {
      state.override = null;
      return;
    }
    state.override = Object.assign({}, override);
    if (state.override.freezePhysics) {
      resetSpringBank(springs);
    }
  }

  function clearPoseOverride() {
    state.override = null;
  }

  function resetPhysics() {
    resetSpringBank(springs);
    state.prevYaw = 0;
    state.prevPitch = 0;
    state.prevRoll = 0;
    state.prevBodyX = 0;
    state.prevBodyZ = 0;
  }

  /**
   * Advance physics & solve full hierarchical 2D bone skeleton for the current frame.
   */
  function update(rawParams, controllerState, dtSec) {
    const p = rawParams || {};
    const cs = controllerState || {};
    const ov = state.override;
    const freezeIdle = Boolean(ov && ov.freezeIdle);
    const freezePhysics = Boolean(ov && ov.freezePhysics);
    state.freezeIdle = freezeIdle;

    const dt = clamp(Number.isFinite(dtSec) ? dtSec : 1 / 60, 0, MAGICAL_TUNING.dtMax);
    if (!freezeIdle && !freezePhysics) {
      state.timeSec += dt;
      state.breezePhase += dt * 1.45;
    } else if (ov && Number.isFinite(ov.timeSec)) {
      state.timeSec = ov.timeSec;
      state.breezePhase = ov.timeSec * 1.45;
    }

    // 1) Resolve facial expression & eye/mouth parameters
    const exprName = (ov && typeof ov.expression === 'string')
      ? ov.expression
      : (cs.expression || 'neutral');

    const hasDirectEyes = ov && (Number.isFinite(ov.eyeOpenL) || Number.isFinite(ov.eyeOpenR) || Number.isFinite(ov.eyeOpen));
    const hasDirectMouth = ov && (Number.isFinite(ov.mouthOpen) || Number.isFinite(ov.mouthForm) || Number.isFinite(ov.mouthWidth));

    const eyeOpenDefault = ov && Number.isFinite(ov.eyeOpen) ? ov.eyeOpen : undefined;
    const eyeOpenL = hasDirectEyes
      ? num(ov.eyeOpenL ?? eyeOpenDefault, 1)
      : (freezeIdle ? 1 : num(p.ParamEyeLOpen, 1));
    const eyeOpenR = hasDirectEyes
      ? num(ov.eyeOpenR ?? eyeOpenDefault, 1)
      : (freezeIdle ? 1 : num(p.ParamEyeROpen, 1));

    const eyeX = ov && Number.isFinite(ov.eyeX)
      ? ov.eyeX
      : (freezeIdle ? 0 : num(p.ParamEyeBallX, 0));
    const eyeY = ov && Number.isFinite(ov.eyeY)
      ? ov.eyeY
      : (freezeIdle ? 0 : num(p.ParamEyeBallY, 0));

    // Voice-only LipSync invariant: mouthOpen comes strictly from audio/manual/override ParamMouthOpenY
    const mouthOpen = ov && Number.isFinite(ov.mouthOpen)
      ? ov.mouthOpen
      : num(p.ParamMouthOpenY, 0);
    const mouthForm = ov && Number.isFinite(ov.mouthForm)
      ? ov.mouthForm
      : (freezeIdle ? 0 : num(p.ParamMouthForm, 0));
    const mouthWidth = ov && Number.isFinite(ov.mouthWidth)
      ? ov.mouthWidth
      : (freezeIdle ? 0 : num(p.ParamMouthWidth, 0));

    updateFaceState(
      faceState,
      {
        expression: exprName,
        eyeOpenL,
        eyeOpenR,
        eyeX,
        eyeY,
        mouthOpen,
        mouthForm,
        mouthWidth,
        directEyeOpen: Boolean(hasDirectEyes),
        directMouth: Boolean(hasDirectMouth)
      },
      dt,
      Boolean(ov && (ov.snapExpression !== false))
    );

    // If QA explicitly picks an expression with freezeIdle=true (and didn't override eyeOpen/gaze),
    // apply that expression's authentic eyeOpenScale & gazeBias cleanly!
    if (ov && freezeIdle && typeof ov.expression === 'string') {
      if (!hasDirectEyes) {
        faceState.eyeOpenL = clamp(faceState.eyeOpenScale, 0, 1);
        faceState.eyeOpenR = clamp(faceState.eyeOpenScale, 0, 1);
      }
      if (!Number.isFinite(ov.eyeX)) faceState.gazeX = clamp(faceState.gazeBiasX, -1, 1);
      if (!Number.isFinite(ov.eyeY)) faceState.gazeY = clamp(faceState.gazeBiasY, -1, 1);
      if (!Number.isFinite(ov.mouthForm)) faceState.mouthForm = clamp(faceState.mouthFormBias, -1, 1);
    }

    // 2) Resolve head & body pose parameters
    const rawYaw = ov && Number.isFinite(ov.yaw)
      ? ov.yaw
      : (freezeIdle ? faceState.headYawBias : num(p.ParamAngleX, 0));
    const rawPitch = ov && Number.isFinite(ov.pitch)
      ? ov.pitch
      : (freezeIdle ? faceState.headPitchBias : num(p.ParamAngleY, 0));
    const rawRoll = ov && Number.isFinite(ov.roll)
      ? ov.roll
      : (freezeIdle ? faceState.headRollBias : num(p.ParamAngleZ, 0));

    // Audio-reactive Cool-Homura speech micro-cadence (strictly 0 when silent or frozen rest!)
    const emphasis = smoothstep(.055, .39, faceState.mouthOpen);
    const speakingNow = emphasis > state.speechEnergy;
    const speechTau = speakingNow ? 0.11 : 0.24;
    if (freezeIdle || freezePhysics) {
      state.speechEnergy = 0;
      state.speechPosture = 0;
    } else if (dt > 0) {
      const a = 1 - Math.exp(-dt / speechTau);
      state.speechEnergy += (emphasis - state.speechEnergy) * a;
      state.speechPosture += (state.speechEnergy - state.speechPosture) * (1 - Math.exp(-dt / .19));
      if (state.speechPosture < 1e-4) state.speechPosture = 0;
      if (state.speechEnergy < 1e-4) state.speechEnergy = 0;
    }
    const spE = state.speechEnergy;
    // Keep a slow shoulder response behind the vocal attack. A held note
    // settles instead of driving a continuous series of nods.
    const accent = spE - state.speechPosture;
    const spPitch = -1.42 * accent + .16 * spE * Math.sin(state.timeSec * 2.1);
    const spRoll = .30 * state.speechPosture * Math.sin(state.timeSec * 1.85 + .7);
    // Speech offsets must never feed back into expression smoothing.
    faceState.speechBrow = .08 * spE + .16 * Math.max(0, accent);
    // Keep a soft fixation while the head turns. Pointer tracking, deliberate
    // glances and explicit QA eye directions take priority over compensation.
    if (spE > 0 && exprName === 'neutral' && !cs.gesture) {
      if (!Number.isFinite(ov?.eyeY)) faceState.gazeY = clamp(faceState.gazeY + .095 * accent, -1, 1);
      if (!Number.isFinite(ov?.eyeX)) {
        const free = 1 - smoothstep(.16, .58, Math.abs(faceState.gazeX));
        const drift = clamp(rawYaw / 20, -1, 1) * .20 * state.speechPosture;
        faceState.gazeX = clamp(faceState.gazeX - drift * free, -1, 1);
      }
    }

    const yaw = clamp(rawYaw, -MAGICAL_TUNING.headYawMaxDeg, MAGICAL_TUNING.headYawMaxDeg);
    const pitch = clamp(rawPitch + spPitch, -MAGICAL_TUNING.headPitchMaxDeg, MAGICAL_TUNING.headPitchMaxDeg);
    const roll = clamp(rawRoll + spRoll, -MAGICAL_TUNING.headRollMaxDeg, MAGICAL_TUNING.headRollMaxDeg);

    const bodyX = clamp(
      ov && Number.isFinite(ov.bodyX) ? ov.bodyX : (freezeIdle ? 0 : num(p.ParamBodyAngleX, 0)),
      -15,
      15
    );
    const bodyY = clamp(
      ov && Number.isFinite(ov.bodyY) ? ov.bodyY : (freezeIdle ? 0 : num(p.ParamBodyAngleY, 0)),
      -15,
      15
    );
    const bodyZ = clamp(
      ov && Number.isFinite(ov.bodyZ) ? ov.bodyZ : (freezeIdle ? 0 : num(p.ParamBodyAngleZ, 0)),
      -15,
      15
    );
    const breath = clamp(
      ov && Number.isFinite(ov.breath) ? ov.breath : (freezeIdle ? 0.5 : num(p.ParamBreath, 0.5)),
      0,
      1
    );

    const breezeAmp = ov && Number.isFinite(ov.breeze)
      ? clamp(ov.breeze, 0, 3)
      : (freezeIdle || freezePhysics ? 0 : clamp(num(p.ParamBreeze, 1), 0, 1));

    const hairSway = ov && Number.isFinite(ov.hairSway) ? clamp(ov.hairSway, -2, 2) : 0;
    const skirtSway = ov && Number.isFinite(ov.skirtSway) ? clamp(ov.skirtSway, -2, 2) : 0;
    const armSwingL = ov && Number.isFinite(ov.armSwingL) ? clamp(ov.armSwingL, -2, 2) : 0;
    const armSwingR = ov && Number.isFinite(ov.armSwingR) ? clamp(ov.armSwingR, -2, 2) : 0;

    state.pose.yaw = yaw;
    state.pose.pitch = pitch;
    state.pose.roll = roll;
    state.pose.bodyX = bodyX;
    state.pose.bodyY = clamp(bodyY + .38 * state.speechPosture, -15, 15);
    state.pose.bodyZ = bodyZ;
    state.pose.breath = breath;
    state.pose.breezeAmp = breezeAmp;
    state.pose.hairSway = hairSway;
    state.pose.skirtSway = skirtSway;
    state.pose.armSwingL = armSwingL;
    state.pose.armSwingR = armSwingR;

    // 3) Step coupled spring-damper physics (sub-stepped for frame-rate independence)
    const hairBackExt = clamp(num(p.ParamHairBack, 0), -1, 1);
    const hairSideExt = clamp(num(p.ParamHairSide, 0), -1, 1);
    const hairFrontExt = clamp(num(p.ParamHairFront, 0), -1, 1);

    // Signature Cool-Homura gesture envelopes (sigh, glance, hair_toss) for expressive dialogue reactions
    let sighEnv = 0;
    let hairTossEnv = 0;
    let glanceEnv = 0;
    let glanceSign = -1;
    if (!freezeIdle && cs.gesture && cs.gesture.type && Number.isFinite(cs.elapsedSec)) {
      const g = cs.gesture;
      const dur = Math.max(0.1, num(g.durationSec, 1.5));
      const u = clamp01((cs.elapsedSec - num(g.startSec, 0)) / dur);
      const inten = clamp(num(g.intensity, 0.7), 0, 1);
      if (u > 0 && u < 1) {
        if (g.type === 'sigh') {
          sighEnv = Math.sin(u * Math.PI) * inten;
        } else if (g.type === 'hair_toss') {
          hairTossEnv = Math.sin(u * Math.PI) * inten;
        } else if (g.type === 'glance') {
          glanceEnv = Math.sin(u * Math.PI) * inten;
          glanceSign = Number.isFinite(g.sign) && g.sign !== 0 ? Math.sign(g.sign) : -1;
        }
      }
    }
    state.sighEnv = sighEnv;
    state.hairTossEnv = hairTossEnv;
    state.glanceEnv = glanceEnv;

    // Enhance glance with crisp Cool-Homura side-eye dart + subtle head turn (strictly 0 outside glance!)
    if (glanceEnv > 1e-4) {
      faceState.gazeX = clamp(faceState.gazeX + glanceSign * glanceEnv * 0.44, -1, 1);
      state.pose.yaw = clamp(
        state.pose.yaw + glanceSign * glanceEnv * 4.8,
        -MAGICAL_TUNING.headYawMaxDeg,
        MAGICAL_TUNING.headYawMaxDeg
      );
    }

    if (freezePhysics) {
      resetSpringBank(springs);
      if (hairSway !== 0) {
        springs.backhairC_mid.x = hairSway * 0.45;
        springs.backhairC_tip.x = hairSway * 0.72;
        springs.backhairL_mid.x = hairSway * 0.48;
        springs.backhairL_tip.x = hairSway * 0.78;
        springs.backhairR_mid.x = hairSway * 0.48;
        springs.backhairR_tip.x = hairSway * 0.78;
        springs.sidelockL_mid.x = hairSway * 0.35;
        springs.sidelockL_tip.x = hairSway * 0.58;
        springs.sidelockR_mid.x = hairSway * 0.35;
        springs.sidelockR_tip.x = hairSway * 0.58;
        springs.bangsC.x = hairSway * 0.25;
        springs.bangsL.x = hairSway * 0.22;
        springs.bangsR.x = hairSway * 0.22;
      }
      if (skirtSway !== 0) {
        springs.skirt.x = skirtSway * 0.65;
        springs.blouseHem.x = skirtSway * 0.48;
        springs.ribbonL.x = skirtSway * 0.45;
        springs.ribbonR.x = skirtSway * 0.45;
      }
      if (armSwingL !== 0) {
        springs.armL.x = armSwingL * 0.78;
        springs.elbowL.x = armSwingL * 0.35;
        springs.wristL.x = armSwingL * 0.20;
      }
      if (armSwingR !== 0) {
        springs.armR.x = armSwingR * 0.78;
        springs.elbowR.x = armSwingR * 0.35;
        springs.wristR.x = armSwingR * 0.20;
      }
      springs.hip.x = clamp((bodyX * 0.042 + bodyZ * 0.032), -1, 1);
    } else if (dt > 0) {
      const limW = MAGICAL_TUNING.angVelLimit;
      const wYaw = clamp((yaw - state.prevYaw) / dt, -limW, limW);
      const wRoll = clamp((roll - state.prevRoll) / dt, -limW, limW);
      const wBodyX = clamp((bodyX - state.prevBodyX) / dt, -limW, limW);
      const wBodyZ = clamp((bodyZ - state.prevBodyZ) / dt, -limW, limW);

      const steps = Math.max(1, Math.ceil(dt / MAGICAL_TUNING.substepMax));
      const h = dt / steps;
      const t = state.timeSec;
      const breeze1 = breezeAmp * (0.14 * Math.sin(t * 1.35) + 0.06 * Math.sin(t * 2.45 + 0.9));
      const breeze2 = breezeAmp * (0.11 * Math.sin(t * 1.18 + 1.2) + 0.05 * Math.cos(t * 2.15));
      const breathWave = (breath - 0.5) * 2;

      for (let s = 0; s < steps; s++) {
        // Hip weight shift spring (strictly body-driven; ambient breeze NEVER moves pelvis/head/legs!)
        const hipTarget = clamp(bodyX * 0.044 + bodyZ * 0.034, -1, 1);
        stepSpring(springs.hip, hipTarget, -wBodyX * 0.015, h);

        // Arms (calm restrained breathing swing + gentle torso follow-through; zero ambient breeze jitter)
        const armTargetL = clamp(
          -bodyZ * 0.025 + breathWave * 0.14 + armSwingL * 0.65,
          -1,
          1
        );
        const armTargetR = clamp(
          -bodyZ * 0.025 - breathWave * 0.14 + armSwingR * 0.65,
          -1,
          1
        );
        stepSpring(springs.armL, armTargetL, -wBodyZ * 0.018 - wBodyX * 0.012, h);
        stepSpring(springs.armR, armTargetR, -wBodyZ * 0.018 + wBodyX * 0.012, h);
        stepSpring(springs.elbowL, springs.armL.x * 0.85 + armSwingL * 0.2, -springs.armL.v * 0.22, h);
        stepSpring(springs.elbowR, springs.armR.x * 0.85 + armSwingR * 0.2, -springs.armR.v * 0.22, h);
        stepSpring(springs.wristL, springs.elbowL.x * 0.9, -springs.elbowL.v * 0.28, h);
        stepSpring(springs.wristR, springs.elbowR.x * 0.9, -springs.elbowR.v * 0.28, h);

        // Capelet & Bow (structured shoulder fabric & tied satin: respond to body lean/inertia, NOT light breeze)
        stepSpring(springs.capelet, -bodyZ * 0.02, -wBodyZ * 0.015 - wBodyX * 0.008, h);
        stepSpring(springs.bowL, -bodyZ * 0.025, -wBodyX * 0.014, h);
        stepSpring(springs.bowR, -bodyZ * 0.025, -wBodyX * 0.014, h);
        // Twin Ribbons (free-hanging satin tails: gentle breeze whisper + body inertia)
        stepSpring(
          springs.ribbonL,
          -bodyZ * 0.045 - roll * 0.015 + breeze1 * 0.16 + skirtSway * 0.45 - sighEnv * 0.14,
          -wBodyX * 0.022 - wYaw * 0.008,
          h
        );
        stepSpring(
          springs.ribbonR,
          -bodyZ * 0.045 - roll * 0.015 + breeze2 * 0.18 + skirtSway * 0.45 + sighEnv * 0.12,
          -wBodyX * 0.022 - wYaw * 0.008,
          h
        );

        // Pleated Skirt & Twin V-Hem micro-lag (driven by body/hip/skirtSway, zero passive hair-breeze flutter)
        stepSpring(
          springs.skirt,
          -bodyZ * 0.042 + springs.hip.x * 0.35 + skirtSway * 0.65,
          -wBodyX * 0.024 - springs.hip.v * 0.35,
          h
        );
        stepSpring(
          springs.blouseHem,
          springs.skirt.x * 0.46 - bodyZ * 0.022,
          -springs.skirt.v * 0.16 - wBodyX * 0.012,
          h
        );

        // Bangs (light crisp front hair)
        const bangTarget = -roll * 0.024 + breeze1 * 0.35 + hairFrontExt * 0.45 + hairSway * 0.3;
        const bangImp = -wYaw * 0.014 - wRoll * 0.018;
        stepSpring(springs.bangsC, bangTarget, bangImp, h);
        stepSpring(springs.bangsL, bangTarget + breeze2 * 0.12, bangImp * 0.9, h);
        stepSpring(springs.bangsR, bangTarget - breeze2 * 0.12, bangImp * 0.9, h);

        // Twin SideLocks (2-segment coupled chains, boosted response to hair_toss)
        const sideTarget = -roll * 0.034 + breeze1 * 0.48 + hairSideExt * 0.78 + hairSway * 0.42;
        const sideImp = -wYaw * 0.018 - wRoll * 0.022 + hairSideExt * 1.1;
        stepSpring(springs.sidelockL_mid, sideTarget + breeze2 * 0.15, sideImp, h);
        stepSpring(springs.sidelockL_tip, springs.sidelockL_mid.x * 1.15 + breeze1 * 0.3, -springs.sidelockL_mid.v * 0.32, h);
        stepSpring(springs.sidelockR_mid, sideTarget - breeze2 * 0.12, sideImp, h);
        stepSpring(springs.sidelockR_tip, springs.sidelockR_mid.x * 1.15 + breeze2 * 0.3, -springs.sidelockR_mid.v * 0.32, h);

        // Long Flowing BackHair (3 coupled 2-segment chains, flowing cascade on hair_toss)
        const backTarget = -roll * 0.036 - bodyZ * 0.03 + breeze1 * 0.72 + hairBackExt * 0.92 + hairSway * 0.55;
        const backImp = -wYaw * 0.022 - wRoll * 0.020 - wBodyX * 0.018 + hairBackExt * 1.35;
        stepSpring(springs.backhairC_mid, backTarget, backImp, h);
        stepSpring(springs.backhairC_tip, springs.backhairC_mid.x * 1.2 + breeze2 * 0.38, -springs.backhairC_mid.v * 0.35, h);
        stepSpring(springs.backhairL_mid, backTarget + breeze2 * 0.25, backImp * 1.05, h);
        stepSpring(springs.backhairL_tip, springs.backhairL_mid.x * 1.24 + breeze1 * 0.48, -springs.backhairL_mid.v * 0.38, h);
        stepSpring(springs.backhairR_mid, backTarget - breeze2 * 0.22, backImp * 1.05, h);
        stepSpring(springs.backhairR_tip, springs.backhairR_mid.x * 1.24 + breeze2 * 0.48, -springs.backhairR_mid.v * 0.38, h);
      }
    }

    state.prevYaw = yaw;
    state.prevPitch = pitch;
    state.prevRoll = roll;
    state.prevBodyX = bodyX;
    state.prevBodyZ = bodyZ;

    // 3b) Natural upper-eyelid vertical gaze coupling + graceful sigh slow eyelid droop:
    // Looking down (eyeY < 0 or pitch < 0) subtly lowers upper lid ~8-12%;
    // sigh softly lowers upper lid ~30%; strictly 0.0 at neutral rest and preserves 0.0 full blink!
    const gazeLidShift = clamp(
      faceState.gazeY * 0.12 + (pitch / 18) * 0.07,
      -0.14,
      0.04
    );
    const sighLidDrop = sighEnv * 0.34;
    const applyGazeCoupling = (openVal) => {
      if (openVal <= 0.06) return openVal;
      return clamp(openVal + gazeLidShift * openVal - sighLidDrop * openVal, 0, 1);
    };
    state.effectiveEyeOpenL = applyGazeCoupling(faceState.eyeOpenL);
    state.effectiveEyeOpenR = applyGazeCoupling(faceState.eyeOpenR);

    // 4) Solve hierarchical 2D bone skeleton
    solveSkeleton();
    return state;
  }

  function solveSkeleton() {
    const j = spec.joints;
    const sc = spec.canvas.scaleY;
    const { yaw, pitch, roll, bodyX, bodyY, bodyZ, breath } = state.pose;
    const b = (breath - 0.5) * 2; // [-1, 1], strictly 0 at breath=0.5

    // Pelvis (ground-pinned leg kinematics drive pelvis shift & subtle arc drop)
    const hipShiftX = clamp(
      springs.hip.x * MAGICAL_TUNING.hipShiftMaxPx * sc,
      -MAGICAL_TUNING.hipShiftMaxPx * sc,
      MAGICAL_TUNING.hipShiftMaxPx * sc
    );
    const legLen = Math.max(300 * sc, j.soleY - j.pelvis.y);
    const arcDrop = (hipShiftX * hipShiftX) / (2 * legLen) * 3.5;
    const hipShiftY = clamp(
      -bodyY * 0.85 * sc - b * 1.4 * sc + arcDrop,
      -MAGICAL_TUNING.hipDropMaxPx * sc,
      MAGICAL_TUNING.hipDropMaxPx * sc
    );
    const hipRoll = clamp(
      springs.hip.x * MAGICAL_TUNING.hipRollMaxRad,
      -MAGICAL_TUNING.hipRollMaxRad,
      MAGICAL_TUNING.hipRollMaxRad
    );

    const pelvisBone = {
      restX: j.pelvis.x,
      restY: j.pelvis.y,
      x: j.pelvis.x + hipShiftX,
      y: j.pelvis.y + hipShiftY,
      rot: hipRoll,
      scaleX: 1,
      scaleY: 1
    };

    // Chest / Upper Spine (child of Pelvis)
    const torsoRoll = hipRoll + bodyZ * MAGICAL_TUNING.torsoRollGain;
    const torsoYawRad = (bodyX / 10) * 0.24;
    const torsoScaleX = (1 + b * MAGICAL_TUNING.breathRibExpand) * Math.cos(torsoYawRad * 0.55);
    const torsoScaleY = 1 + b * 0.004;

    const chestPos = { x: 0, y: 0 };
    evalBoneTransform(j.chest.x, j.chest.y, pelvisBone, chestPos);
    const chestBone = {
      restX: j.chest.x,
      restY: j.chest.y,
      x: chestPos.x + bodyX * MAGICAL_TUNING.torsoShiftXPerDeg * sc,
      y: chestPos.y - bodyY * MAGICAL_TUNING.torsoShiftYPerDeg * sc - b * MAGICAL_TUNING.breathChestLiftPx * sc,
      rot: torsoRoll,
      scaleX: torsoScaleX,
      scaleY: torsoScaleY
    };

    // Head Bone (child of Chest via Neck)
    const headPos = { x: 0, y: 0 };
    evalBoneTransform(j.headPivot.x, j.headPivot.y, chestBone, headPos);
    const headRot = torsoRoll * 0.65 + roll * MAGICAL_TUNING.headRollRadPerDeg;
    const headBone = {
      restX: j.headPivot.x,
      restY: j.headPivot.y,
      x: headPos.x + (yaw / 25) * 7.5 * sc,
      y: headPos.y - (pitch / 18) * 6.0 * sc - b * 1.2 * sc,
      rot: headRot,
      scaleX: 1,
      scaleY: 1
    };

    // Multi-joint Arm Chains (Shoulder -> Elbow -> Wrist -> Hand)
    const sighDrop = (state.sighEnv || 0) * 4.2 * sc;
    const tossLift = (state.hairTossEnv || 0) * 3.0 * sc;
    const speechRes = state.speechPosture * .95 * sc;
    const torsoHalfW = Math.max(60, (spec.byRole.get('torso_blouse')?.box.w || 270) * 0.5);
    const evalShoulderTwistX = (sxPos) => {
      const nx = clamp((sxPos - j.chest.x) / torsoHalfW, -1.5, 1.5);
      return (bodyX / 10) * (1 - nx * nx * 0.35) * 4.5 * sc;
    };
    const buildArmChain = (side, sh, el, wr, hd, armSp, elbowSp, wristSp) => {
      const shPos = { x: 0, y: 0 };
      evalBoneTransform(sh.x, sh.y, chestBone, shPos);
      // Organic breathing lift + torso 2.5D twist lock + sigh shoulder drop + hair_toss poise + speech micro-resonance
      shPos.y += -b * MAGICAL_TUNING.armShoulderBreathPx * sc + sighDrop - (side > 0 ? tossLift : 0) - speechRes;
      shPos.x += side * b * 2.0 * sc + evalShoulderTwistX(sh.x);

      // Upper arm rotation: gentle outward float on inhale + spring pendulum
      const upperRot =
        torsoRoll * 0.75 +
        clamp(
          side * b * 0.018 + armSp.x * MAGICAL_TUNING.armUpperSwingMaxRad,
          -0.14,
          0.14
        );
      const upperBone = {
        restX: sh.x,
        restY: sh.y,
        x: shPos.x,
        y: shPos.y,
        rot: upperRot,
        scaleX: 1,
        scaleY: 1
      };

      const elPos = { x: 0, y: 0 };
      evalBoneTransform(el.x, el.y, upperBone, elPos);
      // Graceful feminine inward forearm flexion + relaxed wrist lag:
      // In PIXI Y-down, outward arm swing is (-side * upperRot > 0);
      // natural elbow flexion curls the forearm gently INWARD (opposite to outward splay)!
      const outward = -side * upperRot;
      const inwardElbowCurl = side * Math.max(0, outward) * 0.52;
      const elbowLag = (elbowSp.x - armSp.x * 0.45) * MAGICAL_TUNING.armElbowBendMaxRad * 0.55;
      const elbowFlex = clamp(
        inwardElbowCurl + elbowLag - side * b * 0.012,
        -0.24,
        0.24
      );
      const forearmRot = upperRot + elbowFlex;
      const forearmBone = {
        restX: el.x,
        restY: el.y,
        x: elPos.x,
        y: elPos.y,
        rot: forearmRot,
        scaleX: 1,
        scaleY: 1
      };

      const wrPos = { x: 0, y: 0 };
      evalBoneTransform(wr.x, wr.y, forearmBone, wrPos);
      // Gentle wrist relaxation counter-curl so fingers drape gracefully
      const wristCurl = -side * Math.max(0, outward) * 0.24;
      const wristLag = (wristSp.x - elbowSp.x * 0.55) * MAGICAL_TUNING.armWristLagMaxRad * 0.55;
      const handRot = forearmRot + clamp(wristCurl + wristLag, -0.26, 0.26);
      const handBone = {
        restX: wr.x,
        restY: wr.y,
        x: wrPos.x,
        y: wrPos.y,
        rot: handRot,
        scaleX: 1,
        scaleY: 1
      };

      return { upper: upperBone, forearm: forearmBone, hand: handBone, sh, el, wr, hd };
    };

    const buildRaisedHairTuckArm = (sh, el, wr, hd, armSp, elbowSp, wristSp) => {
      const shPos = { x: 0, y: 0 };
      evalBoneTransform(sh.x, sh.y, chestBone, shPos);
      shPos.y += -b * MAGICAL_TUNING.armShoulderBreathPx * sc + sighDrop - speechRes;
      shPos.x += -b * 1.6 * sc + evalShoulderTwistX(sh.x);

      // Rest bone geometry & bend sign (elbow bends outward to viewer-left)
      const restAng1 = Math.atan2(el.y - sh.y, el.x - sh.x);
      const restAng2 = Math.atan2(wr.y - el.y, wr.x - el.x);
      const len1 = Math.max(10, Math.hypot(el.x - sh.x, el.y - sh.y));
      const len2 = Math.max(10, Math.hypot(wr.x - el.x, wr.y - el.y));
      const restBaseAng = Math.atan2(wr.y - sh.y, wr.x - sh.x);
      const bendSign = Math.sin(restAng1 - restBaseAng) >= 0 ? 1 : -1;

      // Track the actual temple/hair-tuck contact point (`hd` ABOVE headPivot, NOT `wr` below it!)
      // so ±25° yaw & ±15° roll move the fingertips WITH sidelock_l instead of opposite!
      const headHd = { x: 0, y: 0 };
      evalBoneTransform(hd.x, hd.y, headBone, headHd);
      const yawNormLocal = yaw / 25;
      const pitchNormLocal = pitch / 18;
      // Matching sidelock 2.5D parallax at temple contact height so fingers stay nestled beside sidelock_l
      const paraDx = yawNormLocal * MAGICAL_TUNING.headYawParallaxPx * sc * 0.22;
      const paraDy = -pitchNormLocal * MAGICAL_TUNING.headPitchParallaxPx * sc * 0.20;
      const hdDeltaX = (headHd.x + paraDx) - hd.x;
      const hdDeltaY = (headHd.y + paraDy) - hd.y;

      // Desired hand poise follows head roll smoothly before deriving wrist target
      const fittedGrip = spec.byRole.get('sidelock_l')?.box.w === 148;
      const desiredHandRot = clamp(
        headRot * (fittedGrip ? .93 : .65) + (wristSp.x - elbowSp.x * 0.5) * 0.10 - (state.hairTossEnv || 0) * 0.10,
        -0.40,
        0.40
      );
      const cosH = Math.cos(desiredHandRot);
      const sinH = Math.sin(desiredHandRot);
      const relWrX = wr.x - hd.x;
      const relWrY = wr.y - hd.y;
      const rotWrOffsetX = relWrX * cosH - relWrY * sinH;
      const rotWrOffsetY = relWrX * sinH + relWrY * cosH;

      const tossOutX = -(state.hairTossEnv || 0) * 15 * sc;
      const tossUpY = -(state.hairTossEnv || 0) * 9 * sc;
      const springDx = clamp(armSp.x * 8.5 + (elbowSp.x - armSp.x * 0.5) * 4.5, -14, 14) * sc;
      const springDy = -b * 3.8 * sc + sighDrop * 0.65 - Math.abs(armSp.x) * 2.2 * sc;

      const tgtHdX = hd.x + hdDeltaX * (fittedGrip ? .98 : .76) - (fittedGrip ? 9 * yawNormLocal * sc : 0) + tossOutX + springDx;
      const tgtHdY = hd.y + hdDeltaY * (fittedGrip ? .98 : .76) + tossUpY + springDy;
      const tgtWrX = tgtHdX + rotWrOffsetX;
      const tgtWrY = tgtHdY + rotWrOffsetY;

      // Guarantee 0.000px exact identity at neutral rest
      const isNeutral =
        Math.abs(shPos.x - sh.x) < 1e-6 &&
        Math.abs(shPos.y - sh.y) < 1e-6 &&
        Math.abs(tgtWrX - wr.x) < 1e-6 &&
        Math.abs(tgtWrY - wr.y) < 1e-6 &&
        Math.abs(desiredHandRot) < 1e-6;

      let upperRot = 0;
      let forearmRot = 0;

      if (!isNeutral) {
        const ik = solveTwoBoneIK(shPos.x, shPos.y, tgtWrX, tgtWrY, len1, len2, bendSign);
        upperRot = clamp(wrapAngleDiff(ik.ang1, restAng1), -0.48, 0.48);
        forearmRot = clamp(wrapAngleDiff(ik.ang2, restAng2), -0.56, 0.56);
      }

      const upperBone = {
        restX: sh.x,
        restY: sh.y,
        x: shPos.x,
        y: shPos.y,
        rot: upperRot,
        scaleX: 1,
        scaleY: 1
      };
      // ALWAYS compute elbow & wrist world positions via FK from the clamped parent bone
      // so elbow & wrist centers maintain mathematically exact 0.000px continuity even at IK clamp limits!
      const elPos = { x: el.x, y: el.y };
      if (!isNeutral) {
        evalBoneTransform(el.x, el.y, upperBone, elPos);
      }
      const forearmBone = {
        restX: el.x,
        restY: el.y,
        x: elPos.x,
        y: elPos.y,
        rot: forearmRot,
        scaleX: 1,
        scaleY: 1
      };

      const wrPos = { x: wr.x, y: wr.y };
      if (!isNeutral) {
        evalBoneTransform(wr.x, wr.y, forearmBone, wrPos);
      }

      // Graceful wrist/hand poise: blends temple-roll follow with forearm continuity
      const wristFollow = fittedGrip ? headRot * .93 : headRot * 0.55 + forearmRot * 0.30;
      const wristSpring = (wristSp.x - elbowSp.x * 0.5) * 0.10 - (state.hairTossEnv || 0) * 0.10;
      const handRot = isNeutral ? 0 : clamp(wristFollow + wristSpring, -0.36, 0.36);
      const handBone = {
        restX: wr.x,
        restY: wr.y,
        x: wrPos.x,
        y: wrPos.y,
        rot: handRot,
        scaleX: 1,
        scaleY: 1
      };

      return { upper: upperBone, forearm: forearmBone, hand: handBone, sh, el, wr, hd, raised: true };
    };

    const armL = spec.armLMode === 'raised_hair_tuck'
      ? buildRaisedHairTuckArm(j.shoulderL, j.elbowL, j.wristL, j.handL, springs.armL, springs.elbowL, springs.wristL)
      : buildArmChain(-1, j.shoulderL, j.elbowL, j.wristL, j.handL, springs.armL, springs.elbowL, springs.wristL);
    const armR = buildArmChain(1, j.shoulderR, j.elbowR, j.wristR, j.handR, springs.armR, springs.elbowR, springs.wristR);

    state.bones = {
      pelvis: pelvisBone,
      chest: chestBone,
      head: headBone,
      armL,
      armR,
      hipShiftX,
      hipShiftY,
      hipRoll
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Per-Vertex Deformation Functions (Rest Pose -> Exact Identity!)
  // ───────────────────────────────────────────────────────────────────────────

  const _p0 = { x: 0, y: 0 };
  const _p1 = { x: 0, y: 0 };
  const _p2 = { x: 0, y: 0 };

  /**
   * Transform a head-attached point with TRUE 2.5D depth parallax & cheek/jaw foreshortening.
   */
  function transformHeadPoint(rx, ry, depth, jawForeshorten, out) {
    const { head } = state.bones;
    const { yaw, pitch } = state.pose;
    const sc = spec.canvas.scaleY;
    const fc = spec.faceCenter;

    const yawNorm = yaw / 25;   // [-1.2, +1.2]
    const pitchNorm = pitch / 18;

    let lx = rx;
    let ly = ry;

    // 1) 2.5D spherical depth parallax along face surface
    const paraX = yawNorm * MAGICAL_TUNING.headYawParallaxPx * sc * depth;
    // Pitch: positive pitch = looking UP -> front features move UP (negative Y in canvas)
    const paraY = -pitchNorm * MAGICAL_TUNING.headPitchParallaxPx * sc * depth;
    lx += paraX;
    ly += paraY;

    // 2) Subtle cheek/jaw 2.5D perspective foreshortening when turning yaw
    if (jawForeshorten > 0 && Math.abs(yawNorm) > 1e-5) {
      const nx = clamp((rx - fc.x) / Math.max(40, fc.halfW), -1.5, 1.5);
      const ny = clamp((ry - fc.y) / Math.max(40, fc.halfH), -1.5, 1.5);
      // Side turning away compresses slightly, side turning toward camera rounds slightly
      const sideFactor = 1 - yawNorm * nx * MAGICAL_TUNING.headJawForeshorten * jawForeshorten;
      const cosCompress = 1 - (1 - Math.cos(yawNorm * 0.42)) * 0.55 * jawForeshorten;
      lx = fc.x + (lx - fc.x) * sideFactor * cosCompress;
      // Slight jaw/chin vertical perspective curve
      ly += Math.abs(yawNorm) * (1 - nx * nx * 0.4) * ny * 3.2 * sc * jawForeshorten;
    }

    // 3) Apply hierarchical Head bone (translation + roll)
    evalBoneTransform(lx, ly, head, out);
    return out;
  }

  function curlFingers(distance, length, left, breath, toss, scale, point) {
    const weight = Math.pow(smoothstep(length * .35, length * 1.45, distance), 1.4);
    point.x += (left ? -1 : 1) * (breath * 1.6 + toss * 5.5) * scale * weight;
    point.y -= (breath * 1.4 + toss * 3.8) * scale * weight;
  }

  // One projection for both sides of the pinch. The hand resumes its IK
  // trajectory below the knuckles so the wrist stays joined to the cuff.
  function followPinch(rx, ry, x, y, out) {
    transformHeadPoint(rx, ry, .122, .38, _p1);
    const follow = .84 * (1 - smoothstep(256, 302, ry));
    out.x = lerp(x, _p1.x, follow);
    out.y = lerp(y, _p1.y, follow);
  }

  /**
   * Deform a layer's mesh vertices in artwork canvas coordinates into `meshOut`.
   */
  function deformLayer(layer, meshOut) {
    const { grid, role, box } = layer;
    const n = grid.vertexCount;
    const restX = grid.restX;
    const restY = grid.restY;
    const uArr = grid.u;
    const vArr = grid.v;
    const j = spec.joints;
    const sc = spec.canvas.scaleY;
    const { pelvis, chest, head, armL, armR, hipShiftX, hipShiftY, hipRoll } = state.bones;
    const { yaw, pitch, bodyX, breath, breezeAmp } = state.pose;
    const b = (breath - 0.5) * 2;
    const t = state.timeSec;
    const yawNorm = yaw / 25;

    // Fast path dispatch by semantic role
    if (role === 'leg_l' || role === 'leg_r' || role === 'legs') {
      const side = role === 'leg_l' ? -1 : role === 'leg_r' ? 1 : 0;
      const hipPt = side < 0 ? j.hipL : side > 0 ? j.hipR : j.pelvis;
      const kneePt = side < 0 ? j.kneeL : side > 0 ? j.kneeR : { x: j.pelvis.x, y: (j.pelvis.y + j.soleY) * 0.52 };
      const anklePt = side < 0 ? j.ankleL : side > 0 ? j.ankleR : { x: j.pelvis.x, y: j.soleY - 120 * sc };
      const solePinY = Math.min(j.soleY - MAGICAL_TUNING.solePinBandPx * sc, anklePt.y);
      const topY = Math.min(hipPt.y, box.y + 40 * sc);

      let maxFootDx = 0;
      let maxFootDy = 0;

      for (let i = 0; i < n; i++) {
        const rx = restX[i];
        const ry = restY[i];
        if (ry >= solePinY) {
          // STRICT FLOOR PIN: shoes & ankles NEVER slide or float!
          meshOut[i * 2] = rx;
          meshOut[i * 2 + 1] = ry;
          continue;
        }
        // Smooth weight from 0 at solePinY up to 1 at hip
        const wHip = smoothstep(solePinY, topY, ry);
        // Bell curve peaking at knee height for organic knee flex / contrapposto
        const kneeSpan = Math.max(120 * sc, (solePinY - topY) * 0.42);
        const kneeBell = Math.exp(-Math.pow((ry - kneePt.y) / kneeSpan, 2));

        evalBoneTransform(rx, ry, pelvis, _p0);
        const dxHip = (_p0.x - rx) * wHip;
        const dyHip = (_p0.y - ry) * wHip;

        // Subtle knee flex & contrapposto (unloaded leg softens slightly)
        const contra = clamp(hipShiftX / Math.max(1, MAGICAL_TUNING.hipShiftMaxPx * sc), -1, 1);
        const kneeDx = clamp(hipShiftX * 0.24, -MAGICAL_TUNING.kneeFlexMaxPx * sc, MAGICAL_TUNING.kneeFlexMaxPx * sc) * kneeBell;
        const unloaded = side !== 0 && side * contra < 0 ? Math.abs(contra) : 0;
        const kneeDy = unloaded * 4.5 * sc * kneeBell;

        meshOut[i * 2] = rx + dxHip + kneeDx;
        meshOut[i * 2 + 1] = ry + dyHip + kneeDy;

        if (ry >= anklePt.y) {
          maxFootDx = Math.max(maxFootDx, Math.abs(meshOut[i * 2] - rx));
          maxFootDy = Math.max(maxFootDy, Math.abs(meshOut[i * 2 + 1] - ry));
        }
      }
      if (side < 0) {
        state.footDrift.left = { dx: maxFootDx, dy: maxFootDy };
      } else if (side > 0) {
        state.footDrift.right = { dx: maxFootDx, dy: maxFootDy };
      }
      state.footDrift.maxDriftPx = Math.max(
        state.footDrift.left.dx,
        state.footDrift.left.dy,
        state.footDrift.right.dx,
        state.footDrift.right.dy
      );
      return;
    }

    if (role === 'skirt') {
      const topY = box.y;
      const botY = box.y + box.h;
      const skX = springs.skirt.x;
      const skV = springs.skirt.v;
      const leanActivity = Math.abs(bodyX) * 0.055 + Math.abs(state.pose.bodyZ) * 0.055;
      const motion = clamp(Math.abs(skX) * 1.45 + Math.abs(skV) * 0.38 + leanActivity, 0, 1.6);
      const bodyYawRad = (bodyX / 10) * 0.22;

      for (let i = 0; i < n; i++) {
        const rx = restX[i];
        const ry = restY[i];
        const v = clamp01((ry - topY) / Math.max(1, botY - topY));
        // Top of skirt (v <= 0.08) is strictly welded to pelvis/waist!
        const hemWeight = Math.pow(smoothstep(0.06, 1.0, v), 1.35);
        const rippleWeight = Math.pow(smoothstep(0.28, 1.0, v), 1.6);

        evalBoneTransform(rx, ry, pelvis, _p0);

        const sideNorm = (rx - j.waist.x) / Math.max(40, box.w * 0.5);
        const swingPx = skX * 27 * sc * hemWeight;
        // Two-harmonic secondary sinusoidal cloth ripple along pleated bottom hem (strictly 0 at frozen neutral rest)
        const hasRipple = motion > 1e-4;
        const wavePhase = t * 2.15 + sideNorm * 4.2 - v * 2.5 + skX * 3.2;
        const pleatRippleX = hasRipple
          ? (Math.sin(wavePhase) * 4.2 + Math.sin(wavePhase * 1.75 + 0.8) * 1.6) * sc * rippleWeight * motion
          : 0;
        const pleatRippleY = hasRipple
          ? Math.cos(wavePhase) * 2.1 * sc * rippleWeight * motion
          : 0;
        // Subtle flare when turning or swaying
        const flareX = sideNorm * (Math.abs(skV) * 4.8 + b * 2.2 + (1 - Math.cos(bodyYawRad)) * 10) * sc * hemWeight;
        const liftY = -Math.abs(skX) * 4.5 * sc * hemWeight + pleatRippleY;

        meshOut[i * 2] = _p0.x + swingPx + pleatRippleX + flareX;
        meshOut[i * 2 + 1] = _p0.y + liftY;
      }
      return;
    }

    if (role === 'torso_blouse' || role === 'capelet') {
      const waistY = j.waist.y;
      const chestY = j.chest.y;
      const capeX = springs.capelet.x;
      const hemX = springs.blouseHem.x;
      const hemV = springs.blouseHem.v;
      const bodyYawNorm = bodyX / 10;

      for (let i = 0; i < n; i++) {
        const rx = restX[i];
        const ry = restY[i];
        // Blend smoothly from pelvis at waist/hem to chest at upper torso
        const wChest = smoothstep(waistY + 60 * sc, chestY - 20 * sc, ry);
        evalBoneTransform(rx, ry, pelvis, _p0);
        evalBoneTransform(rx, ry, chest, _p1);
        let x = lerp(_p0.x, _p1.x, wChest);
        let y = lerp(_p0.y, _p1.y, wChest);

        // 2.5D torso twist perspective depth shift
        const nx = clamp((rx - j.chest.x) / Math.max(60, box.w * 0.5), -1.5, 1.5);
        x += bodyYawNorm * (1 - nx * nx * 0.35) * 4.5 * sc * wChest;

        if (role === 'capelet') {
          const capeBottomW = smoothstep(box.y + box.h * 0.2, box.y + box.h, ry);
          // Organic chest-breathing micro-expansion & shoulder settle on sigh (strictly 0 at breath=0.5 rest!)
          const breathExpandX = (rx - j.chest.x) * (b * 0.011);
          const sighY = (state.sighEnv || 0) * 3.2 * sc;
          x += breathExpandX + capeX * 8.5 * sc * capeBottomW;
          y += (-b * 2.4 + sighY) * sc + (-b * 2.0 + Math.abs(capeX) * 1.6) * sc * capeBottomW;
        } else {
          // Double-V blouse hem tips below waist trail smoothly with secondary micro-lag (zero passive breeze jitter!)
          const hemW = Math.pow(smoothstep(waistY - 12 * sc, box.y + box.h, ry), 1.25);
          const vLagX = (hemX * 10.5 + clamp(-hemV * 1.2, -5, 5)) * sc * hemW;
          x += vLagX;
          y -= Math.abs(hemX) * 2.0 * sc * hemW;
        }

        meshOut[i * 2] = x;
        meshOut[i * 2 + 1] = y;
      }
      return;
    }

    if (role === 'bow_knot' || role === 'bow_l' || role === 'bow_r' || role === 'ribbon_l' || role === 'ribbon_r') {
      const isLeft = role.endsWith('_l');
      const isRibbon = role.startsWith('ribbon');
      const isBowWing = role === 'bow_l' || role === 'bow_r';
      const sp = role === 'ribbon_l'
        ? springs.ribbonL
        : role === 'ribbon_r'
          ? springs.ribbonR
          : role === 'bow_l'
            ? springs.bowL
            : springs.bowR;
      const anchor = j.bowPivot;
      const torsoHalfW = Math.max(60, (spec.byRole.get('torso_blouse')?.box.w || 270) * 0.5);
      const bodyYawNorm = bodyX / 10;
      const bowLiftY = -b * 1.9 * sc + (state.sighEnv || 0) * 2.2 * sc;
      const spBow = state.speechPosture * .81 * sc;
      const anchorNx = clamp((anchor.x - j.chest.x) / torsoHalfW, -1.5, 1.5);
      const anchorTwistX = bodyYawNorm * (1 - anchorNx * anchorNx * 0.35) * 4.5 * sc;

      for (let i = 0; i < n; i++) {
        const rx = restX[i];
        const ry = restY[i];
        evalBoneTransform(rx, ry, chest, _p0);
        const nx = clamp((rx - j.chest.x) / torsoHalfW, -1.5, 1.5);
        _p0.x += bodyYawNorm * (1 - nx * nx * 0.35) * 4.5 * sc;

        if (isRibbon) {
          const v = clamp01((ry - anchor.y) / Math.max(40, box.y + box.h - anchor.y));
          const w = Math.pow(smoothstep(0.05, 1.0, v), 1.35);
          const angle = sp.x * 0.16 * w;
          // Phase-staggered traveling wave down the ribbon tail (restrained breeze whisper + body inertia)
          const sidePhase = isLeft ? 0 : 1.15;
          const motionWave = Math.abs(sp.v) * 2.2 * sc * Math.pow(v, 1.5);
          const wave = breezeAmp > 0 || Math.abs(sp.v) > 1e-4
            ? Math.sin(t * 2.45 - v * 3.5 + sidePhase) * (1.8 * sc * breezeAmp + motionWave) * w
            : 0;
          const tipFlutter = breezeAmp > 0
            ? Math.sin(t * 3.9 - v * 5.2 + sidePhase) * 0.65 * sc * Math.pow(v, 2.0) * breezeAmp
            : 0;
          evalBoneTransform(anchor.x, anchor.y, chest, _p1);
          _p1.x += anchorTwistX;
          rotatePoint(_p0.x, _p0.y, _p1.x, _p1.y, angle, _p2);
          meshOut[i * 2] = _p2.x + wave + tipFlutter;
          meshOut[i * 2 + 1] = _p2.y + bowLiftY - spBow - Math.abs(sp.x) * 2.8 * sc * w;
        } else if (isBowWing) {
          const dist = clamp01(Math.abs(rx - anchor.x) / Math.max(20, box.w));
          const bounceY = sp.x * (isLeft ? -5.0 : 5.0) * sc * dist;
          const flutterX = sp.x * 4.5 * sc * dist;
          // Organic chest-breathing rise & delicate wing spread (strictly 0 at breath=0.5!)
          const breathSpreadX = (isLeft ? -1 : 1) * b * 1.6 * sc * dist;
          const breathLiftY = -b * 2.1 * sc + (state.sighEnv || 0) * 2.4 * sc - spBow;
          meshOut[i * 2] = _p0.x + flutterX + breathSpreadX;
          meshOut[i * 2 + 1] = _p0.y + bounceY + breathLiftY;
        } else {
          // bow_knot pinned to chest/collar with subtle breathing rise & speech micro-resonance (0 at rest)
          meshOut[i * 2] = _p0.x;
          meshOut[i * 2 + 1] = _p0.y + bowLiftY - spBow;
        }
      }
      return;
    }

    if (
      role === 'arm_l' || role === 'arm_r' ||
      role === 'upper_arm_l' || role === 'upper_arm_r' ||
      role === 'forearm_l' || role === 'forearm_r' ||
      role === 'hand_l' || role === 'hand_r'
    ) {
      const isLeft = role.endsWith('_l');
      const chain = isLeft ? armL : armR;

      // Dedicated articulated-segment skinning for split layers (symmetric radial + axial elbow/wrist crease weld!)
      const elbowInnerR = 14 * sc;
      const elbowOuterR = 86 * sc;
      const wristBlendR = 36 * sc;
      if (role === 'upper_arm_l' || role === 'upper_arm_r') {
        for (let i = 0; i < n; i++) {
          const rx = restX[i];
          const ry = restY[i];
          const tUpper = projectAlongSegment(rx, ry, chain.sh.x, chain.sh.y, chain.el.x, chain.el.y);
          const elProx = 1 - smoothstep(elbowInnerR, elbowOuterR, Math.hypot(rx - chain.el.x, ry - chain.el.y));
          const wEl = clamp(Math.max(elProx * 0.5, smoothstep(0.76, 1.12, tUpper) * 0.48), 0, 0.5);
          evalBoneTransform(rx, ry, chain.upper, _p0);
          evalBoneTransform(rx, ry, chain.forearm, _p1);
          meshOut[i * 2] = lerp(_p0.x, _p1.x, wEl);
          meshOut[i * 2 + 1] = lerp(_p0.y, _p1.y, wEl);
        }
        return;
      }

      if (role === 'forearm_l' || role === 'forearm_r') {
        for (let i = 0; i < n; i++) {
          const rx = restX[i];
          const ry = restY[i];
          const tFore = projectAlongSegment(rx, ry, chain.el.x, chain.el.y, chain.wr.x, chain.wr.y);
          const elProx = 1 - smoothstep(elbowInnerR, elbowOuterR, Math.hypot(rx - chain.el.x, ry - chain.el.y));
          const wrProx = 1 - smoothstep(0, wristBlendR, Math.hypot(rx - chain.wr.x, ry - chain.wr.y));
          const wEl = clamp(Math.max(elProx * 0.5, (1 - smoothstep(-0.14, 0.20, tFore)) * 0.48), 0, 0.5);
          const wWr = clamp(Math.max(wrProx * 0.48, smoothstep(0.84, 1.12, tFore) * 0.42), 0, 0.48);
          evalBoneTransform(rx, ry, chain.forearm, _p1);
          if (wEl > 1e-4) {
            evalBoneTransform(rx, ry, chain.upper, _p0);
            meshOut[i * 2] = lerp(_p1.x, _p0.x, wEl);
            meshOut[i * 2 + 1] = lerp(_p1.y, _p0.y, wEl);
          } else if (wWr > 1e-4) {
            evalBoneTransform(rx, ry, chain.hand, _p2);
            meshOut[i * 2] = lerp(_p1.x, _p2.x, wWr);
            meshOut[i * 2 + 1] = lerp(_p1.y, _p2.y, wWr);
          } else {
            meshOut[i * 2] = _p1.x;
            meshOut[i * 2 + 1] = _p1.y;
          }
        }
        return;
      }

      if (role === 'hand_l' || role === 'hand_r') {
        const fingerLen = Math.max(30, Math.hypot(chain.hd.x - chain.wr.x, chain.hd.y - chain.wr.y));
        const toss = state.hairTossEnv || 0;
        for (let i = 0; i < n; i++) {
          const rx = restX[i];
          const ry = restY[i];
          const distFromWrist = Math.hypot(rx - chain.wr.x, ry - chain.wr.y);
          evalBoneTransform(rx, ry, chain.hand, _p2);
          let x = _p2.x;
          let y = _p2.y;
          // Smooth radial wrist-cuff weld into forearm (symmetric with forearm_l wWr -> zero cuff separation!)
          const wCuff = (1 - smoothstep(0, wristBlendR, distFromWrist)) * 0.48;
          if (wCuff > 1e-4) {
            evalBoneTransform(rx, ry, chain.forearm, _p1);
            x = lerp(x, _p1.x, wCuff);
            y = lerp(y, _p1.y, wCuff);
          }
          // Delicate finger-tip micro-breathing & hair-brush curl (ZERO ambient breeze response!)
          if (Math.abs(b) > 1e-5 || toss > 1e-4) {
            _p2.x = x;
            _p2.y = y;
            curlFingers(distFromWrist, fingerLen, isLeft, b, toss, sc, _p2);
            x = _p2.x;
            y = _p2.y;
          }
          if (isLeft && box.x === 371 && box.w === 125) {
            // Carry the pinch with the temple, releasing across the palm to the IK wrist.
            followPinch(rx, ry, x, y, _p2);
            x = _p2.x;
            y = _p2.y;
          }
          meshOut[i * 2] = x;
          meshOut[i * 2 + 1] = y;
        }
        return;
      }

      const blendHalf = MAGICAL_TUNING.armSkinBlendPx * sc;

      for (let i = 0; i < n; i++) {
        const rx = restX[i];
        const ry = restY[i];

        // Compute smooth LBS skinning weights along Shoulder -> Elbow -> Wrist -> Hand
        const tUpper = projectAlongSegment(rx, ry, chain.sh.x, chain.sh.y, chain.el.x, chain.el.y);
        const tFore = projectAlongSegment(rx, ry, chain.el.x, chain.el.y, chain.wr.x, chain.wr.y);
        const elDist = Math.hypot(chain.el.x - chain.sh.x, chain.el.y - chain.sh.y);
        const wrDist = Math.hypot(chain.wr.x - chain.el.x, chain.wr.y - chain.el.y);
        const blendEl = clamp(blendHalf / Math.max(60, elDist), 0.14, 0.38);
        const blendWr = clamp(blendHalf * 0.72 / Math.max(50, wrDist), 0.14, 0.36);

        const wFore = smoothstep(1 - blendEl, 1 + blendEl * 0.8, tUpper);
        const wHand = smoothstep(1 - blendWr, 1 + blendWr * 0.8, tFore);

        const weightUpper = 1 - wFore;
        const weightFore = wFore * (1 - wHand);
        const weightHand = wFore * wHand;

        evalBoneTransform(rx, ry, chain.upper, _p0);
        evalBoneTransform(rx, ry, chain.forearm, _p1);
        evalBoneTransform(rx, ry, chain.hand, _p2);

        let x = _p0.x * weightUpper + _p1.x * weightFore + _p2.x * weightHand;
        let y = _p0.y * weightUpper + _p1.y * weightFore + _p2.y * weightHand;

        // Subtle finger relaxation at very tip of hand during breathing
        if (weightHand > 0.25 && Math.abs(b) > 1e-5) {
          const fingerW = smoothstep(chain.wr.y + 20 * sc, chain.hd.y, ry);
          x += (isLeft ? -1 : 1) * b * 1.8 * sc * fingerW;
          y += b * 1.2 * sc * fingerW;
        }

        meshOut[i * 2] = x;
        meshOut[i * 2 + 1] = y;
      }
      return;
    }

    if (role === 'neck') {
      const topY = Math.min(j.headPivot.y, box.y + box.h * 0.22);
      const botY = Math.max(j.neckBase.y, box.y + box.h * 0.82);
      const torsoHalfW = Math.max(60, (spec.byRole.get('torso_blouse')?.box.w || 270) * 0.5);
      const bodyYawNorm = bodyX / 10;

      for (let i = 0; i < n; i++) {
        const rx = restX[i];
        const ry = restY[i];
        const wHead = smoothstep(botY, topY, ry);
        evalBoneTransform(rx, ry, chest, _p0);
        const nx = clamp((rx - j.chest.x) / torsoHalfW, -1.5, 1.5);
        _p0.x += bodyYawNorm * (1 - nx * nx * 0.35) * 4.5 * sc;
        transformHeadPoint(rx, ry, 0.08, 0.25, _p1);
        meshOut[i * 2] = lerp(_p0.x, _p1.x, wHead);
        meshOut[i * 2 + 1] = lerp(_p0.y, _p1.y, wHead);
      }
      return;
    }

    if (role === 'head_base' || role === 'hair_crown' || role === 'headband' || role === 'head_hair_back') {
      // Inner-temple backing (`head_hair_back`) stays strictly inside skull bounds between head_base & crown
      const depth = role === 'head_hair_back' ? clamp(layer.depth, -0.05, 0.14) : layer.depth;
      const fore = role === 'head_base' ? 1.0 : 0.45;
      const jawDrop = role === 'head_base' ? faceState.mouthOpen * 1.4 * sc : 0;

      for (let i = 0; i < n; i++) {
        const rx = restX[i];
        const ry = restY[i];
        transformHeadPoint(rx, ry, depth, fore, _p0);
        // Very subtle chin/jaw drop when mouth opens wide
        const chinW = jawDrop > 0 ? smoothstep(spec.mouth.cy - 10 * sc, box.y + box.h, ry) : 0;
        meshOut[i * 2] = _p0.x;
        meshOut[i * 2 + 1] = _p0.y + jawDrop * chinW;
      }
      return;
    }

    if (role === 'eye_white_l' || role === 'eye_white_r' || role === 'iris_l' || role === 'iris_r') {
      const side = role.endsWith('_l') ? -1 : 1;
      const eye = side < 0 ? spec.eyes.left : spec.eyes.right;
      const depth = layer.depth;
      // Far eye narrows gently on strong 2.5D head yaw turn; shares head_base's jawForeshorten=1.0
      // so eyes stay 100% strictly inside the cheek contour across ±25° yaw / ±18° pitch!
      const perspX = clamp(1 - yawNorm * side * 0.085 - Math.abs(yawNorm) * 0.05, 0.78, 1.06);

      for (let i = 0; i < n; i++) {
        const rx = eye.cx + (restX[i] - eye.cx) * perspX;
        const ry = restY[i];
        transformHeadPoint(rx, ry, depth, 1.0, _p0);
        meshOut[i * 2] = _p0.x;
        meshOut[i * 2 + 1] = _p0.y;
      }
      return;
    }

    if (role === 'upper_lash_l' || role === 'upper_lash_r') {
      const side = role.endsWith('_l') ? -1 : 1;
      const eye = side < 0 ? spec.eyes.left : spec.eyes.right;
      const open = side < 0
        ? (state.effectiveEyeOpenL ?? faceState.eyeOpenL)
        : (state.effectiveEyeOpenR ?? faceState.eyeOpenR);
      const smile = faceState.eyeSmile;
      const depth = layer.depth;
      const perspX = clamp(1 - yawNorm * side * 0.085 - Math.abs(yawNorm) * 0.05, 0.78, 1.06);

      for (let i = 0; i < n; i++) {
        const rx0 = restX[i];
        const ry0 = restY[i];
        const uu = ((rx0 - eye.cx) * side) / Math.max(4, eye.rx);

        // Evaluate EXACT shared eyelid curve (including expression lidTilt) at rest vs current!
        const restCurve = computeEyelidCurves(1.0, 0, uu, eye.closeBase, 0);
        const curCurve = computeEyelidCurves(open, smile, uu, eye.closeBase, faceState.lidTilt);
        const deltaY = (curCurve.lashTop - restCurve.lashTop) * eye.ry;

        const rx = eye.cx + (rx0 - eye.cx) * perspX;
        const ry = ry0 + deltaY;
        transformHeadPoint(rx, ry, depth, 1.0, _p0);
        meshOut[i * 2] = _p0.x;
        meshOut[i * 2 + 1] = _p0.y;
      }
      return;
    }

    if (role === 'brow_l' || role === 'brow_r') {
      const side = role.endsWith('_l') ? -1 : 1;
      const faceBaseDepth = spec.byRole.get('head_base')?.depth ?? 0.10;
      const depth = Math.min(layer.depth, faceBaseDepth + 0.035);
      const perspX = clamp(1 - yawNorm * side * 0.075, 0.82, 1.06);
      const eye = side < 0 ? spec.eyes.left : spec.eyes.right;

      for (let i = 0; i < n; i++) {
        const off = computeBrowOffset(faceState, side, uArr[i], sc);
        const rx = eye.cx + (restX[i] + off.dx - eye.cx) * perspX;
        const ry = restY[i] + off.dy;
        transformHeadPoint(rx, ry, depth, 1.0, _p0);
        meshOut[i * 2] = _p0.x;
        meshOut[i * 2 + 1] = _p0.y;
      }
      return;
    }

    if (role === 'mouth_closed' || role === 'mouth_open') {
      const faceBaseDepth = spec.byRole.get('head_base')?.depth ?? 0.10;
      const depth = Math.min(layer.depth, faceBaseDepth + 0.04);
      const shape = computeVisemeShape(faceState.mouthOpen, faceState.mouthForm, faceState.mouthWidth);
      const mc = spec.mouth;

      for (let i = 0; i < n; i++) {
        let rx = restX[i];
        let ry = restY[i];
        if (role === 'mouth_closed' && Math.abs(shape.form) > 1e-4) {
          // Gently curve & width-modulate closed lip for soft smile / serious / uneasy expressions
          const nx = clamp((rx - mc.cx) / Math.max(7, mc.halfW * 0.65), -1.35, 1.35);
          rx = mc.cx + (rx - mc.cx) * (1 + shape.form * 0.08);
          ry -= shape.cornerLift * (nx * nx) * sc;
        }
        transformHeadPoint(rx, ry, depth, 1.0, _p0);
        meshOut[i * 2] = _p0.x;
        meshOut[i * 2 + 1] = _p0.y;
      }
      return;
    }

    if (role === 'bangs_c' || role === 'bangs_l' || role === 'bangs_r') {
      const sp = role === 'bangs_c' ? springs.bangsC : role === 'bangs_l' ? springs.bangsL : springs.bangsR;
      const crownDepth = spec.byRole.get('hair_crown')?.depth ?? 0.16;
      const targetDepth = layer.depth;
      const topY = box.y;
      const botY = box.y + box.h;
      const phaseOff = role === 'bangs_c' ? 0 : role === 'bangs_l' ? -0.7 : 0.7;

      // The two fine tips over the far eye meet the upper lash at rest.
      // Match its projection during turns, without inheriting blink travel.
      const overEye = role === 'bangs_r' && box.x === 617 && box.w === 75;
      const lashDepth = spec.byRole.get('upper_lash_r')?.depth ?? targetDepth;
      const eyeX = spec.eyes.right.cx;
      const eyeScale = clamp(1 - yawNorm * .085 - Math.abs(yawNorm) * .05, .78, 1.06);

      for (let i = 0; i < n; i++) {
        const rx = restX[i];
        const ry = restY[i];
        const v = clamp01((ry - topY) / Math.max(1, botY - topY));
        // Root (v <= 0.16) stays pinned rigidly to hair_crown/headband (zero root slip!)
        const w = Math.pow(smoothstep(0.14, 1.0, v), 1.5);
        const rootBlend = Math.pow(smoothstep(0.06, 0.72, v), 1.4);
        const effDepth = lerp(crownDepth, targetDepth, rootBlend);

        transformHeadPoint(rx, ry, effDepth, lerp(0.45, 0.25, rootBlend), _p0);
        const swayX = sp.x * 22 * sc * w;
        const flutter = breezeAmp > 0
          ? Math.sin(t * 2.6 + phaseOff - v * 2.1) * 2.4 * sc * w * breezeAmp
          : 0;
        const liftY = -Math.abs(sp.x) * 3.2 * sc * w;

        const tip = overEye ? smoothstep(137, 201, ry) * (1 - smoothstep(661, 684, rx)) : 0;
        if (tip > 0) {
          transformHeadPoint(eyeX + (rx - eyeX) * eyeScale, ry, lashDepth, 1, _p1);
          _p0.x = lerp(_p0.x, _p1.x, tip * .97);
          _p0.y = lerp(_p0.y, _p1.y, tip * .97);
        }
        meshOut[i * 2] = _p0.x + (swayX + flutter) * (1 - .89 * tip);
        meshOut[i * 2 + 1] = _p0.y + liftY * (1 - .78 * tip);
      }
      return;
    }

    if (role === 'sidelock_l' || role === 'sidelock_r') {
      const isLeft = role === 'sidelock_l';
      const spMid = isLeft ? springs.sidelockL_mid : springs.sidelockR_mid;
      const spTip = isLeft ? springs.sidelockL_tip : springs.sidelockR_tip;
      const faceBox = spec.byRole.get('head_base')?.box;
      const calibrated = faceBox && jawGuides[faceBox.w+'x'+faceBox.h];
      const crownDepth = spec.byRole.get('hair_crown')?.depth ?? 0.16;
      const targetDepth = layer.depth;
      const topY = box.y;
      const botY = box.y + box.h;

      const tucked = isLeft && spec.armLMode === 'raised_hair_tuck' && box.w === 148;
      const fingerLength = tucked
        ? Math.max(30, Math.hypot(armL.hd.x-armL.wr.x, armL.hd.y-armL.wr.y)) : 0;

      for (let i = 0; i < n; i++) {
        const rx = restX[i];
        const ry = restY[i];
        const v = clamp01((ry - topY) / Math.max(1, botY - topY));
        // Pin v=0 root to hair_crown and keep eye-level temple zone (v < 0.45) calm against spring sway
        // so sidelocks NEVER peel away from temples/eyes, while lower hanging strands still sway gracefully!
        const rootBlend = Math.pow(smoothstep(0.08, 0.68, v), 1.4);
        const effDepth = lerp(crownDepth, targetDepth, rootBlend);
        const wMid = Math.pow(smoothstep(0.38, 0.84, v), 1.4);
        const wTip = Math.pow(smoothstep(0.56, 1.0, v), 1.5);

        // Share the cheek projection through temple contact. Release the free tips.
        const templeDistance = Math.abs(rx-spec.faceCenter.x)/spec.faceCenter.halfW;
        const contact = Number(!!calibrated)*smoothstep(.12,.30,v)*(1-smoothstep(.49,.76,v))*
          (1-smoothstep(1.06,1.47,templeDistance));
        const surface = spec.byRole.get('head_base')?.depth ?? .10;
        transformHeadPoint(rx, ry, lerp(effDepth,surface+.016,contact),
          lerp(lerp(.45,.22,rootBlend),1.,contact), _p0);
        const swayX = (spMid.x * 20 * wMid + spTip.x * 22 * wTip) * sc * (1-.9*contact);
        const wave = breezeAmp > 0
          ? Math.sin(t * 2.1 - v * 2.9 + (isLeft ? 0 : 1.3)) * 3.4 * sc * wTip * breezeAmp
          : 0;
        const liftY = (isLeft ? -1 : 1) * spMid.x * 4.0 * sc * wTip;

        let grip=0;
        if (tucked) {
          // Same hand transform in the pinch zone, with free roots and tips.
          grip=smoothstep(30,106,ry-box.y)*(1-smoothstep(225,282,ry-box.y))
            *(1-smoothstep(59,81,rx-box.x));
          if (grip > 0) {
            evalBoneTransform(rx,ry,armL.hand,_p2);
            const distance = Math.hypot(rx-armL.wr.x, ry-armL.wr.y);
            curlFingers(distance, fingerLength, true, b, state.hairTossEnv || 0, sc, _p2);
            followPinch(rx, ry, _p2.x, _p2.y, _p2);
          }
        }
        meshOut[i * 2] = lerp(_p0.x + swayX + wave,_p2.x,grip);
        meshOut[i * 2 + 1] = lerp(_p0.y + liftY,_p2.y,grip);
      }
      return;
    }

    if (role === 'backhair_c' || role === 'backhair_l' || role === 'backhair_r' || role === 'backhair_tips') {
      const spMid = role === 'backhair_l'
        ? springs.backhairL_mid
        : role === 'backhair_r'
          ? springs.backhairR_mid
          : springs.backhairC_mid;
      const spTip = role === 'backhair_l'
        ? springs.backhairL_tip
        : role === 'backhair_r'
          ? springs.backhairR_tip
          : springs.backhairC_tip;
      const crownDepth = spec.byRole.get('hair_crown')?.depth ?? 0.16;
      const lowerDepth = layer.depth;
      const topY = Math.min(j.headPivot.y - 120 * sc, box.y);
      const botY = box.y + box.h;
      const phaseOff = role === 'backhair_l' ? -0.9 : role === 'backhair_r' ? 0.9 : 0;

      // Upper skull & temple region stays rigidly locked to hair_crown (zero right-temple detached stick
      // or staircase step during head yaw/roll!); counter-parallax & sway engage ONLY below shoulders!
      const isWindSweptSide = spec.armLMode === 'raised_hair_tuck' && (role === 'backhair_l' || role === 'backhair_r');
      const shoulderStartY = j.headPivot.y + (
        isWindSweptSide && role === 'backhair_l' ? 38 * sc : 28 * sc
      );
      const shoulderEndY = j.chest.y + (isWindSweptSide && role === 'backhair_l' ? 115 * sc : 95 * sc);
      const rootPx = layer.pivot ? layer.pivot.x : j.headPivot.x;
      const rootPy = layer.pivot ? layer.pivot.y : j.headPivot.y;
      const maxRadial = Math.max(220 * sc, Math.hypot(box.w, box.h) * 0.85);

      for (let i = 0; i < n; i++) {
        const rx = restX[i];
        const ry = restY[i];
        const vVert = clamp01((ry - topY) / Math.max(1, botY - topY));
        const radialDist = Math.hypot(rx - rootPx, ry - rootPy);
        const v = isWindSweptSide ? Math.max(vVert, clamp01(radialDist / maxRadial)) : vVert;
        // Anchor left temple + raised-hand/arm contact zone smoothly to head/crown;
        // release wind-swept sway ONLY on the free outer hair tips well past the raised arm!
        const outwardLock = isWindSweptSide && role === 'backhair_l'
          ? smoothstep(235 * sc, 390 * sc, j.headPivot.x - rx) *
            smoothstep(145 * sc, 315 * sc, radialDist) *
            smoothstep(j.headPivot.y - 5 * sc, j.headPivot.y + 95 * sc, ry)
          : 0;
        const belowSkull = Math.max(smoothstep(shoulderStartY, shoulderEndY, ry), outwardLock);

        // Lock upper crown & temple depth + head-bone weight 100% to hair_crown while belowSkull == 0!
        const effDepth = lerp(crownDepth, lowerDepth, belowSkull);
        const effFore = lerp(0.45, 0.10, belowSkull);

        const wHead = 1 - smoothstep(0.32, 0.78, vVert) * belowSkull;
        transformHeadPoint(rx, ry, effDepth, effFore, _p0);
        evalBoneTransform(rx, ry, chest, _p1);
        let x = lerp(_p1.x, _p0.x, wHead);
        let y = lerp(_p1.y, _p0.y, wHead);

        const wMid = smoothstep(0.22, 0.68, v) * belowSkull;
        const wTip = Math.pow(smoothstep(0.38, 1.0, v), 1.32) * belowSkull;
        const flowGain = 1.0;

        const swayX = (spMid.x * 36 * wMid + spTip.x * 48 * wTip) * sc * flowGain;
        const whipX = clamp(-spTip.v * 6.5, -24, 24) * sc * wTip * flowGain;
        const windWave = breezeAmp > 0
          ? (Math.sin(t * 1.75 - v * 3.4 + phaseOff) * 9.5 + Math.sin(t * 2.85 - v * 4.8) * 3.6) * sc * wTip * breezeAmp * flowGain
          : 0;
        const liftY = (-Math.abs(spTip.x) * 8.5 * sc * wTip + (breezeAmp > 0 ? Math.cos(t * 1.75 - v * 3.0 + phaseOff) * 3.8 * sc * wTip * breezeAmp : 0)) * flowGain;

        // Extend only the hidden inner lock behind the raised arm. Its outer
        // neighbour can otherwise separate from the cape during opposing rolls.
        const overlap = role === 'backhair_c' && box.w === 309 && box.h === 582
          ? 31 * smoothstep(0, 23, Math.abs(_p0.x - _p1.x)) * (1 - smoothstep(0, 110, rx - box.x)) * smoothstep(25, 105, ry - box.y)
            * (1 - smoothstep(205, 290, ry - box.y))
          : 0;
        meshOut[i * 2] = x + swayX + whipX + windWave - overlap;
        meshOut[i * 2 + 1] = y + liftY;
      }
      return;
    }

    // Fallback for any custom/unknown layer: follow chest bone cleanly
    for (let i = 0; i < n; i++) {
      evalBoneTransform(restX[i], restY[i], chest, _p0);
      meshOut[i * 2] = _p0.x;
      meshOut[i * 2 + 1] = _p0.y;
    }
  }

  /**
   * Sync facial shader uniforms for eye sclera, iris, lash, and mouth layers.
   */
  function syncLayerShader(layer) {
    const shader = layer.display && layer.display.shader;
    if (!shader || !shader.uniforms) return;
    const u = shader.uniforms;
    const role = layer.role;

    const liveShimmer =
      !state.freezeIdle && state.pose.breezeAmp > 0
        ? (0.5 + 0.5 * Math.sin(state.timeSec * 2.3 + faceState.gazeX * 1.6)) *
          clamp(state.pose.breezeAmp, 0, 1)
        : 0;

    if (role === 'eye_white_l' || role === 'iris_l' || role === 'upper_lash_l') {
      if (u.uEyeState) {
        u.uEyeState[0] = state.effectiveEyeOpenL ?? faceState.eyeOpenL;
        u.uEyeState[1] = faceState.gazeX;
        u.uEyeState[2] = faceState.gazeY;
        u.uEyeState[3] = faceState.eyeSmile;
      }
      if ('uLidTilt' in u) {
        u.uLidTilt = faceState.lidTilt;
      }
      if ('uShimmer' in u) {
        u.uShimmer = role === 'iris_l' ? liveShimmer : 0;
      }
    } else if (role === 'eye_white_r' || role === 'iris_r' || role === 'upper_lash_r') {
      if (u.uEyeState) {
        u.uEyeState[0] = state.effectiveEyeOpenR ?? faceState.eyeOpenR;
        u.uEyeState[1] = faceState.gazeX;
        u.uEyeState[2] = faceState.gazeY;
        u.uEyeState[3] = faceState.eyeSmile;
      }
      if ('uLidTilt' in u) {
        u.uLidTilt = faceState.lidTilt;
      }
      if ('uShimmer' in u) {
        u.uShimmer = role === 'iris_r' ? liveShimmer : 0;
      }
    } else if (role === 'brow_l' || role === 'brow_r') {
      // Complementary alpha balancing between brow (behind bangs) and brow_over (above bangs):
      // At neutral rest: under=1.0, over=0.0 (100% original fidelity).
      // On expressive poses: over ramps to ~0.58 while under fades to ~0.58 so open bang gaps
      // never double-stack thickness/darkness!
      const browActivity =
        Math.abs(faceState.browY) +
        Math.abs(faceState.browInnerY) +
        Math.abs(faceState.browOuterY) +
        Math.abs(faceState.browAngle);
      const overAlpha = clamp(browActivity * 1.15, 0, FACE_TUNING.browOverBangsAlpha);
      if (layer.id && layer.id.endsWith('_over')) {
        u.uAlpha = overAlpha;
      } else {
        u.uAlpha = clamp(1.0 - overAlpha * 0.72, 0.35, 1.0);
      }
    } else if (role === 'hair_crown' || role === 'bangs_c' || role === 'bangs_l' || role === 'bangs_r') {
      // Subtle 2.5D yaw/pitch-driven anime hair specular sheen:
      // Strictly 0 when facing forward (preserves 100% original hair warmth/color!), glides gently only on head turns.
      if (u.uSheenState) {
        const yawN = state.pose.yaw / 25;
        const pitchN = state.pose.pitch / 18;
        const turnMag = Math.hypot(yawN, pitchN);
        const sheenStrength = turnMag > 0.08 ? clamp((turnMag - 0.08) * 0.88, 0, 0.85) : 0;
        u.uSheenState[0] = yawN;
        u.uSheenState[1] = pitchN;
        u.uSheenState[2] = sheenStrength;
        u.uSheenState[3] = state.timeSec;
      }
    } else if (role === 'mouth_closed' || role === 'mouth_open') {
      const shape = computeVisemeShape(faceState.mouthOpen, faceState.mouthForm, faceState.mouthWidth);
      if (u.uMouthState) {
        u.uMouthState[0] = shape.open;
        u.uMouthState[1] = shape.form;
        u.uMouthState[2] = shape.width;
        u.uMouthState[3] = shape.closedAlpha;
      }
      if (u.uMouthDetail) {
        u.uMouthDetail[0] = shape.widthScale;
        u.uMouthDetail[1] = shape.heightScale;
        u.uMouthDetail[2] = shape.teethAlpha;
        u.uMouthDetail[3] = shape.tongueAlpha;
      }
    }
  }

  function getMetrics() {
    const springSnapshot = {};
    for (const [k, sp] of Object.entries(springs)) {
      springSnapshot[k] = { x: Number(sp.x.toFixed(4)), v: Number(sp.v.toFixed(4)) };
    }
    return {
      version: spec.version,
      canvasSize: { width: spec.canvas.width, height: spec.canvas.height },
      layerCount: spec.layers.length,
      footDrift: {
        left: { dx: Number(state.footDrift.left.dx.toFixed(4)), dy: Number(state.footDrift.left.dy.toFixed(4)) },
        right: { dx: Number(state.footDrift.right.dx.toFixed(4)), dy: Number(state.footDrift.right.dy.toFixed(4)) },
        maxDriftPx: Number(state.footDrift.maxDriftPx.toFixed(4))
      },
      headPose: {
        yaw: Number(state.pose.yaw.toFixed(3)),
        pitch: Number(state.pose.pitch.toFixed(3)),
        roll: Number(state.pose.roll.toFixed(3))
      },
      bodyPose: {
        bodyX: Number(state.pose.bodyX.toFixed(3)),
        bodyY: Number(state.pose.bodyY.toFixed(3)),
        bodyZ: Number(state.pose.bodyZ.toFixed(3)),
        breath: Number(state.pose.breath.toFixed(4)),
        hipShiftX: Number((state.bones.hipShiftX || 0).toFixed(3)),
        hipShiftY: Number((state.bones.hipShiftY || 0).toFixed(3))
      },
      faceState: {
        expression: faceState.expression,
        eyeOpenL: Number((state.effectiveEyeOpenL ?? faceState.eyeOpenL).toFixed(4)),
        eyeOpenR: Number((state.effectiveEyeOpenR ?? faceState.eyeOpenR).toFixed(4)),
        gazeX: Number(faceState.gazeX.toFixed(4)),
        gazeY: Number(faceState.gazeY.toFixed(4)),
        mouthOpen: Number(faceState.mouthOpen.toFixed(4)),
        mouthForm: Number(faceState.mouthForm.toFixed(4)),
        mouthWidth: Number(faceState.mouthWidth.toFixed(4)),
        speechBrow: Number((faceState.speechBrow || 0).toFixed(4)),
        speechEnergy: Number((state.speechEnergy || 0).toFixed(4))
      },
      springs: springSnapshot
    };
  }

  return {
    spec,
    faceState,
    springs,
    state,
    update,
    deformLayer,
    syncLayerShader,
    setPoseOverride,
    clearPoseOverride,
    resetPhysics,
    getMetrics
  };
}

/**
 * Build the PIXI layer descriptor list from `spec` and loaded textures map
 * (`Map<layerId, PIXI.Texture>`), wiring custom facial shaders for eyes & mouth.
 */
export function buildMagicalLayers(PIXI, spec, texturesById) {
  const result = [];
  const scleraLayerL = spec.byRole.get('eye_white_l');
  const scleraLayerR = spec.byRole.get('eye_white_r');
  const scleraTexL = scleraLayerL ? texturesById.get(scleraLayerL.id) : null;
  const scleraTexR = scleraLayerR ? texturesById.get(scleraLayerR.id) : null;

  let hasOpenMouthLayer = false;

  for (let i = 0; i < spec.layers.length; i++) {
    const def = spec.layers[i];
    const texture = texturesById.get(def.id);
    if (!texture || !texture.valid) continue;

    // Disable NPOT mipmaps (MIPMAP_MODES.OFF) with 2x-3x supersampled canvas to keep
    // 1px anime lineart, warm skin tones, and iris catchlights razor-crisp with zero mipmap darkening!
    if (texture.baseTexture && typeof texture.baseTexture.setStyle === 'function') {
      texture.baseTexture.setStyle(PIXI.SCALE_MODES.LINEAR, PIXI.MIPMAP_MODES.OFF);
    }

    const { x, y, w, h } = def.box;
    const role = def.role;
    const plate=texturesById.get('originalPlate');
    const detail=plate?{plate,rect:[x,y,w,h],ink:texturesById.get('tuckInk')}:null;
    const tucked=spec.armLMode==='raised_hair_tuck' ? detail : null;
    let shader = null;

    if (role === 'head_base') {
      shader = createJawShader(PIXI,texture,detail);
    } else if (role==='hand_l' && w===125 && h===177 && spec.armLMode==='raised_hair_tuck') {
      shader = createTuckHandShader(PIXI,texture,detail);
    } else if (role==='backhair_r' && ((w===374 && h===900) || (w===320 && h===748))) {
      shader = createBackLockShader(PIXI,texture);
    } else if (role==='backhair_c' && ((w===309 && h===582) || (w===359 && h===677))) {
      shader = createNapeShader(PIXI,texture,detail);
    } else if (role==='backhair_l' && ((w===373 && h===544) || (w===289 && h===746))) {
      shader = createRaisedHairShader(PIXI,texture);
    } else if (role==='sidelock_l' && texture.width===148 && texture.height===355) {
      shader = createTempleShader(PIXI,texture,false,detail);
    } else if (role==='sidelock_r' && texture.width===137 && texture.height===347) {
      shader = createTempleShader(PIXI,texture,true,detail);
    } else if (role==='upper_arm_l' && w===203 && h===175) {
      shader = createTrimShader(PIXI,texture,tucked);
    } else if (role==='forearm_l' && w===157 && h===242 && tucked) {
      shader = createTrimShader(PIXI,texture,tucked);
    } else if (role==='capelet' && ((w===327 && h===163) || (w===391 && h===194))) {
      shader = createTrimShader(PIXI,texture,detail);
    } else if (['bow_knot','bow_l','bow_r'].includes(role) && [31,34,58,60,69,77].includes(w)) {
      shader = createBowShader(PIXI,texture,role,detail);
    } else if ((role==='ribbon_l'||role==='ribbon_r') && [99,113,51,58].includes(w)) {
      shader = createRibbonShader(PIXI,texture,role==='ribbon_l',tucked);
    } else if ((role==='sidelock_l' && w===159 && h===401)||(role==='sidelock_r' && w===149 && h===402)) {
      shader = createTempleShader(PIXI,texture,role==='sidelock_r',detail);
    } else if (role==='neck' || role==='torso_blouse') {
      shader = createCollarShader(PIXI,texture,role==='neck',detail);
    } else if (role === 'eye_white_l' || role === 'eye_white_r') {
      const side = role === 'eye_white_l' ? -1 : 1;
      const eye = side < 0 ? spec.eyes.left : spec.eyes.right;
      shader = createMagicalEyeShader(PIXI, {
        texture,
        maskTexture: texture,
        layerRect: [x, y, w, h],
        maskRect: [x, y, w, h],
        eyeGeom: [eye.cx, eye.cy, eye.rx, eye.ry],
        side,
        isIris: false,
        closeBase: eye.closeBase,
        gazeRange: eye.gazeRange
      });
    } else if (role === 'iris_l' || role === 'iris_r') {
      const side = role === 'iris_l' ? -1 : 1;
      const eye = side < 0 ? spec.eyes.left : spec.eyes.right;
      const maskLayer = side < 0 ? scleraLayerL : scleraLayerR;
      const maskTex = side < 0 ? scleraTexL : scleraTexR;
      const mBox = maskLayer ? maskLayer.box : def.box;
      // Render quad spans union(iris, sclera) so full gaze travel never clips at iris quad edges!
      const qx0 = Math.min(x, mBox.x) - 4;
      const qy0 = Math.min(y, mBox.y) - 4;
      const qx1 = Math.max(x + w, mBox.x + mBox.w) + 4;
      const qy1 = Math.max(y + h, mBox.y + mBox.h) + 4;
      const qw = Math.max(1, qx1 - qx0);
      const qh = Math.max(1, qy1 - qy0);
      shader = createMagicalEyeShader(PIXI, { detail,
        texture,
        maskTexture: maskTex || texture,
        layerRect: [qx0, qy0, qw, qh],
        texRect: [x, y, w, h],
        maskRect: [mBox.x, mBox.y, mBox.w, mBox.h],
        eyeGeom: [eye.cx, eye.cy, eye.rx, eye.ry],
        side,
        isIris: true,
        closeBase: eye.closeBase,
        gazeRange: eye.gazeRange
      });
      result.push({
        id: def.id,
        role,
        group: 'magical',
        texture,
        shader,
        x: qx0,
        y: qy0,
        width: qw,
        height: qh,
        pivot_x: def.pivot.x,
        pivot_y: def.pivot.y,
        z_order: def.zOrder,
        depth: def.depth,
        segments: def.segments
      });
      continue;
    } else if (role === 'upper_lash_l' || role === 'upper_lash_r') {
      shader = createMagicalLashShader(PIXI, { texture, detail });
    } else if (role === 'brow_l' || role === 'brow_r') {
      // Complementary alpha shader on underlying brow (1.0 at rest, balanced down when brow_over fades in)
      shader = createMagicalBrowOverShader(PIXI, { texture, alpha: 1.0 });
    } else if (role === 'hair_crown' || role === 'bangs_c' || role === 'bangs_l' || role === 'bangs_r') {
      // Subtle 2.5D yaw/pitch-driven anime hair sheen (100% pass-through at neutral rest!)
      shader = createMagicalHairShader(PIXI, { detail,
        texture,
        layerRect: [x, y, w, h],
        headCenter: [spec.faceCenter.x, spec.faceCenter.y]
      });
    } else if (role === 'mouth_closed') {
      const m = spec.mouth;
      shader = createMagicalMouthShader(PIXI, { detail,
        texture,
        layerRect: [x, y, w, h],
        texRect: [x, y, w, h],
        mouthGeom: [m.cx, m.cy, m.halfW, m.maxOpenH],
        isOpenLayer: false,
        hasOpenTexture: false
      });
    } else if (role === 'mouth_open') {
      hasOpenMouthLayer = true;
      const m = spec.mouth;
      // Ensure generous box around mouth center so all 6 visemes never clip at edges
      const padW = Math.max(w * 2.0, m.halfW * 4.4);
      const padH = Math.max(h * 1.9, m.maxOpenH * 2.8);
      const ox = m.cx - padW * 0.5;
      const oy = m.cy - padH * 0.45;
      shader = createMagicalMouthShader(PIXI, {
        texture,
        layerRect: [ox, oy, padW, padH],
        texRect: [x, y, w, h],
        mouthGeom: [m.cx, m.cy, m.halfW, m.maxOpenH],
        isOpenLayer: true,
        hasOpenTexture: true
      });
      result.push({
        id: def.id,
        role,
        group: 'magical',
        texture,
        shader,
        x: ox,
        y: oy,
        width: padW,
        height: padH,
        pivot_x: def.pivot.x,
        pivot_y: def.pivot.y,
        z_order: def.zOrder,
        depth: def.depth,
        segments: def.segments
      });
      continue;
    }

    result.push({
      id: def.id,
      role,
      group: 'magical',
      texture,
      shader,
      x,
      y,
      width: w,
      height: h,
      pivot_x: def.pivot.x,
      pivot_y: def.pivot.y,
      z_order: def.zOrder,
      depth: def.depth,
      segments: def.segments
    });

    // Add translucent brow-over-bangs companion pass so expressive brows read cleanly through bangs
    if (role === 'brow_l' || role === 'brow_r') {
      const overShader = createMagicalBrowOverShader(PIXI, {
        texture,
        alpha: 0
      });
      result.push({
        id: def.id + '_over',
        role,
        group: 'magical',
        texture,
        shader: overShader,
        x,
        y,
        width: w,
        height: h,
        pivot_x: def.pivot.x,
        pivot_y: def.pivot.y,
        z_order: 105 + (role === 'brow_r' ? 1 : 0),
        depth: def.depth,
        segments: def.segments
      });
    }
  }

  // If rig_spec didn't include a separate mouth_open PNG, synthesize a clean
  // procedural viseme mouth overlay right on top of mouth_closed!
  if (!hasOpenMouthLayer) {
    const mcLayer = spec.byRole.get('mouth_closed');
    const m = spec.mouth;
    const padW = Math.max(76, m.halfW * 3.4);
    const padH = Math.max(70, m.maxOpenH * 3.0);
    const ox = m.cx - padW * 0.5;
    const oy = m.cy - padH * 0.42;
    const dummyTex = (mcLayer && texturesById.get(mcLayer.id)) || PIXI.Texture.WHITE;
    const shader = createMagicalMouthShader(PIXI, {
      texture: dummyTex,
      layerRect: [ox, oy, padW, padH],
      mouthGeom: [m.cx, m.cy, m.halfW, m.maxOpenH],
      isOpenLayer: true,
      hasOpenTexture: false
    });
    result.push({
      id: 'mouth_open_viseme',
      role: 'mouth_open',
      group: 'magical',
      texture: dummyTex,
      shader,
      x: ox,
      y: oy,
      width: padW,
      height: padH,
      pivot_x: m.cx,
      pivot_y: m.cy,
      z_order: (mcLayer ? mcLayer.zOrder : 15) + 0.5,
      depth: LAYER_DEPTH.mouth_open,
      segments: { segsX: 10, segsY: 6 }
    });
  }

  result.sort((a, b) => (a.z_order || 0) - (b.z_order || 0));
  return result;
}
