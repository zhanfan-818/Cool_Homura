// magical_face.js — High-craft anime facial engine for Akemi Homura (Magical Girl).
//
// Pure math functions (expression blending, eyelid curves, gaze clamping,
// viseme shaping, brow deformation) have zero PIXI/DOM dependencies so they
// are 100% unit-testable in Node.js.
//
// WebGL2 / PIXI v6 shader builders clip irises strictly inside the real
// artwork's sclera alpha mask + dynamic parabolic eyelid curves so irises stay
// crisp, round, and never leak outside the eye socket during gaze or blinks.

export const MAGICAL_EXPRESSION_PRESETS = Object.freeze({
  neutral: Object.freeze({
    browY: 0,
    browInnerY: 0,
    browOuterY: 0,
    browAngle: 0,
    eyeOpenScale: 1.0,
    eyeSmile: 0,
    lidTilt: 0,
    gazeBiasX: 0,
    gazeBiasY: 0,
    mouthForm: 0,
    headPitchBias: 0,
    headYawBias: 0,
    headRollBias: 0
  }),
  silent: Object.freeze({
    browY: -0.28,
    browInnerY: -0.15,
    browOuterY: -0.25,
    browAngle: -0.12,
    eyeOpenScale: 0.42,
    eyeSmile: 0,
    lidTilt: 0.08,
    gazeBiasX: 0,
    gazeBiasY: -0.35,
    mouthForm: -0.22,
    headPitchBias: -4.5,
    headYawBias: 0,
    headRollBias: -0.8
  }),
  look_away: Object.freeze({
    browY: 0.14,
    browInnerY: -0.06,
    browOuterY: 0.28,
    browAngle: 0.18,
    eyeOpenScale: 0.80,
    eyeSmile: 0,
    lidTilt: -0.06,
    gazeBiasX: -0.82,
    gazeBiasY: 0.06,
    mouthForm: -0.18,
    headPitchBias: -0.6,
    headYawBias: -9.0,
    headRollBias: -2.2
  }),
  serious: Object.freeze({
    browY: -0.45,
    browInnerY: -0.92,
    browOuterY: 0.28,
    browAngle: -0.82,
    eyeOpenScale: 0.78,
    eyeSmile: 0,
    lidTilt: -0.34,
    gazeBiasX: 0,
    gazeBiasY: 0.06,
    mouthForm: -0.48,
    headPitchBias: -2.4,
    headYawBias: 0,
    headRollBias: 0.9
  }),
  soft: Object.freeze({
    browY: 0.56,
    browInnerY: 0.36,
    browOuterY: 0.24,
    browAngle: 0.24,
    eyeOpenScale: 0.96,
    eyeSmile: 0.62,
    lidTilt: 0.12,
    gazeBiasX: 0.06,
    gazeBiasY: 0.05,
    mouthForm: 0.76,
    headPitchBias: 0.8,
    headYawBias: 1.0,
    headRollBias: -1.8
  }),
  uneasy: Object.freeze({
    browY: 0.14,
    browInnerY: 0.86,
    browOuterY: -0.62,
    browAngle: 0.82,
    eyeOpenScale: 0.74,
    eyeSmile: 0,
    lidTilt: 0.28,
    gazeBiasX: -0.18,
    gazeBiasY: -0.26,
    mouthForm: -0.52,
    headPitchBias: -3.2,
    headYawBias: -1.2,
    headRollBias: -1.8
  }),
  resolve: Object.freeze({
    browY: -0.28,
    browInnerY: -0.68,
    browOuterY: 0.44,
    browAngle: -0.66,
    eyeOpenScale: 0.88,
    eyeSmile: 0,
    lidTilt: -0.24,
    gazeBiasX: 0,
    gazeBiasY: 0.10,
    mouthForm: -0.36,
    headPitchBias: -1.6,
    headYawBias: 0.5,
    headRollBias: 0.5
  })
});

export const FACE_TUNING = Object.freeze({
  expressionTauSec: 0.14,
  eyeCloseRatioFromBottom: 0.19, // upper lid meets lower lid at ~19% from eye bottom
  irisMaxShiftXRatio: 0.22, // fallback fraction of sclera width if gaze_range absent
  irisMaxShiftYRatio: 0.18, // fallback fraction of sclera height if gaze_range absent
  browShiftYMaxPx: 14.0, // in 1364x2048 canvas space
  browTiltMaxPx: 11.5,
  browOverBangsAlpha: 0.58, // subtle anime brow-through-bangs pass
  mouthMaxOpenPx: 14.5, // restrained delicate anime mouth scale for Cool Homura
  mouthHalfWidthBasePx: 12.5,
  mouthSmileLiftPx: 4.8
});

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  if (edge1 === edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function expApproach(cur, target, dt, tau) {
  if (!(dt > 0) || !(tau > 0)) return target;
  const a = 1 - Math.exp(-dt / tau);
  return cur + (target - cur) * a;
}

export function createFaceState() {
  return {
    expression: 'neutral',
    browY: 0,
    browInnerY: 0,
    browOuterY: 0,
    browAngle: 0,
    eyeOpenScale: 1,
    eyeSmile: 0,
    lidTilt: 0,
    gazeBiasX: 0,
    gazeBiasY: 0,
    mouthFormBias: 0,
    headPitchBias: 0,
    headYawBias: 0,
    headRollBias: 0,
    // Resolved per-frame outputs
    eyeOpenL: 1,
    eyeOpenR: 1,
    gazeX: 0,
    gazeY: 0,
    mouthOpen: 0,
    mouthForm: 0,
    mouthWidth: 0
  };
}

/**
 * Advance facial expression smoothing & resolve final eye/brow/mouth state.
 * Pure math, zero PIXI/DOM dependencies.
 */
export function updateFaceState(faceState, inputs, dtSec, snap = false) {
  const inp = inputs || {};
  const exprName =
    typeof inp.expression === 'string' &&
    Object.prototype.hasOwnProperty.call(MAGICAL_EXPRESSION_PRESETS, inp.expression)
      ? inp.expression
      : 'neutral';
  const target = MAGICAL_EXPRESSION_PRESETS[exprName];
  const tau = snap ? 0 : FACE_TUNING.expressionTauSec;
  const dt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, 0.1) : 0;

  faceState.expression = exprName;
  faceState.browY = expApproach(faceState.browY, target.browY, dt, tau);
  faceState.browInnerY = expApproach(faceState.browInnerY, target.browInnerY, dt, tau);
  faceState.browOuterY = expApproach(faceState.browOuterY, target.browOuterY, dt, tau);
  faceState.browAngle = expApproach(faceState.browAngle, target.browAngle, dt, tau);
  faceState.eyeOpenScale = expApproach(faceState.eyeOpenScale, target.eyeOpenScale, dt, tau);
  faceState.eyeSmile = expApproach(faceState.eyeSmile, target.eyeSmile, dt, tau);
  faceState.lidTilt = expApproach(faceState.lidTilt, target.lidTilt || 0, dt, tau);
  faceState.gazeBiasX = expApproach(faceState.gazeBiasX, target.gazeBiasX, dt, tau);
  faceState.gazeBiasY = expApproach(faceState.gazeBiasY, target.gazeBiasY, dt, tau);
  faceState.mouthFormBias = expApproach(faceState.mouthFormBias, target.mouthForm, dt, tau);
  faceState.headPitchBias = expApproach(faceState.headPitchBias, target.headPitchBias, dt, tau);
  faceState.headYawBias = expApproach(faceState.headYawBias, target.headYawBias, dt, tau);
  faceState.headRollBias = expApproach(faceState.headRollBias, target.headRollBias, dt, tau);

  // Eye open: if explicit override provided, respect it directly; otherwise use controller eye open
  const rawOpenL = Number.isFinite(inp.eyeOpenL) ? inp.eyeOpenL : 1;
  const rawOpenR = Number.isFinite(inp.eyeOpenR) ? inp.eyeOpenR : 1;
  faceState.eyeOpenL = clamp(
    inp.directEyeOpen ? rawOpenL : rawOpenL,
    0,
    1
  );
  faceState.eyeOpenR = clamp(
    inp.directEyeOpen ? rawOpenR : rawOpenR,
    0,
    1
  );

  // Gaze: controller already includes expression gaze bias; when direct override is set, use directly
  const rawGazeX = Number.isFinite(inp.eyeX) ? inp.eyeX : 0;
  const rawGazeY = Number.isFinite(inp.eyeY) ? inp.eyeY : 0;
  faceState.gazeX = clamp(rawGazeX, -1, 1);
  faceState.gazeY = clamp(rawGazeY, -1, 1);

  // Mouth: strictly voice/manual/override driven (zero typing fake mouth)
  faceState.mouthOpen = clamp(Number.isFinite(inp.mouthOpen) ? inp.mouthOpen : 0, 0, 1);
  const rawForm = Number.isFinite(inp.mouthForm) ? inp.mouthForm : 0;
  faceState.mouthForm = clamp(
    inp.directMouth ? rawForm : rawForm * 0.65 + faceState.mouthFormBias * 0.55,
    -1,
    1
  );
  faceState.mouthWidth = clamp(Number.isFinite(inp.mouthWidth) ? inp.mouthWidth : 0, -1, 1);

  return faceState;
}

/**
 * Compute normalized eyelid top & bottom Y positions (in eye-local space where
 * y = -1 is top of sclera, y = +1 is bottom of sclera, u in [-1, 1] is horizontal).
 * Matches the GLSL eyelid curve in the fragment shader identically so the upper
 * lash mesh rides pixel-locked on top of the descending eyelid edge.
 *
 * side: -1 for screen-left eye (eye_l), +1 for screen-right eye (eye_r).
 * u: horizontal coordinate normalized to [-1, 1] where +1 is outer temple, -1 is inner nose.
 */
export function computeEyelidCurves(open, smile, u, closeBaseOpt, lidTiltOpt = 0) {
  const o = clamp(open, 0, 1);
  const s = clamp(smile, 0, 1);
  const tilt = clamp(Number.isFinite(lidTiltOpt) ? lidTiltOpt : 0, -0.6, 0.6);
  const shut = 1 - smoothstep(0.03, 0.995, o);
  const uu = clamp(u, -1.2, 1.2);

  // Closed line sits at ~19% up from eye bottom -> normalized y = +0.62 (or calibrated closeBaseOpt)
  const closeBase = Number.isFinite(closeBaseOpt)
    ? clamp(closeBaseOpt, 0.25, 0.80)
    : 1 - 2 * FACE_TUNING.eyeCloseRatioFromBottom;

  // Expression upper-lid slant: uu = +1 is outer temple, uu = -1 is inner nose.
  // Negative tilt (serious/resolve) dips inner upper lid down (+Y) for a sharp gaze;
  // positive tilt (uneasy) dips outer lid slightly down. Attenuates smoothly as eye closes.
  const slantOffset = tilt * uu * 0.42 * (1 - shut * 0.85);

  // At rest (shut=0, tilt=0), clip lid starts safely above sclera (-1.38) so rest artwork is 100% untouched;
  // once blinking or lid-slant begins, it engages the lash line and clips cleanly right beneath the dark lash bar
  // (clipPad = +0.16 * engage) so ZERO pale sclera ever peeks above or past the descending upper lash!
  const engage = smoothstep(0.0, 0.08, Math.max(shut, Math.abs(tilt) * 0.5));
  const lashRestTop = -1.0 + 0.10 * uu * uu;
  const clipPad = 0.18 * smoothstep(0.04, 0.22, shut);
  const clipTopOpen = -1.38 + (lashRestTop + slantOffset - (-1.38)) * engage;
  const botOpen = 1.32 - 0.10 * uu * uu - 0.36 * s * (1 - 0.55 * uu * uu);
  const closedCurve = closeBase + 0.10 * (1 - uu * uu) - 0.06 * s * (1 - uu * uu);

  const lidTop = clipTopOpen + (closedCurve - clipTopOpen) * shut + clipPad;
  const lashTop = lashRestTop + slantOffset + (closedCurve - (lashRestTop + slantOffset)) * shut;
  const botShut = smoothstep(0.30, 1.0, shut);
  const lidBot = botOpen + (closedCurve - botOpen) * botShut;

  return {
    shut,
    lidTop,
    lashTop,
    lidBot,
    aperture: Math.max(0, lidBot - lidTop)
  };
}

/**
 * Compute iris displacement in artwork canvas pixels, clamped strictly inside
 * sclera bounds so the iris stays round and crisp without leaking.
 */
export function computeIrisOffset(gazeX, gazeY, eyeMetrics) {
  const rx = Math.max(4, Number(eyeMetrics?.rx) || 28);
  const ry = Math.max(4, Number(eyeMetrics?.ry) || 15);
  const maxDx = Number.isFinite(Number(eyeMetrics?.gazeRangeX))
    ? Number(eyeMetrics.gazeRangeX)
    : rx * 2 * FACE_TUNING.irisMaxShiftXRatio;
  const maxDy = Number.isFinite(Number(eyeMetrics?.gazeRangeY))
    ? Number(eyeMetrics.gazeRangeY)
    : ry * 2 * FACE_TUNING.irisMaxShiftYRatio;
  const gx = clamp(gazeX, -1, 1);
  const gy = clamp(gazeY, -1, 1);
  // Note: controller eyeY > 0 means looking UP; canvas Y points DOWN, so invert Y.
  const dx = gx * maxDx;
  const dy = -gy * maxDy;
  return { dx, dy };
}

/**
 * Compute viseme mouth geometry parameters (width, upper/lower lip opening,
 * corner curve, teeth visibility) from (open, form, width).
 * Produces tasteful, distinct anime A / I / U / E / O / sil silhouettes.
 */
export function computeVisemeShape(mouthOpen, mouthForm, mouthWidth) {
  const open = clamp(mouthOpen, 0, 1);
  const form = clamp(mouthForm, -1, 1);
  const width = clamp(mouthWidth, -1, 1);

  // Width factor: U/O (width < 0) narrow & round; A wider; I/E horizontal
  const widthScale = clamp(1.04 + width * 0.40 - (1 - open) * 0.08, 0.50, 1.44);
  // Height factor: A tall & open, O rounder/compact, I/U shallower
  const heightScale = clamp(
    open * (1.02 - Math.max(0, width) * 0.34 - Math.max(0, -width) * 0.12),
    0,
    1.05
  );
  // Corner lift (canvas Y-down: negative lifts corners upward into a smile)
  const cornerLift = form * FACE_TUNING.mouthSmileLiftPx;
  // Upper teeth appear subtly on wide/open vowels (A, I, E)
  const teethAlpha = smoothstep(0.18, 0.55, open) * clamp(0.65 + width * 0.45, 0.15, 1.0);
  // Tongue warmth visible on medium/wide open vowels (A, O, E)
  const tongueAlpha = smoothstep(0.32, 0.78, open) * clamp(0.85 - Math.max(0, width) * 0.35, 0.2, 1.0);
  // Closed-mouth opacity cross-fades cleanly into open mouth
  const closedAlpha = 1 - smoothstep(0.045, 0.105, open);
  const openAlpha = 1 - closedAlpha;

  return {
    open,
    form,
    width,
    widthScale,
    heightScale,
    cornerLift,
    teethAlpha,
    tongueAlpha,
    closedAlpha,
    openAlpha
  };
}

/**
 * Compute per-vertex eyebrow offset in artwork canvas pixels.
 * side: -1 for screen-left brow, +1 for screen-right brow.
 * u in [0, 1]: 0 is left edge of brow box, 1 is right edge.
 */
export function computeBrowOffset(faceState, side, u, canvasScale = 1) {
  // innerRatio: 1 at nose-side end, 0 at temple-side end
  const innerRatio = side < 0 ? clamp(u, 0, 1) : clamp(1 - u, 0, 1);
  const outerRatio = 1 - innerRatio;
  // Arch peaks softly in the middle of the brow
  const arch = Math.sin(clamp(u, 0, 1) * Math.PI);

  const scale = Number.isFinite(canvasScale) && canvasScale > 0 ? canvasScale : 1;
  const shiftY = FACE_TUNING.browShiftYMaxPx * scale;
  const tiltY = FACE_TUNING.browTiltMaxPx * scale;

  // Canvas Y points DOWN, so positive browY (lifting brow) moves Y negatively
  const brow = (faceState.browY || 0) + (faceState.speechBrow || 0);
  const dy =
    -brow * shiftY * 0.65 -
    (faceState.browInnerY || 0) * tiltY * innerRatio -
    (faceState.browOuterY || 0) * tiltY * outerRatio -
    (faceState.browAngle || 0) * tiltY * 0.35 * (innerRatio - outerRatio) -
    Math.max(0, brow) * 2.5 * scale * arch;

  // Slight horizontal pinch when serious/resolve
  const dx = side * (faceState.browAngle || 0) * 3.0 * scale * innerRatio;
  return { dx, dy };
}

// ─────────────────────────────────────────────────────────────────────────────
// WebGL2 / PIXI v6 Shaders for Razor-Sharp Eye Clipping & Viseme Mouth
// ─────────────────────────────────────────────────────────────────────────────

const MAGICAL_VERTEX_SHADER = `
precision highp float;
attribute vec2 aVertexPosition;
attribute vec2 aTextureCoord;
uniform mat3 projectionMatrix;
uniform mat3 translationMatrix;
varying vec2 vUv;
void main() {
  vUv = aTextureCoord;
  gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);
}
`;

// Contour in head texture coordinates. A single signed distance drives skin
// coverage and the inner stroke, so neither can slide under skeletal motion.
export const jawGuides = {
  '216x222': [[5,94],[13,129],[23,154],[31,171],[36,179],[44,187],[58,198.5],[76,210],[93,219.6],[116,214.7],[136,208.5],[151,202],[164,195],[176,185],[181,178],[185,168],[192,147],[208,101]],
  '227x259': [[1,114],[8,162],[19,192],[27,208],[41,222],[65,236],[98,254],[117,248],[146,235],[171,222],[189,207],[196,181],[201,147],[205,112]]
};

// Clean the severed sleeve contour and cuff fragment behind the raised hand.
// The separate windblown tip ends to the left of this native-texel mask.
export function createRaisedHairShader(PIXI, texture) {
  if (texture.width===289 && texture.height===746) {
    return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
void main(){
  vec2 p=vUv*vec2(289.,746.);
  vec4 c=texture2D(uSampler,vUv);
  // Remove the sleeve and trim embedded in the standing rear lock.
  // Leave the outer flyaway and transparent gaps intact.
  float x=p.x+.535*(p.y-244.);
  float zone=smoothstep(199.,204.,x)*(1.-smoothstep(218.,226.,x));
  zone*=smoothstep(212.,233.,p.y)*(1.-smoothstep(290.,312.,p.y));
  float ridge=exp(-abs(x-203.)*.53);
  vec3 fill=vec3(.328,.303,.35)-.065*ridge;
  c.rgb=mix(c.rgb,fill*c.a,zone);
  float edge=p.x+.40*(p.y-177.);
  float arc=smoothstep(213.,217.,edge)*(1.-smoothstep(227.,237.,edge));
  arc*=smoothstep(143.,161.,p.y)*(1.-smoothstep(192.,203.,p.y));
  c.rgb=mix(c.rgb,vec3(.309,.289,.34)*c.a,arc);
  gl_FragColor=c;
}`,{uSampler:texture});
  }
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
void main(){
  vec2 p=vUv*vec2(373.,544.);
  vec4 c=texture2D(uSampler,vUv);
  float edge=348.-1.29*p.y;
  float cut=smoothstep(215.,228.,p.x)*(1.-smoothstep(85.,93.,p.y));
  c*=mix(1.,smoothstep(edge-1.7,edge+.5,p.x),cut);
  float shard=smoothstep(273.,287.,p.x)*(1.-smoothstep(353.,365.,p.x))
             *smoothstep(17.,33.,p.y)*(1.-smoothstep(140.,165.,p.y));
  vec3 hair=texture2D(uSampler,vec2(vUv.x,.321)).rgb;
  // Recess the hair under the cuff with a soft diagonal shadow.
  // The rear layer must remain opaque if the wrist travels away.
  float depth=p.x+.58*(p.y-90.)-312.;
  float crease=exp(-abs(depth)*.29)*smoothstep(71.,86.,p.y)*(1.-smoothstep(117.,134.,p.y));
  c.rgb=mix(c.rgb,(hair-.074*crease)*c.a,shard);
  gl_FragColor=c;
}`,{uSampler:texture});
}
// The upper part of each centre lock still has pieces of the old collar.
// Sample a clean strip of this same lock and keep the native silhouette.
export function createNapeShader(PIXI,texture,detail) {
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
${PLATE_GLSL}
void main(){
  vec4 c=texture2D(uSampler,vUv);
  float amount=smoothstep(.025,.10,vUv.y)*(1.-smoothstep(.26,.39,vUv.y));
  // Only fill the solid centre of the nape, including a one-pixel hole
  // at (89,154) in the 309 x 582 portrait. Preserve the outer contour.
  if(abs(vUv.x-.5)<.31 && vUv.y>.13 && vUv.y<.30) c.a=1.;
  // Extend the hidden nape behind the raised palm. The existing rear
  // lock travels with the shoulders while the captured hair follows the head.
  if(uSource.z==309. && vUv.x<.13){
    vec2 p=vUv*uSource.zw;
    float edge=4.+.0036*(p.y-107.)*(p.y-107.);
    float fill=smoothstep(edge,edge+3.,p.x)*smoothstep(49.,78.,p.y)*(1.-smoothstep(139.,173.,p.y));
    c.a=max(c.a,fill);
  }
  if(amount>0. && c.a>0.){
    float x=clamp(vUv.x,.12,.87);
    vec3 hair=texture2D(uSampler,vec2(x,.385)).rgb;
    vec3 soft=texture2D(uSampler,vec2(x+.022,.39)).rgb;
    float shade=.865+.118*smoothstep(.12,.38,vUv.y);
    // Tapered locks in the shadow below the jaw. Curves stay in the
    // centre hair mesh so the shading cannot slide across the collar.
    float t=clamp((vUv.y-.045)/.32,0.,1.);
    float u=vUv.x+(.50-vUv.x)*(.125*t*t)+.009*t;
    float fade=smoothstep(.01,.28,t)*(1.-smoothstep(.66,1.,t));
    float a=u-(.225+.035*t);
    float b=u-(.335-.019*t);
    float d=u-(.720-.023*t);
    float e=u-(.813-.058*t);
    float dark=exp(-abs(a)*115.)+.65*exp(-abs(b)*125.)+.84*exp(-abs(d)*105.)+.8*exp(-abs(e)*116.);
    float silk=exp(-abs(a+.026)*41.)+.7*exp(-abs(b-.022)*51.)+.84*exp(-abs(d-.027)*47.)+.65*exp(-abs(e-.015)*60.);
    vec3 lock=mix(hair,soft,.43)*shade+fade*(.038*silk-.053*dark);
    if(uSource.z>0. && !standingArt()){
      // Preserve only low-chroma nape pigment. Reject skin, trim and bow.
      vec3 ref=original(vUv);
      float chroma=abs(ref.r-ref.g);
      float safe=(1.-smoothstep(.026,.065,chroma))*(1.-smoothstep(.385,.44,ref.r));
      float strand=exp(-abs(u-.368+.022*t)*154.);
      float nearNeck=1.-smoothstep(.72,.92,vUv.x);
      lock+=vec3(.045,.056,.046)*nearNeck-.108*strand;
      safe*=nearNeck;
      // Follow the painted nape down to the collar. Under the moving
      // jaw, continue only the narrow grooves, never the skin outline.
      float nape=smoothstep(.12,.185,vUv.y)*(1.-smoothstep(.245,.30,vUv.y));
      float groove=exp(-abs(u-.285-.021*t)*178.)+.7*exp(-abs(u-.405+.014*t)*148.);
      lock+=nape*(.012-.047*groove);
      // Reject the short transverse collar mark on the far side.
      float field=smoothstep(.235,.288,vUv.x)*(1.-smoothstep(.391,.427,vUv.x));
      // Avoid contaminated texels at the hair/trim junction. Let the
      // grooves continue down to the collar as the head rolls.
      field*=1.-smoothstep(.213,.232,vUv.y);
      vec2 dy=vec2(0.,2.6/uSource.w);
      vec3 along=.5*(original(vUv+dy)+original(vUv-dy));
      ref=mix(ref,along,.54*(1.-smoothstep(.026,.084,length(ref-along))));
      float hairTone=smoothstep(.205,.274,ref.r);
      lock=mix(lock,ref,.94*safe*nape*field*hairTone);
      lock-=.034*nape*exp(-abs(u-.68+.022*t)*143.);
      float x0=vUv.x*uSource.z;
      float foldEdge=exp(-abs(x0-123.+3.*t)*.72);
      lock-=.043*foldEdge*nape;
    }
    if(uSource.z>0.){
      // Restrict vertical strokes to the cool, exposed nape on both sides.
      vec3 fibre=original(vUv);
      float cool=1.-smoothstep(.029,.062,abs(fibre.r-fibre.g));
      float value=smoothstep(.163,.22,fibre.r)*(1.-smoothstep(.374,.461,fibre.r));
      float local=smoothstep(.09,.145,vUv.y)*(1.-smoothstep(.221,.265,vUv.y));
      float under=standingArt()?1.-smoothstep(.398,.447,vUv.x):1.-smoothstep(.37,.45,vUv.x);
      float field=max(under,smoothstep(.64,.69,vUv.x)*.47);
      // Fade horizontal edges, including the collar and the chin.
      vec2 p=uSource.xy+vUv*uSource.zw;
      float bottom=standingArt()?366.:320.;
      float upper=standingArt()?329.+(p.x-615.)*.59:282.+(p.x-530.)*.61;
      float zone=(1.-smoothstep(bottom-6.,bottom+1.,p.y))*smoothstep(upper+1.,upper+7.,p.y);
      // Inpaint only the moving shadow. Crosswise edges do not belong to the nape.
      if(standingArt()){
        float width=smoothstep(.22,.28,vUv.x)*(1.-smoothstep(.40,.55,vUv.x));
        float t=smoothstep(.10,.16,vUv.y)*(1.-smoothstep(.23,.266,vUv.y))*width;
        lock=mix(lock,vec3(.303,.297,.342)-.032*exp(-abs(u-.34)*91.),t);
      }
      float dx=standingArt()?p.x-623.:p.x-545.;
      lock-=.034*(exp(-abs(dx)*.36)+.65*exp(-abs(dx+21.)*.54))*local;
      field*=zone;
      lock=mix(lock,fibre,local*cool*value*field);
      if(!standingArt()){
        float x=p.x-545.;
        float thread=exp(-abs(x+.08*(p.y-311.))*.62);
        float thin=exp(-abs(x+15.-.035*(p.y-313.))*.75);
        float nape=smoothstep(291.,306.,p.y)*(1.-smoothstep(334.,354.,p.y));
        lock-=nape*(.079*thread+.063*thin);
        // Continue the original soft reflected light from behind the
        // cheek to the raised collar. Keep jaw, neck and crossing strands
        // out of this mesh, including their antialiased borders.
        float across=smoothstep(507.,535.,p.x)*(1.-smoothstep(553.,582.,p.x));
        float top=279.+.65*(p.x-525.);
        float lower=321.+.16*(p.x-522.)-6.*smoothstep(551.,570.,p.x);
        float along=smoothstep(top-12.,top+16.,p.y)*(1.-smoothstep(lower-5.,lower+32.,p.y));
        // Continue the vertical fibres under the collar by extending a
        // clean row. A hard cutoff becomes visible during opposite sway.
        vec2 coord=vec2(p.x+.044*max(0.,p.y-lower),min(p.y,lower));
        vec3 dye=texture2D(uPlate,coord/uPlateSize).rgb;
        float neutral=1.-smoothstep(.026,.052,abs(dye.r-dye.g));
        neutral*=smoothstep(.23,.30,dye.r)*(1.-smoothstep(.445,.49,dye.r));
        vec3 tone=mix(lock+vec3(.037,.037,.04),dye,neutral*.81);
        lock=mix(lock,tone,across*along*.89);
      }
    }
    c.rgb=mix(c.rgb,lock*c.a,amount);
  }
  gl_FragColor=c;
}`,{...plateUniforms(detail,texture),uSampler:texture});
}

// Mask the narrow broken outer tip on the right lock.
export function createBackLockShader(PIXI,texture) {
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
uniform vec2 size;
void main() {
  vec4 col=texture2D(uSampler,vUv);
  vec2 p=vUv*size;
  bool stand=size.x>350.;
  // Tuck the squared root under the rounded crown until the temple.
  if(stand) col*=1.-smoothstep(55.,63.,p.x)*(1.-smoothstep(27.,67.,p.y));
  // The original cut left a pinhole and an arc of the shoulder in
  // both rear locks. Reconstruct the shadow only inside the lock.
  float gapY=stand?266.:199.;
  float hole=smoothstep(7.,11.,p.x)*(1.-smoothstep(stand?37.:35.,stand?43.:40.,p.x));
  hole*=1.-smoothstep(stand?22.:14.,stand?30.:22.,abs(p.y-gapY));
  vec3 inner=texture2D(uSampler,vec2(45./size.x,(gapY+33.)/size.y)).rgb;
  vec3 shade=mix(vec3(.289,.276,.326),clamp(inner,vec3(.24),vec3(.36)),.45);
  col+=vec4(shade,1.)*hole*(1.-col.a);
  float x0=stand?43.:34.;
  float dx=p.x-x0;
  float seam=(stand?294.:213.)+.19*dx+.0098*dx*dx;
  float zone=smoothstep(-13.,-4.,dx)*(1.-smoothstep(stand?38.:32.,stand?45.:38.,dx));
  float band=zone*(1.-smoothstep(6.,15.,abs(p.y-seam)));
  vec3 base=texture2D(uSampler,vec2(p.x/size.x,(stand?337.:259.)/size.y)).rgb;
  col.rgb=mix(col.rgb,mix(shade,base,.43)*col.a,band);
  if(stand){
    // Trace only the warm ear sliver between the two darker locks.
    vec2 uv=(p-vec2(55.,147.))/vec2(4.9,16.);
    uv.x+=.49*uv.y;
    float ear=1.-smoothstep(.55,1.,length(uv));
    col.rgb=mix(col.rgb,vec3(.925,.786,.749)*col.a,ear);
  }
  // The standing portrait contains a closed, capsule-shaped hole.
  if(stand && p.y>715. && p.y<829. && p.x>149. && p.x<177.) {
    vec4 left=texture2D(uSampler,vec2(145./size.x,vUv.y));
    vec4 right=texture2D(uSampler,vec2(178./size.x,vUv.y));
    vec4 fill=mix(left,right,smoothstep(149.,177.,p.x));
    col+=fill*(1.-col.a);
  }
  // Fill the narrow transparent ear slit in the same moving rear lock.
  if(!stand){
    float t=(p.y-93.)/15.;
    float r=length(vec2((p.x-50.+t*2.1)/3.55,t));
    float u=p.x+.145*(p.y-93.);
    float root=smoothstep(66.,85.,p.y)*(1.-smoothstep(130.,164.,p.y));
    float shadow=smoothstep(15.,28.,u)*(1.-smoothstep(46.,51.,u));
    vec3 hair=mix(vec3(.44,.37,.436),vec3(.505,.43,.483),smoothstep(24.,39.,u));
    hair-=.096*exp(-abs(u-45.)*.48);
    col.rgb=mix(col.rgb,hair*col.a,root*shadow);
    vec3 ear=mix(vec3(.967,.876,.831),vec3(.637,.416,.434),smoothstep(.35,.94,r));
    col.rgb=mix(col.rgb,ear*col.a,1.-smoothstep(.6,1.04,r));
  }
  // Continue the side shadow through the damaged strip behind the temple.
  float t=stand?(p.y-106.)/148.:(p.y-60.)/135.;
  float x=stand?93.+8.*t:82.+6.*t;
  float w=smoothstep(0.,.24,t)*(1.-smoothstep(.79,1.,t));
  if(w>0. && p.x>x-10.) {
    vec3 shade=texture2D(uSampler,vec2((x-13.)/size.x,vUv.y)).rgb;
    shade*=mix(.91,.52,smoothstep(x-9.,x+1.,p.x));
    float mask=1.-smoothstep(x+1.,x+3.,p.x);
    col=mix(col,vec4(shade,1.)*mask,w*smoothstep(x-10.,x-4.,p.x));
  }
  vec2 spike=p-(stand?vec2(309.,704.):vec2(265.,576.));
  col*=1.-(1.-smoothstep(3.,6.,abs(spike.x)))*smoothstep(-1.,3.,spike.y)*(1.-smoothstep(27.,31.,spike.y));
  gl_FragColor=col;
}`,{uSampler:texture,size:new Float32Array([texture.width,texture.height])});
}

// Clean the detached pigment above the outer canthus.
const STRAND_LIGHT = `
vec4 strandLight(vec4 c, float side){
  float t=vUv.y;
  float x=side<0.?vUv.x:1.-vUv.x;
  float center=.35+.86*(t-.54)+2.3*(t-.73)*(t-.73);
  if(side>0.)center=.27+.73*(t-.55)+4.2*(t-.70)*(t-.70);
  float r=(x-center)/max(.045,.27*(1.-t)+.018);
  float amount=smoothstep(.43,.69,t)*(1.-smoothstep(.84,.985,t));
  float ridge=.066*exp(-abs(r+.14)*2.6)-.048*exp(-abs(r-.49)*6.);
  float line=.047*exp(-abs(r+.64)*12.);
  c.rgb=clamp(c.rgb+(ridge-line)*c.a*amount,vec3(0.),vec3(c.a));
  return c;
}`;
export function createTempleShader(PIXI,texture,right=false,detail=null) {
  if(texture.height>390) {
    return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
uniform float side;
${STRAND_LIGHT}
${PLATE_GLSL}
void main(){
  vec4 c=strandLight(texture2D(uSampler,vUv),side);
  if(standingArt()){
    vec2 q=uSource.xy+vUv*uSource.zw;
    vec3 pigment=original(vUv);
    bool right=side>0.;
    float y=q.y;
    float x=q.x;
    // Trace the edges of the temples in their own rest coordinates.
    float dy=y-246.;
    float l=578.+.229*dy+.0016*dy*dy+12.*(1.-smoothstep(-44.,-9.,dy));
    float r=768.3-.028*dy-.00112*dy*dy-4.5*(1.-smoothstep(-16.,0.,dy));
    float d=right?x-r:l-x;
    float arc=right?smoothstep(747.,769.,x):1.-smoothstep(580.,602.,x);
    float contact=smoothstep(194.,227.,y)*(1.-smoothstep(293.,317.,y));
    float inside=smoothstep(-1.,1.,d);
    float skin=smoothstep(.65,.87,pigment.r);
    float ear=right?smoothstep(811.,817.,x):1.-smoothstep(581.,591.,x);
    vec3 dry=texture2D(uSampler,vec2(right?.81:.33,vUv.y)).rgb;
    vec3 paint=mix(pigment,dry,skin*(1.-ear));
    float band=right?smoothstep(745.,755.,x):1.-smoothstep(584.,593.,x);
    float edge=right?1.-smoothstep(813.,818.,x):smoothstep(547.,557.,x);
    float depth=right?smoothstep(764.,771.,x):1.-smoothstep(579.,588.,x);
    float matte=mix(inside,1.-skin,depth);
    float outside=right?smoothstep(765.,769.,x):1.-smoothstep(579.,583.,x);
    if(y<245.)matte=max(matte,inside*outside);
    matte=max(matte,inside*depth*(1.-ear));
    matte=max(matte,skin*ear*arc);
    c=mix(c,vec4(paint,1.)*matte,band*edge*contact);
    float transfer=max(1.-skin,right?smoothstep(803.,813.,x):0.)*smoothstep(126.,178.,y)*(1.-smoothstep(349.,399.,y));
    c.rgb=mix(c.rgb,pigment*c.a,transfer*max(edge,arc));
    // The inner wisps end at the knot, outer locks continue below it.
    vec2 delta=(q-(right?vec2(659.,286.):vec2(665.,299.)))/(right?vec2(118.,135.):vec2(111.,110.));
    float radius=(length(delta)-1.)*116.;
    float away=right?smoothstep(683.,763.,x):1.-smoothstep(574.,657.,x);
    float line=1.12+away*1.42;
    float tip=right?smoothstep(668.,705.,x):1.-smoothstep(634.,656.,x);
    float cover=(1.-smoothstep(line-.6,line+.75,abs(radius)))*tip;
    vec3 fibre=mix(vec3(.445,.362,.411),vec3(.24,.169,.234),smoothstep(.27*line,line,abs(radius)));
    // The two tapered outer locks run past the knot. Keep the pigment
    // inside each stroke so that the trim cannot move with the hair.
    float t=clamp((y-310.)/180.,0.,1.);
    float lEdge=547.+16.*t+61.*t*t;
    float rEdge=804.-33.*t-76.*t*t;
    float thickness=right?44.-30.*t-12.*t*t:32.-16.*t-14.*t*t;
    float lateral=right?rEdge-x:x-lEdge;
    float tipFade=1.-smoothstep(right?479.:467.,right?492.:481.,y);
    float dist=min(lateral,thickness-lateral);
    float strength=smoothstep(-1.,.94,dist)*tipFade;
    float tint=smoothstep(.06,2.9,dist);
    vec3 fill=mix(vec3(.263,.215,.256),vec3(.497,.424,.478),tint);
    float tintOK=smoothstep(.026,.055,pigment.r-pigment.g)*(1.-smoothstep(.52,.626,pigment.r));
    float safe=1.-smoothstep(365.,422.,y);
    fill=mix(fill,pigment,tintOK*smoothstep(.2,2.1,dist)*(.10+.85*safe));
    fill-=.043*exp(-abs(lateral/thickness-.75)*16.);
    vec4 hair=vec4(fill,1.)*strength;
    hair+=vec4(fibre,1.)*cover*(1.-hair.a);
    float curve=smoothstep(302.,361.,y);
    c=mix(c,hair,curve);
  }
  gl_FragColor=c;
}
`,{...plateUniforms(detail,texture),uSampler:texture,side:right?1:-1});
  }
  if (right) {
    // The raised-hand portrait has a hooked scrap beside the outer eyelid.
    // Continue the hair pigment up to a smooth tangent in native texels.
    return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
${PLATE_GLSL}
${STRAND_LIGHT}
void main(){
  vec2 p=vUv*vec2(137.,347.);
  // Bring the face-framing ends back to the collar instead of the chest.
  vec2 uv=vUv;
  uv.y+=smoothstep(197.,313.,p.y)*mix(.0,.124,smoothstep(196.,242.,p.y));
  float cut=smoothstep(118.,126.,p.y)*(1.-smoothstep(146.,153.,p.y));
  float edge=94.8-.006*(p.y-145.)*(p.y-145.);
  vec4 col=texture2D(uSampler,uv)*step(uv.y,1.);
  vec4 core=texture2D(uSampler,vec2(95.65/137.,vUv.y));
  col=mix(col,core,cut*smoothstep(edge-1.,edge,p.x)*(1.-smoothstep(94.8,96.,p.x)));
  // Small ear highlight within the right temple, in local lock coordinates.
  float ey=(p.y-151.)/14.;
  float ex=(p.x-135.+ey*1.9)/3.1;
  float ear=1.-smoothstep(.55,1.,length(vec2(ex,ey)));
  col.rgb=mix(col.rgb,vec3(.958,.823,.761)*col.a,ear);
  // The foreground strand curves inwards toward the knot.
  col*=1.-smoothstep(196.,241.,p.y);
  vec2 q=(p-vec2(2.,171.))/vec2(118.,111.);
  float arc=(length(q)-1.)*114.;
  float w=1.48+7.7*smoothstep(2.,115.,p.x);
  float curve=smoothstep(191.,218.,p.y)*(1.-smoothstep(242.,277.,p.y));
  arc-=.65*curve;
  float blend=smoothstep(179.,219.,p.y)*smoothstep(0.,12.,p.x);
  vec3 shade=mix(vec3(.468,.398,.458),vec3(.263,.196,.255),smoothstep(w-2.1,w,abs(arc)));
  shade+=.031*exp(-abs(arc+2.)*.45);
  col=mix(col,vec4(shade,1.),blend*(1.-smoothstep(w-.75,w+.6,abs(arc))));
  // Retain ink on the lock itself, away from the moving eyelid and ear.
  if(uSource.z>0. && !standingArt()){
    vec3 ref=original(vUv);
    float safe=(1.-smoothstep(.57,.72,ref.r))*smoothstep(.025,.065,ref.r-ref.g);
    safe*=smoothstep(115.,151.,p.y)*(1.-smoothstep(237.,257.,p.y));
    safe*=smoothstep(78.,95.,p.x)*(1.-smoothstep(128.,134.,p.x));
    col.rgb=mix(col.rgb,ref*col.a,.95*safe);
    float tail=smoothstep(197.,221.,p.y)*(1.-smoothstep(258.,279.,p.y));
    float fibre=1.-smoothstep(.43*w,w,abs(arc));
    float pigment=smoothstep(.023,.052,ref.r-ref.g)*(1.-smoothstep(.53,.61,ref.r));
    col.rgb=mix(col.rgb,ref*col.a,fibre*tail*pigment*.85*smoothstep(.28,.38,ref.r));
  }
  // Suppress the residual skin-coloured edge in the extracted lock.
  // The shadow follows its curved contour, independent of head rotation.
  float dy=p.y-151.;
  float contour=93.2-.081*dy-.0047*dy*dy-5.4*smoothstep(187.,201.,p.y);
  float rim=smoothstep(144.,154.,p.y)*(1.-smoothstep(197.,211.,p.y))
      *(1.-smoothstep(1.1,4.5,abs(p.x-contour)));
  col.rgb=mix(col.rgb,min(col.rgb,vec3(.317,.257,.31)*col.a),rim*smoothstep(.48,.68,col.r/max(.01,col.a)));
  gl_FragColor=strandLight(col,1.)*mix(1.,smoothstep(edge-.85,edge+.85,p.x),cut);
}`,{...plateUniforms(detail,texture),uSampler:texture});
  }
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
${TUCK_INK}
${PLATE_GLSL}
${STRAND_LIGHT}
void main(){
  vec2 p=vUv*vec2(148.,355.);
  float cut=smoothstep(108.,114.,p.y)*(1.-smoothstep(133.,144.,p.y));
  float limit=81.-(p.y-120.)*.16;
  vec2 uv=vUv;
  uv.y+=smoothstep(211.,314.,p.y)*mix(.003,.155,smoothstep(214.,256.,p.y));
  vec4 col=texture2D(uSampler,uv)*step(uv.y,1.);
  // Extend continuous root pigment to the mask before feathering the edge.
  vec4 core=texture2D(uSampler,vec2(min(p.x,74.)/148.,vUv.y));
  col=mix(col,core,cut*smoothstep(74.,79.,p.x)*(1.-smoothstep(limit,limit+1.,p.x)));
  // Fade the old crossing ends before the two captured locks take over.
  col*=1.-smoothstep(219.,252.,p.y);
  // Even out remnants of the old baked grip beneath the moving fingertips.
  float dust=smoothstep(127.,161.,p.y)*(1.-smoothstep(192.,233.,p.y));
  dust*=smoothstep(34.,45.,p.x)*(1.-smoothstep(65.,78.,p.x));
  vec3 temple=vec3(.516,.446,.497)-.049*exp(-abs(p.x-53.-.20*(p.y-187.))*.28);
  col.rgb=mix(col.rgb,temple*col.a,dust*.85);
  // The lifted lock passes behind four fingers but in front of the thumb.
  // Trace the strand from the temple down to the released, swinging tip.
  float s=(p.y-192.)/96.;
  float mid=26.95-6.*s+21.*s*s;
  float halfW=2.45+3.85*smoothstep(.0,.8,-s);
  float u=(p.x-mid)/halfW;
  float lockMask=smoothstep(78.,144.,p.y)*(1.-smoothstep(196.,212.,p.y));
  float alpha=(1.-smoothstep(.88,1.07,abs(u)))*lockMask;
  vec3 lock=vec3(.366,.309,.376)+.038*exp(-abs(u+.24)*3.)-.055*exp(-abs(u-.55)*8.);
  lock=mix(lock,vec3(.255,.202,.268),smoothstep(.68,.95,abs(u)));
  // Fill the space behind the grip with a second strand from the same lock.
  float back=1.-smoothstep(4.,6.,abs(p.x-mid));
  back*=smoothstep(122.,166.,p.y)*(1.-smoothstep(172.,198.,p.y));
  // Keep the shadow between the two moving locks continuous at full yaw.
  float web=smoothstep(23.,28.,p.x)*(1.-smoothstep(50.,56.,p.x))
           *smoothstep(138.,166.,p.y)*(1.-smoothstep(189.,198.,p.y));
  col+=vec4(.332,.279,.334,1.)*web*(1.-col.a);
  col=mix(col,vec4(.368,.303,.364,1.),back);
  float trail=mid+7.4+7.*smoothstep(-.13,.4,s);
  float thin=(1.-smoothstep(.68,1.63,abs(p.x-trail)))*smoothstep(126.,165.,p.y)*(1.-smoothstep(184.,205.,p.y));
  // Cast a narrow shadow under the fingers, taper it above the thumb.
  float bridge=smoothstep(1.5,4.,p.x-mid)*(1.-smoothstep(7.,11.,p.x-mid));
  bridge*=smoothstep(138.,165.,p.y)*(1.-smoothstep(177.,192.,p.y));
  col=mix(col,vec4(.274,.226,.282,1.),.85*bridge);
  col=mix(col,vec4(.30,.241,.306,1.),thin);
  col=mix(col,vec4(lock,1.),alpha);
  // Curved end of the gripped lock and its finer inner neighbour.
  vec2 q=(p-vec2(121.45,201.))/vec2(95.,76.);
  float arc=(length(q)-1.)*82.;
  float t=smoothstep(31.,128.,p.x);
  float width=2.42-1.29*t;
  arc+=1.7*smoothstep(209.,241.,p.y)*(1.-smoothstep(242.,271.,p.y));
  float tailMask=smoothstep(192.,204.,p.y)*(1.-smoothstep(99.,122.,p.x));
  vec3 shade=mix(vec3(.37,.31,.38),vec3(.27,.211,.261),smoothstep(.2,width,abs(arc)));
  col=mix(col,vec4(shade,1.),tailMask*(1.-smoothstep(width-.55,width+.65,abs(arc))));
  vec2 second=(p-vec2(120.,191.))/vec2(74.,82.);
  float r=(length(second)-1.)*76.;
  float w=5.6-4.1*t;
  r+=2.6*smoothstep(199.,233.,p.y)*(1.-smoothstep(233.,266.,p.y));
  float blend=smoothstep(144.,187.,p.y)*(1.-smoothstep(98.,123.,p.x));
  vec3 inner=mix(vec3(.48,.406,.466),vec3(.25,.199,.25),smoothstep(w-1.8,w,abs(r)));
  // A tapered wisp stays inside the lifted lock and follows its arc.
  float fibre=exp(-abs(r-.37*w)*1.38)*(1.-smoothstep(.03,.66,t));
  inner-=.075*fibre;
  col=mix(col,vec4(inner,1.),blend*(1.-smoothstep(w-.5,w+.5,abs(r))));
  if(uSource.z>0. && !standingArt()){
    vec3 ref=original(vUv);
    // Transfer only dark fibre detail inside the tails, excluding the bow.
    float endZone=smoothstep(200.,220.,p.y)*(1.-smoothstep(264.,278.,p.y));
    float core=max(1.-smoothstep(.66*width,width,abs(arc)),1.-smoothstep(.55*w,w,abs(r)));
    float dark=(1.-smoothstep(.48,.54,ref.r))*smoothstep(.017,.056,ref.r-ref.g);
    col.rgb=mix(col.rgb,ref*col.a,core*dark*endZone*.88);
    float safe=(1.-smoothstep(.56,.69,ref.r))*smoothstep(.018,.059,ref.r-ref.g);
    safe*=smoothstep(31.,50.,p.x)*(1.-smoothstep(70.,78.,p.x));
    safe*=smoothstep(67.,123.,p.y)*(1.-smoothstep(236.,257.,p.y));
    // Reject both sides of a painted fingertip contour, including the
    // dark fringe which would otherwise remain when the wrist rotates.
    float behind=1.-smoothstep(106.,117.,p.y);
    float outside=smoothstep(61.,69.,p.x);
    float below=smoothstep(213.,229.,p.y);
    safe*=max(behind,max(outside,below));
    col.rgb=mix(col.rgb,ref*col.a,.94*safe);
  }
  // The flyaway separates from the pinched lock, then curls back
  // toward its tip. Keep it inside the arc instead of crossing the cape.
  if(uSource.z>0. && p.y>204.){
    float phase=smoothstep(38.,118.,p.x);
    float spread=sin(3.141593*phase)*smoothstep(53.,73.,p.x);
    float split=abs(arc-1.45-3.7*spread);
    float whisker=(1.-smoothstep(.19,.97,split))*spread;
    col=mix(col,vec4(.248,.192,.252,1.),.73*whisker);
    // Feather the two inner edges into the original dark lock.
    float shade=exp(-abs(r+.36*w)*.76)*smoothstep(231.,248.,p.y)
                *(1.-smoothstep(80.,130.,p.x));
    col.rgb-=.045*shade*col.a;
    // Two very fine tapered tips visible below the curl in the reference.
    // Split them at the tangent so neither can appear as a floating stroke.
    float v=p.y-240.;
    float vx=42.+.78*v-.0042*v*v;
    float width=1.-smoothstep(16.,60.,v);
    float tips=min(abs(p.x-vx),abs(p.x-vx-9.+.07*v));
    float tipMask=(1.-smoothstep(.3*width,.93+.28*width,tips))*width*smoothstep(0.,15.,v);
    col=mix(col,vec4(.275,.217,.277,1.),tipMask*.58);
  }
  float cheek=82.75+.16*(p.y-143.)+.0011*pow(abs(p.y-159.),2.);
  float smoothEdge=smoothstep(139.,151.,p.y)*(1.-smoothstep(180.,195.,p.y));
  col*=1.-smoothEdge*smoothstep(cheek-.95,cheek+1.05,p.x);
  float sideInk=smoothstep(136.,150.,p.y)*(1.-smoothstep(187.,201.,p.y))
      *(1.-smoothstep(1.1,3.4,abs(p.x-cheek)));
  col.rgb=mix(col.rgb,min(col.rgb,vec3(.30,.245,.296)*col.a),sideInk*smoothstep(.48,.69,col.r/max(.01,col.a)));
  if(uSource.z>0.){
    // The loose loop ends at the top fingertip. Its alpha is authoring
    // coverage, not a binary cutout. Exclude the hand itself at the join.
    float reach=1.-smoothstep(31.,43.,p.x);
    float loop=reach*(1.-smoothstep(119.,130.,p.y));
    vec4 fibre=texture2D(uPlate,(uSource.xy+p)/uPlateSize);
    // Reject pale matte specks in the loop, keeping fractional edge coverage.
    float arcX=8.4+.0068*(p.y-120.)*(p.y-120.);
    float outside=1.-smoothstep(arcX+3.,arcX+8.,p.x);
    float pale=smoothstep(.55,.79,fibre.r/max(.001,fibre.a));
    float guard=smoothstep(51.,63.,p.y)*(1.-smoothstep(119.,128.,p.y));
    // Remove only pale pixels on the isolated loop, not root highlights.
    fibre*=1.-pale*outside*guard;
    fibre.rgb=mix(fibre.rgb,vec3(.396,.343,.392)*fibre.a,
                  guard*pale*(1.-smoothstep(33.,37.,p.x)));
    col=mix(col,fibre,loop);
    // Restore painted fibres and their narrow skin windows at the shared pinch.
    // Only the moving hand supplies the actual fingers.
    float window=smoothstep(10.,20.,p.x)*(1.-smoothstep(69.,79.,p.x))
                *smoothstep(71.,105.,p.y)*(1.-smoothstep(224.,247.,p.y));
    float hair=1.-smoothstep(.56,.73,fibre.r);
    float thumb=smoothstep(55.,63.,p.x)*smoothstep(178.,188.,p.y);
    col=mix(col,fibre,window*max(hair,thumb));

  }
  col=tuckInk(col,uSource.xy+p);
  gl_FragColor=strandLight(col,-1.)*(1.-cut*smoothstep(limit-.7,limit+.7,p.x));
}`,{...plateUniforms(detail,texture),...inkUniforms(detail,texture),uSampler:texture});
}

// Remove baked collar fragments from the neck and the displaced skin
// remnant on the jacket. The live collar now supplies the only V edge.
export function createRibbonShader(PIXI,texture,left,detail) {
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
${PLATE_GLSL}
uniform float side;
void main(){
  vec4 c=texture2D(uSampler,vUv);
  float y=vUv.y;
  float center=side<0.?.902-.84*y:.225+.49*y;
  // Follow the narrower ribbon roots, exposing the two piping lines.
  float root=uSource.z>0.?1.-smoothstep(.44,.62,y):0.;
  center=mix(center,side<0.?.945-.90*y:.265+.32*y,root);
  float radius=mix(side<0.?.081+.06*y:.148+.082*y,side<0.?.076+.053*y:.14+.084*y,root);
  float dx=(vUv.x-center)/radius;
  float fade=1.-smoothstep(.37,.61,y);
  float edge=1.-smoothstep(.88,1.08,abs(dx));
  vec3 silk=vec3(.40,.317,.405)+.035*dx*side-.058*exp(-abs(dx+.50*side)*6.);
  silk+=.045*exp(-abs(dx-.32*side)*4.)-.10*(1.-smoothstep(.02,.19,y));
  silk=mix(vec3(.222,.17,.24),silk,1.-smoothstep(.68,.94,abs(dx)));
  if(uSource.z>0. && !standingArt()){
    vec3 ref=original(vUv);
    silk=mix(silk+.081,ref,.93*(1.-smoothstep(.54,.65,ref.r))*(1.-smoothstep(.68,1.,abs(dx)))*smoothstep(.0,.12,y));
  }
  gl_FragColor=mix(c,vec4(silk*edge,edge),fade);
}`,{...plateUniforms(detail,texture),uSampler:texture,side:left?-1:1});
}
// Sample the source in each mesh's REST coordinates. Never composite a
// static face over moving eyes, hair, jaw or mouth. Missing plate => native atlas.
// Premultiplied strand detail in the same rest coordinates as the loading SVG.
const TUCK_INK = `
uniform sampler2D uTuckInk;
uniform float uInkEnabled;
vec4 tuckInk(vec4 c, vec2 p) {
  vec2 uv=(p-vec2(424.,116.))/vec2(112.,208.);
  vec4 ink=texture2D(uTuckInk,uv);
  float hair=1.-smoothstep(.58,.73,c.r/max(c.a,.001));
  c.rgb+=uInkEnabled*hair*(ink.rgb*c.a-ink.a*c.rgb);
  return c;
}`;
function inkUniforms(detail,texture){
  return {uTuckInk:detail?.ink||texture,uInkEnabled:detail?.ink?1:0};
}
function plateUniforms(detail,texture){
  return {uPlate:detail?.plate||texture,
    uPlateSize:new Float32Array([detail?.plate.width||1,detail?.plate.height||1]),
    uSource:new Float32Array(detail?.rect||[0,0,0,0])};
}
const PLATE_GLSL=`
uniform sampler2D uPlate;
uniform vec2 uPlateSize;
uniform vec4 uSource;
bool standingArt(){return uPlateSize.x==1364. && uPlateSize.y==2048.;}
vec3 original(vec2 uv){
  return texture2D(uPlate,(uSource.xy+uv*uSource.zw)/uPlateSize).rgb;
}
`;
// Keep each fold attached to its own animated wing.
export function createBowShader(PIXI,texture,role,detail){
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
uniform vec2 size;
uniform float side;
${PLATE_GLSL}
void main(){
  vec2 p=vUv*size;
  float x=side<0.?1.-vUv.x:vUv.x;
  float t=smoothstep(.04,.84,x);
  float bend=(side<0.?1.:-1.)*(.5-t)*1.8;
  float y=p.y-.50*size.y+bend;
  float h=(size.y*.5-5.)*(.54+.46*t)-1.35*sin(6.28*x+side*.75);
  float w=min(x*size.x-.6,(1.-x)*size.x-4.5);
  if(side==0.){
    h=size.y*.5-5.;
    w=min(p.x,size.x-p.x)-6.;
    y=p.y-size.y*.5;
  }
  if(uSource.z>0. && !standingArt()){
    if(side==0.){w-=4.6;h-=3.6;}
    else{ h=mix(h,12.5+4.5*t,.94);w+=1.4; }
  }
  if(standingArt()){
    if(side==0.){w-=1.1;h-=3.;}
    else{
      h=13.7+5.5*t;
      y-=side<0.?1.3:1.;
      w-=side<0.?4.2:2.;
    }
  }
  float corner=side==0.?4.:(uSource.z>0.?5.:7.);
  vec2 v=vec2(w,h-abs(y));
  float d=min(min(v.x,v.y)-corner,0.)+corner;
  if(max(v.x,v.y)<corner)d=corner-length(v-vec2(corner));
  float a=smoothstep(-.8,.85,d);
  float norm=y/h;
  vec4 ink=texture2D(uSampler,vUv);
  vec3 color=vec3(.414,.331,.433);
  float fold=norm+.34*sin(3.35*x)+.09*side;
  color+=.025-.035*norm;
  if(side!=0.){
    color-=.153*exp(-abs(fold)*6.)*(1.-smoothstep(.49,.92,x));
    color+=.092*exp(-abs(fold+.29)*5.);
    color-=.076*(1.-smoothstep(.13,.42,x));
    color+=.033*smoothstep(.48,.94,x);
    color-=.052*exp(-abs(norm-.56*x)*8.)*(1.-t);
    color-=.042*exp(-abs(norm+.74)*15.)*t;
  }else{
    color+=.092*exp(-abs(x-.43)*7.)-.04*abs(norm);
  }
  float pigment=smoothstep(.6,1.,ink.a)*(1.-smoothstep(.55,.74,ink.r));
  color=mix(color,ink.rgb,.19*pigment);
  color=mix(vec3(.218,.158,.251),color,smoothstep(.22,2.1,d));
  if(uSource.z>0. && !standingArt()){
    vec3 ref=original(vUv);
    color=mix(color,ref,smoothstep(-.6,.78,d)*(1.-smoothstep(.54,.69,ref.r)));
    if(side<0.)a*=smoothstep(2.1,4.,p.x-.045*(p.y-21.));
    // Carry the fold into the edge without sampling the white trim behind it.
    if(side<0.) {
      vec3 seam=original(vec2(max(.19,vUv.x),vUv.y));
      color=mix(color,seam,smoothstep(.45,2.,d)*(1.-smoothstep(.1,.24,vUv.x)));
    }
  }
  if(standingArt()){
    vec3 pigment=original(vUv);
    color=mix(color,pigment,smoothstep(-.8,.95,d)*(1.-smoothstep(.57,.7,pigment.r)));
    if(side<0.){
      float seam=smoothstep(5.,15.,p.x);
      a*=smoothstep(8.,11.,p.x-.22*(p.y-21.));
      color=mix(vec3(.29,.23,.286),color,seam);
    }
  }
  gl_FragColor=vec4(color*a,a);
}`,{...plateUniforms(detail,texture),uSampler:texture,size:new Float32Array([texture.width,texture.height]),side:role==='bow_l'?-1:role==='bow_r'?1:0});
}
// Keep the light piping and dark inlay on the same mesh, including
// the section revealed by the swinging bow tails.
export function createTrimShader(PIXI,texture,detail){
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
uniform vec2 size;
${PLATE_GLSL}
float lineDist(vec2 p,vec2 a,vec2 b){
  vec2 v=b-a;
  return length(p-a-v*clamp(dot(p-a,v)/dot(v,v),0.,1.));
}
void main(){
  vec2 p=vUv*size;
  vec4 c=texture2D(uSampler,vUv);
  if(size.x==157. && uSource.z>0.){
    // The turned cuff and the sleeve share this mesh. Borrow only the
    // fabric, keeping skin and the back lock on their articulated meshes.
    vec3 ref=original(vUv);
    float material=smoothstep(.021,.054,ref.r-ref.g)*(1.-smoothstep(.66,.82,ref.r));
    float inside=smoothstep(.78,.99,c.a);
    c.rgb=mix(c.rgb,ref*c.a,material*inside*.91);
    gl_FragColor=c;
    return;
  }
  // Raised sleeve's unpainted shoulder pad pokes above the cape on roll.
  // Keep the stitched sleeve and let the underlying hair show through.
  if(size.x==203.){
    float pad=smoothstep(132.,138.,p.x)*(1.-smoothstep(39.,43.,p.y-.85*(p.x-140.)));
    gl_FragColor=c*(1.-pad);
    return;
  }
  bool stand=size.x>350.;
  bool left=vUv.x<.42;
  vec2 a=left?(stand?vec2(102.,53.):vec2(81.,5.)):(stand?vec2(283.,15.):vec2(248.,12.));
  vec2 b=left?(stand?vec2(118.,118.):vec2(93.,106.)):(stand?vec2(210.,120.):vec2(172.,110.));
  vec2 tip=left?(stand?vec2(148.,51.):vec2(120.,45.)):(stand?vec2(190.,45.):vec2(160.,43.));
  if(uSource.z==327. && left){
    a.x-=2.65*sin(3.14159*clamp((p.y-5.)/101.,0.,1.));
    tip.x-=2.;
  }
  float d=min(lineDist(p,a,b),lineDist(p,b,tip));
  float rise=smoothstep(a.y-6.,a.y+4.,p.y);
  float zone=(1.-smoothstep(10.,21.,d))*rise;
  float side=left?1.:-1.;
  float dx=side*(p.x-mix(a.x,b.x,(p.y-a.y)/(b.y-a.y)));
  float inner=side*(mix(tip.x,b.x,(p.y-tip.y)/(b.y-tip.y))-p.x);
  float wedge=min(dx,inner);
  float inside=smoothstep(-.5,.5,wedge);
  vec3 fabric=mix(vec3(.718,.620,.689),vec3(.613,.515,.586),smoothstep(0.,22.,-dx));
  vec3 lining=mix(vec3(.31,.24,.31),vec3(.40,.32,.394),smoothstep(.0,21.,wedge));
  vec3 pigment=mix(fabric,lining,inside);
  pigment=mix(pigment,vec3(.255,.195,.274),1.-smoothstep(3.,4.3,d));
  pigment=mix(pigment,vec3(.886,.848,.91),1.-smoothstep(1.1,2.65,d));
  if(!stand){
    float point=smoothstep(74.,104.,p.y);
    float stroke=1.-smoothstep(1.25+point,2.65+point,d);
    pigment=mix(pigment,vec3(.895,.865,.92),stroke);
  }
  zone=max(zone,inside*rise*(1.-smoothstep(22.,33.,d)));
  float keep=max(c.a,rise*max(1.-smoothstep(4.,5.,d),inside));
  c=mix(c,vec4(pigment*keep,keep),zone);
  if(standingArt()){
    vec3 dye=original(vUv);
    float line=1.-smoothstep(3.,9.,d);
    float safe=smoothstep(45.,65.,p.y)*(1.-smoothstep(116.,132.,p.y));
    float cloth=smoothstep(.48,.63,dye.r)*(1.-smoothstep(.78,.88,dye.r));
    float edge=left?1.-smoothstep(52.,92.,p.x):smoothstep(245.,305.,p.x);
    c.rgb=mix(c.rgb,dye*c.a,max(safe*line,cloth*edge));
  }
  if(uSource.z==327.){
    // The piping starts inside the cape, not in the hair exposed on roll.
    if(left){
      float seam=1.-smoothstep(4.,10.,abs(dx));
      c*=mix(1.,smoothstep(10.,15.,p.y-.32*dx),seam);
    }
    // Reuse woven edging, but never paint the free ends of the tie into it.
    vec3 cloth=original(vUv);
    // The two unobstructed shoulder panels travel with the cape mesh.
    // Keep the bow, skin, hair and undershirt out of their sampling region.
    float outer=left?1.-smoothstep(69.,82.,p.x):smoothstep(201.,236.,p.x);
    float fabric=smoothstep(.45,.55,cloth.r)*(1.-smoothstep(.75,.83,cloth.r));
    float panel=outer*smoothstep(7.,19.,p.y)*fabric;
    if(left)panel*=smoothstep(54.,73.,p.y)+(1.-smoothstep(54.,73.,p.y))*(1.-smoothstep(41.,51.,p.x));
    c.rgb=mix(c.rgb,cloth*c.a,panel);
    float stripe=(1.-smoothstep(4.,10.,d))*smoothstep(8.,23.,p.y);
    float safe=smoothstep(.26,.48,cloth.r);
    // The drawn ribbon occludes short sections of piping in the source.
    // Preserve a fine continuous core underneath the moving tie.
    float core=1.-smoothstep(.65,1.65,d);
    cloth=mix(cloth,max(cloth,vec3(.84,.81,.88)),core);
    c.rgb=mix(c.rgb,cloth*c.a,stripe*safe*mix(.83,.98,smoothstep(1.,3.4,d))*(1.-smoothstep(46.,56.,p.y)*(1.-smoothstep(76.,88.,p.y))*(1.-smoothstep(86.,99.,p.x))));
  }
  gl_FragColor=c;
}`,{...plateUniforms(detail,texture),uSampler:texture,size:new Float32Array([texture.width,texture.height])});
}

export function createCollarShader(PIXI,texture,neck,detail) {
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
${PLATE_GLSL}
uniform float isNeck,standing;
void main(){
  vec4 c=texture2D(uSampler,vUv);
  if(isNeck>.5){
    vec3 top=texture2D(uSampler,vec2(.46,.225)).rgb;
    vec3 bottom=texture2D(uSampler,vec2(.46,.755)).rgb;
    vec3 skin=mix(top,bottom,smoothstep(.26,.73,vUv.y));
    float light=smoothstep(.14,.42,vUv.y);
    float side=smoothstep(.32,.48,abs(vUv.x-.5));
    c.rgb=skin*c.a*(.884+.116*light-.055*side);
    if(standingArt()){
      vec3 pigment=original(vec2(clamp(vUv.x,.27,.80),.377));
      float flesh=smoothstep(.62,.84,pigment.r)*smoothstep(.034,.113,pigment.r-pigment.g);
      float safe=smoothstep(355.,368.,323.+111.*vUv.y);
      flesh*=smoothstep(.82,.9,pigment.r)*(1.-smoothstep(.955,.99,pigment.r));
      c.rgb=mix(c.rgb,pigment*c.a,flesh*safe*.66);
      c.rgb-=vec3(.045,.04,.04)*c.a*(1.-smoothstep(.27,.4,vUv.y));
      c*=mix(1.,smoothstep(7.,11.,vUv.x*81.),safe);
    }
    if(uSource.z>0. && !standingArt()){
      float x=vUv.x*uSource.z;
      float throat=smoothstep(.14,.32,vUv.y)*(1.-smoothstep(.43,.59,vUv.y));
      c*=1.-throat*(1.-smoothstep(10.,12.,x));
      c.rgb+=vec3(.014,.019,.013)*throat*c.a;
      float shade=smoothstep(.36,.49,vUv.x)*(1.-smoothstep(.57,.84,vUv.x));
      c.rgb+=vec3(.005,.014,.011)*shade*throat*c.a;
      // Keep the pigment just below the jaw. Beyond that row the plate
      // contains the stationary collar edge, which would turn with the neck.
      vec3 paint=original(vec2(clamp(vUv.x,.29,.80),.392));
      c.rgb=mix(c.rgb,paint*c.a,throat*.47);
      // Restore the soft side contour and reflected shadow beneath the chin.
      float edge=min(x-11.,uSource.z-x-1.);
      float line=(1.-smoothstep(.1,2.7,edge))*throat;
      float falloff=(1.-smoothstep(0.,8.,edge))*throat;
      c.rgb=mix(c.rgb,vec3(.38,.255,.292)*c.a,.69*line);
      c.rgb-=vec3(.058,.071,.067)*falloff*c.a;
      vec3 grain=original(vUv);
      float skinTone=smoothstep(.81,.94,grain.r)*smoothstep(.063,.13,grain.r-grain.g);
      float clean=smoothstep(309.,315.,277.+vUv.y*105.)*(1.-smoothstep(321.,326.,277.+vUv.y*105.));
      // Keep paper highlights and white piping out of the moving neck.
      vec3 tint=clamp(grain-paint,vec3(-.035),vec3(.025));
      c.rgb+=tint*c.a*clean*skinTone*smoothstep(1.,6.,edge)*.68;
    }
  }else{
      // Rebuild only the raised collar in blouse coordinates. Both atlases
      // contain part of the old hair, neck and trim at the top of the shirt.
      vec2 p=vUv*mix(vec2(261.,571.),vec2(293.,652.),standing);
      float mid=mix(144.,166.,standing);
      float side=sign(p.x-mid);
      float halfSpan=mix(49.,64.,standing);
      float x=(p.x-mid)/halfSpan;
      float h=p.y/mix(1.,1.14,standing);
      float outer=abs(x);
      float top=17.-7.*outer+2.1*x*x-1.2*x-(1.-standing)*1.8;
      float inner=standing>.5?.42-.0086*(h-15.):.151-.0039*(h-15.);
      if(uSource.z>0. && !standingArt()) {
        // Trace the asymmetrical faced opening around the throat.
        top=mix(top,side<0.?15.-3.*outer:15.9-2.4*outer-3.6*smoothstep(.61,1.06,outer),smoothstep(.03,.34,outer));
        inner-=.036*side;
        inner=mix(inner,(side<0.?5.8:4.7)/halfSpan-.00238*(h-18.),smoothstep(13.,20.,h));
        inner-=.045*smoothstep(30.,43.,h);
      }
      if(uSource.z>0.)top+=1.5-1.5*outer;
      if(standingArt()){
        // The painted notch narrows towards the bow.
        mid=162.2;
        x=(p.x-mid)/56.;
        side=sign(x);
        outer=abs(x);
        halfSpan=56.;
        top=22.-7.7*outer-3.45*side*outer;
        top-=2.6*smoothstep(.68,.96,outer);
        inner=max(.008,(6.6-.219*(h-22.))/halfSpan);
      }
      if(uSource.z>0. && !standingArt()){
        top-=2.*smoothstep(.54,.98,outer);
        inner*=1.08;
      }
      float innerD=(outer-inner)*halfSpan;
      // Short left lapel on both portraits. Only widen it below the
      // top fold where it disappears behind the two moving bow wings.
      if(uSource.z>0. && side<0.){
        float drop=standingArt()?22.:15.;
        float halfLeft=standingArt()?30.:24.;
        float t=smoothstep(drop+4.,drop+19.,h);
        float leftEdge=halfLeft+(halfSpan-halfLeft+5.)*t;
        outer=abs(p.x-mid)/leftEdge;
        top=drop-3.3*outer;
      }
      float d=min(h-top,innerD)-1.4*pow(max(0.,1.-abs(h-top-innerD)/5.6),2.);
      float curve=clamp((outer-.83)/.42,0.,1.);
      d=min(d,h-top-20.*curve*curve);
      float cover=smoothstep(-.92,.92,d);
      float reach=standing>.5?1.-smoothstep(1.12,1.27,outer):1.-smoothstep(1.39,1.65,outer);
      float weight=1.-smoothstep(45.,59.,h);
      // The small throat opening ends behind the knot, never on top of it.
      float base=uSource.z>0.?smoothstep(40.,43.,h+1.25*min(4.,abs(p.x-144.))):smoothstep(43.,46.,h);
      if(standingArt())base=smoothstep(42.,46.,h);
      cover=max(cover,base);
      if(uSource.z>0. && side<0.){
        reach=max(reach,1.-smoothstep(1.28,1.69,abs(x)));
        cover*=1.-smoothstep(1.02,1.12,outer);
        cover=max(cover,base);
      }
      float fold=smoothstep(0.,8.,innerD);
      float rim=1.-smoothstep(.1,1.65,abs(d));
      float piping=1.-smoothstep(.15,1.38,abs(h-top-3.0));
      vec3 cloth=mix(vec3(.24,.182,.245),vec3(.346,.267,.335),fold);
      cloth+=vec3(.050,.042,.055)*piping;
      cloth-=.050*smoothstep(24.,45.,h);
      if(standing<.5){
        float pleat=abs(p.x-146.-side*24.-side*.135*(h-14.));
        cloth+=.11*(1.-smoothstep(1.,4.,pleat))-.072*(1.-smoothstep(0.,2.,abs(pleat-5.)));
        cloth+=.032;
      }
      cloth+=.024*side-.030*smoothstep(.72,1.05,outer);
      cloth+=vec3(.075,.062,.075)*(1.-smoothstep(.4,2.8,abs(innerD-4.)));
      cloth=mix(cloth,vec3(.188,.139,.199),rim*.90);
      if(uSource.z>0. && !standingArt()){
        vec3 ref=original(vUv);
        float safe=(1.-smoothstep(.47,.55,ref.r))*smoothstep(.026,.074,ref.r-ref.g);
        safe=max(safe,(1.-smoothstep(.47,.56,ref.r))*smoothstep(.012,.038,ref.r-ref.g));
        float panel=(1.-smoothstep(.46,.56,ref.r))*smoothstep(.02,.046,ref.r-ref.g);
        cloth=mix(cloth,ref,max(safe,panel)*smoothstep(-1.,.35,d));
      }
      if(standingArt()){
        vec3 ref=original(vUv);
        float dye=1.-smoothstep(.43,.62,ref.r);
        float safe=smoothstep(.012,.046,ref.r-ref.g);
        cloth=mix(cloth,ref,dye*safe*smoothstep(-.55,1.15,d));
      }
      // Suppress the baked rectangular tab reaching into the nape.
      c=mix(c,vec4(cloth*cover,cover),weight*reach);
      if(h<36. && outer>.91) {
        float endY=top+20.*curve*curve-1.;
        c*=smoothstep(endY-1.,endY+1.,h);
        if(standing<.5)c*=1.-smoothstep(1.05,1.33,outer)*(1.-smoothstep(27.,36.,h));
      }
      // Continue the dark fabric behind the moving bow rather than
      // exposing the white flecks of the old baked-in bow at its sides.
      vec2 q=p/mix(vec2(1.),vec2(1.14,1.16),standing);
      float body=smoothstep(32.,53.,q.y)*(1.-smoothstep(91.,118.,q.y));
      float left=76.+max(0.,q.y-78.)*.34;
      float right=202.-max(0.,q.y-48.)*.52;
      float innerPanel=smoothstep(left-4.,left+3.,q.x)*(1.-smoothstep(right-1.,right+4.,q.x));
      vec3 lining=mix(vec3(.255,.194,.263),vec3(.339,.267,.329),smoothstep(67.,112.,q.y));
      if(uSource.z>0. && !standingArt()){
        vec3 ref=original(vUv);
        float wedge=1.-smoothstep(10.,16.,abs(q.x-130.-.09*(q.y-70.)));
        lining=mix(lining+.04,ref,wedge*smoothstep(68.,89.,q.y));
      }
      c.rgb=mix(c.rgb,lining*c.a,innerPanel*body*.92);
  }
  gl_FragColor=c;
}`,{...plateUniforms(detail,texture),uSampler:texture,isNeck:neck?1:0,standing:texture.width===293?1:0});
}

export function createJawShader(PIXI,texture,detail) {
  const {width:w,height:h}=texture;
  const guide=jawGuides[w+'x'+h];
  if(!guide)return null;
  // Compile the convex envelope into constant inward normals once per rig.
  const lines=guide.slice(1).map(([x,y],i)=>{
    const [a,b]=guide[i],len=Math.hypot(x-a,y-b);
    const nx=(y-b)/len,ny=(a-x)/len;
    return '  d=joinEdge(d,dot(p,vec2('+nx.toFixed(7)+','+ny.toFixed(7)+'))+'+(-a*nx-b*ny).toFixed(6)+');';
  });
  const start=w===216?116:143;
  const fragment=`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
${PLATE_GLSL}
float joinEdge(float x,float y){
  float h=max(1.-abs(x-y)/1.95,0.);
  return min(x,y)-.4875*h*h;
}
void main(){
  vec4 src=texture2D(uSampler,vUv);
  vec2 p=vUv*vec2(${w}.0,${h}.0);
  float d=500.;
${lines.join('\n')}
  float weight=smoothstep(${start}.0,${start+26}.0,p.y);
  float a=smoothstep(-.56,.56,d);
  float stroke=1.-smoothstep(.70,1.96,d);
  vec3 skin=vec3(.978,.914,.87);
  vec2 offset=vec2(1./${w}.0,1./${h}.0);
  vec3 avg=.25*(texture2D(uSampler,vUv+offset).rgb+texture2D(uSampler,vUv-offset).rgb
      +texture2D(uSampler,vUv+offset*vec2(-1.,1.)).rgb+texture2D(uSampler,vUv+offset*vec2(1.,-1.)).rgb);
  vec3 clean=mix(src.rgb,avg,.73*smoothstep(.78,.92,src.r));
  vec3 paper=mix(skin,clean,smoothstep(5.,14.,d)*mix(smoothstep(.7,.935,src.r),1.,smoothstep(10.,21.,d)));
  if(uSource.z>0. && !standingArt()){
    // Sample the nose and cheeks without copying animated features.
    vec3 ref=original(vUv);
    float cheek=smoothstep(133.,145.,p.y-.105*(p.x-54.));
    float lips=1.-smoothstep(.84,1.15,length((p-vec2(94.,181.))/vec2(24.,14.)));
    float keep=cheek*(1.-lips)*smoothstep(.81,.94,ref.r)*smoothstep(10.,18.,d);
    // Keep painted shading under the eyes within the exposed cheek.
    float nose=1.-smoothstep(.72,1.,length((p-vec2(92.,147.))/vec2(16.,14.)));
    paper=mix(paper,ref,max(.96*keep,nose*smoothstep(.58,.8,ref.r)));
    stroke=1.-smoothstep(1.19,2.6,d);
  }
  if(standingArt()){
    vec3 paint=original(vUv);
    vec2 q=p+uSource.xy;
    float zone=smoothstep(269.,279.,q.y)*(1.-smoothstep(321.,332.,q.y));
    float lips=1.-smoothstep(.76,1.,length((q-vec2(669.,318.))/vec2(19.,12.)));
    paper=mix(paper,paint,zone*(1.-lips)*smoothstep(.7,.9,paint.r)*smoothstep(4.,9.,d));
    stroke=1.-smoothstep(1.28,3.1,d);
  }
  vec3 rgb=mix(paper,vec3(.352,.257,.296),stroke*.9);
  // The original ink belongs to the jaw. Use its full tonal range
  // inside the moving silhouette, never the adjacent neck or hair.
  if(uSource.z>0. && !standingArt()){
    // Smooth along the painted contour, never across the skin/hair edge.
    float band=(1.-smoothstep(4.,8.,d))*smoothstep(20.,33.,p.x)*(1.-smoothstep(176.,185.,p.x));
    float leftSlope=mix(1.21,.54,smoothstep(33.,78.,p.x));
    float rightSlope=mix(-.23,-.88,smoothstep(112.,180.,p.x));
    vec2 tangent=normalize(vec2(1.,mix(leftSlope,rightSlope,smoothstep(89.,97.,p.x))))/uSource.zw;
    vec3 ink=.54*original(vUv)+.23*(original(vUv-tangent)+original(vUv+tangent));
    // Where the jaw crosses skin, retain the thin brown outline. Keep a
    // continuous dark edge even if an antialiased sample is nearly white.
    float neck=smoothstep(74.,88.,p.x)*(1.-smoothstep(137.,151.,p.x));
    vec3 rim=mix(vec3(.233,.179,.209),vec3(.399,.273,.273),neck);
    float edge=1.-smoothstep(.55,2.15,d);
    ink=min(ink,mix(vec3(1.),rim,edge*.91));
    float matte=smoothstep(1.1,3.55,d);
    ink=mix(ink,min(ink,paper),matte*.29);
    // Filter block highlights across the narrow chin band during oblique turns.
    float chin=smoothstep(78.,91.,p.x)*(1.-smoothstep(132.,152.,p.x));
    ink=mix(ink,mix(rim,paper,smoothstep(.45,3.4,d)),chin*.23);
    ink=min(ink,paper+vec3(.002));
    rgb=mix(rgb,ink,band);
  }
  gl_FragColor=mix(src,vec4(rgb*a,a),weight);
}
`;
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,fragment,{...plateUniforms(detail,texture),uSampler:texture});
}

// Shared GLSL eyelid curve (must match computeEyelidCurves in JS!)
const EYELID_CURVE_GLSL = `
void evalEyelid(float openVal, float smileVal, float tiltVal, float uu, float closeBase, out float lidTop, out float lidBot, out float shut) {
  float o = clamp(openVal, 0.0, 1.0);
  float s = clamp(smileVal, 0.0, 1.0);
  float tilt = clamp(tiltVal, -0.6, 0.6);
  shut = 1.0 - smoothstep(0.03, 0.995, o);
  float u = clamp(uu, -1.2, 1.2);
  float slantOffset = tilt * u * 0.42 * (1.0 - shut * 0.85);
  float engage = smoothstep(0.0, 0.08, max(shut, abs(tilt) * 0.5));
  float lashRestTop = -1.0 + 0.10 * u * u;
  float clipPad = 0.18 * smoothstep(0.04, 0.22, shut);
  float clipTopOpen = mix(-1.38, lashRestTop + slantOffset, engage);
  float botOpen = 1.32 - 0.10 * u * u - 0.36 * s * (1.0 - 0.55 * u * u);
  float closedCurve = closeBase + 0.10 * (1.0 - u * u) - 0.06 * s * (1.0 - u * u);
  lidTop = mix(clipTopOpen, closedCurve, shut) + clipPad;
  float botShut = smoothstep(0.30, 1.0, shut);
  lidBot = mix(botOpen, closedCurve, botShut);
}
`;

// EyeWhite + Iris shader:
// uMode = 0.0 -> sclera (eye_white): clips smoothly between lidTop & lidBot with upper-lid AO.
// uMode = 1.0 -> iris: shifts UV by gaze, clips strictly by uMaskSampler (sclera alpha) AND lidTop/lidBot!
const EYE_FRAGMENT_SHADER = `
precision highp float;
${PLATE_GLSL}
varying vec2 vUv;
uniform sampler2D uSampler;
uniform sampler2D uMaskSampler;
uniform vec4 uLayerRect; // [x, y, w, h] of rendered mesh quad in artwork canvas px
uniform vec4 uTexRect;   // [x, y, w, h] of uSampler texture in artwork canvas px
uniform vec4 uMaskRect;  // [x, y, w, h] of eye_white in artwork canvas px
uniform vec4 uEyeGeom;   // [cx, cy, rx, ry] of eye opening in artwork canvas px
uniform vec4 uEyeState;  // [open, gazeX, gazeY, smile]
uniform float uLidTilt;  // expression upper-lid slant (-0.6..+0.6)
uniform float uShimmer;  // ultra-subtle living iris highlight shimmer (0.0 at frozen rest)
uniform float uSide;     // -1.0 left, +1.0 right
uniform float uMode;     // 0.0 sclera, 1.0 iris
uniform float uCloseBase;// normalized closed-eye Y position
uniform vec2 uIrisMaxShift; // [maxDx, maxDy] in canvas px

${EYELID_CURVE_GLSL}

void main() {
  vec2 p = uLayerRect.xy + vUv * uLayerRect.zw;
  float rx = max(4.0, uEyeGeom.z);
  float ry = max(4.0, uEyeGeom.w);
  float uu = ((p.x - uEyeGeom.x) * uSide) / rx;
  float yy = (p.y - uEyeGeom.y) / ry;

  float lidTop, lidBot, shut;
  evalEyelid(uEyeState.x, uEyeState.w, uLidTilt, uu, uCloseBase, lidTop, lidBot, shut);

  float feather = max(0.05, 1.4 / ry);
  // Account for the incline of the inked lid at partial closure, especially
  // at the inner canthus. The left and right atlases have different slopes.
  float midBlink=4.*shut*(1.-shut);
  float guard=(uSide<0.?(.155-.19*uu):(.12+.19*uu))*midBlink;
  float topMask = smoothstep(lidTop - feather + guard, lidTop + feather * 0.4 + guard, yy);
  float botMask = 1.0 - smoothstep(lidBot - feather * 0.4, lidBot + feather, yy);
  float closeFade = 1.0 - smoothstep(0.78, 0.95, shut);
  // Match the shallow, sloping lower edge of the reference when open.
  if(uMaskRect.z==59. || (uMaskRect.z==63. && uMaskRect.w==37.)){
    float lower=mix(1.16+.10*uu,1.3,smoothstep(.0,.42,shut));
    if(uSource.z>0.)lower+=.046*(1.-smoothstep(.04,.34,shut));
    botMask*=1.-smoothstep(lower-.11,lower+.09,yy);
  }
  // At the last stage of a blink the painted iris must vanish together
  // with the sclera, before the thin closed lash replaces the open stroke.
  if(uPlateSize.x==1200. && uPlateSize.y==1800.){
    closeFade*=1.-smoothstep(.59,.815,shut);
  }
  float lidMask = topMask * botMask * closeFade;

  if (lidMask <= 0.001) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec4 col;
  if (uMode > 0.5) {
    // Shift iris by gaze (note: gazeY > 0 is up, canvas Y is down)
    vec2 shift = vec2(uEyeState.y * uIrisMaxShift.x, -uEyeState.z * uIrisMaxShift.y);
    // Recenter the painted iris beneath the upper lid in the tilted portrait.
    bool lifted=uTexRect.w==41. && (uTexRect.z==42. || uTexRect.z==43.);
    if(lifted) shift+=vec2(uSide<0.?-2.8:-1.7,-.65);
    if(standingArt()) shift+=vec2(uSide<0.?-.4:1.,-1.);
    vec2 sampleP = p - shift;
    vec2 irisUv = (sampleP - uTexRect.xy) / max(uTexRect.zw, vec2(1.0));
    float inIris = step(0.0, irisUv.x) * step(irisUv.x, 1.0) * step(0.0, irisUv.y) * step(irisUv.y, 1.0);
    col = texture2D(uSampler, clamp(irisUv, 0.0, 1.0)) * inIris;

    if(lifted){
      vec2 dx=vec2(.023,0.);
      vec4 blur=.5*(texture2D(uSampler,irisUv+dx)+texture2D(uSampler,irisUv-dx));
      col=mix(col,blur,.46*smoothstep(.2,.96,col.a));
      float top=1.-smoothstep(.27,.81,irisUv.y);
      col.rgb=mix(col.rgb,vec3(.238,.154,.315)*col.a,.26*top);
      col.rgb*=vec3(.972,.958,.988);
    }
    if(uSource.z>0. && !standingArt()){
      vec2 uv=irisUv+vec2(uSide<0.?-.067:-.04,-.016);
      vec3 ref=original(uv);
      float y=uv.y-(uSide<0.?.27:.30)-.14*(uv.x-.5);
      float core=smoothstep(.063,.135,y)*(1.-smoothstep(.88,.96,uv.y));
      col.rgb=mix(col.rgb,ref*col.a,core);
      float rim=smoothstep(.69,.82,uv.y)*(1.-smoothstep(.84,.91,uv.y));
      col.rgb*=1.-.085*rim;
    }
    // Strict sclera alpha mask clipping: iris NEVER leaks outside eye_white!
    vec2 maskUv = (p - uMaskRect.xy) / max(uMaskRect.zw, vec2(1.0));
    float inMask = step(0.0, maskUv.x) * step(maskUv.x, 1.0) * step(0.0, maskUv.y) * step(maskUv.y, 1.0);
    float scleraAlpha = texture2D(uMaskSampler, clamp(maskUv, 0.0, 1.0)).a * inMask;
    float clipA = smoothstep(0.08, 0.45, scleraAlpha);
    col *= clipA;
    if(uSource.z>0. && !standingArt()){
      // Translate the complete painted iris and its fine perimeter together.
      // Restrict source samples to the aperture below the upper lash.
      vec2 gaze=vec2(uEyeState.y,-uEyeState.z)*uIrisMaxShift;
      vec2 pos=p-gaze;
      vec2 uv=(pos-uSource.xy)/uSource.zw;
      float under=pos.y-(uSide<0.?198.:213.)-(uv.x-.5)*5.;
      float useInk=smoothstep(.1,2.3,under)*(1.-smoothstep(.39,.48,abs(uv.x-.5)));
      useInk*=1.-smoothstep(.84,.96,uv.y);
      vec3 ink=original(uv);
      // Limit outer ink by the moving iris, rather than the lid's fixed x.
      float fade=1.-smoothstep(.38,.49,abs(uv.x-.5));
      float edge=1.-smoothstep(.87,.98,uv.y);
      useInk=max(useInk,fade*edge*smoothstep(1.,3.,under));
      // Retain the painted lower iris rim at neutral gaze. Restrict
      // overscan to the eyelid and withdraw it before blink or gaze travel.
      float inner=1.-smoothstep(.33,.46,abs(uv.x-.5));
      float rim=inner*smoothstep(.58,.73,uv.y)*(1.-smoothstep(.87,.97,uv.y));
      // Ease the painted lower edge back inside the aperture during gaze.
      float room=(1.-smoothstep(1.5,6.,length(gaze)))*(1.-smoothstep(.03,.28,shut));
      clipA=max(clipA,rim*room);
      col=mix(col,vec4(ink*clipA,clipA),useInk);
    }

    // Restore the ink and the translucent lower rim in pupil space.
    // The sampling window follows the pupil, never the blinking lid.
    if(uSource.z>0.){
      bool left=uSide<0.;
      vec2 v=p-vec2(uEyeState.y,-uEyeState.z)*uIrisMaxShift;
      vec2 center=standingArt()?(left?vec2(620.,251.):vec2(738.,256.))
                               :(left?vec2(539.,210.):vec2(646.,222.));
      vec2 local=v-center;
      float height=standingArt()?13.:12.;
      float tilt=standingArt()?.07:.15;
      float vertical=local.y-tilt*local.x;
      float edge=standingArt()?18.5:16.;
      float core=1.-smoothstep(edge-2.,edge+.85,abs(local.x));
      core*=smoothstep(standingArt()?-11.:-10.,-6.,vertical)*(1.-smoothstep(height-1.,height+1.25,vertical));
      if(standingArt()){
        float top=left?242.+.106*local.x:247.+.088*local.x;
        v.y=max(top+.8,v.y);
      }
      vec3 paint=texture2D(uPlate,v/uPlateSize).rgb;
      col=mix(col,vec4(paint,1.)*clipA,core);
    }

    // Ultra-subtle iris specular highlight micro-shimmer (strictly 0 when uShimmer == 0 at rest!)
    if (uShimmer > 0.001 && col.a > 0.05) {
      vec3 unpre = col.rgb / max(col.a, 0.001);
      float luma = dot(unpre, vec3(0.299, 0.587, 0.114));
      float spec = smoothstep(0.78, 0.96, luma);
      col.rgb = min(col.rgb + vec3(0.05, 0.04, 0.06) * spec * uShimmer * col.a, vec3(col.a));
    }
  } else {
    col = texture2D(uSampler, vUv);
    if(uMaskRect.z==66. || uMaskRect.z==65.){
      col.rgb=mix(col.rgb,vec3(.983,.917,.868)*col.a,.61);
    }
    if(uMaskRect.z==59. || (uMaskRect.z==63. && uMaskRect.w==37.)){
      col.rgb=mix(col.rgb,vec3(.991,.923,.877)*col.a,.56);
    }
  }

  // Subtle upper-eyelid ambient occlusion shadow (zero at open=1.0, engages naturally during blinks!)
  float aoDist = smoothstep(lidTop, lidTop + 0.36, yy);
  float aoStrength = 0.14 * smoothstep(0.04, 0.65, shut);
  float ao = 1.0 - aoStrength * (1.0 - aoDist);
  col.rgb *= ao;

  gl_FragColor = col * lidMask;
}
`;

// Upper lash shader: preserves original crisp lash artwork at rest and smoothly
// keeps thickness & subtle closed-lash elegance as the upper lash mesh descends.
const LASH_FRAGMENT_SHADER = `
precision highp float;
${PLATE_GLSL}
varying vec2 vUv;
uniform sampler2D uSampler;
uniform vec4 uEyeState; // [open, gazeX, gazeY, smile]
uniform vec4 uRestLid;

void main() {
  vec4 col = texture2D(uSampler, vUv);
  if(uRestLid.x==30. || uRestLid.x==39.) {
    col.rgb*=.78;
    col*=1.+.22*(1.-col.a);
  }
  if(uSource.z>0. && !standingArt()){
    vec3 ref=original(vUv);
    bool left=uSource.x<600.;
    float x=vUv.x;
    float y=vUv.y*uSource.w;
    float slope=y-(left?13.+6.*x:12.+10.*x);
    float edge=left?1.-x:x;
    float band=smoothstep(-7.,-4.,slope)*(1.-smoothstep(3.+6.*pow(edge,5.),5.+10.*pow(edge,5.),slope));
    float a=(1.-smoothstep(.24,.71,ref.r))*band;
    // Fine crease and outer corner follow the upper lid, including blinks.
    float crease=(1.-smoothstep(.3,1.33,abs(slope+7.5-2.5*x*x)))
      *smoothstep(.11,.32,x)*(1.-smoothstep(.78,.93,x));
    a=max(a,.105*crease);
    float along=left?x:1.-x;
    float tail=slope-(left?2.:1.);
    float line=along-(left?.134:.079)-tail*(left?.006:.012);
    float tip=(1.-smoothstep(.004,.033,abs(line)))*smoothstep(-1.,2.,tail)*(1.-smoothstep(6.,left?13.:18.,tail));
    a=max(a,tip);
    ref=mix(ref,vec3(.24,.177,.241),tip);
    vec4 ink=vec4(min(ref,vec3(.44,.37,.41))*a,a);
    float lineBand=smoothstep(-4.,-1.8,slope)*(1.-smoothstep(2.5,4.5,slope));
    ink=mix(ink,vec4(ref,1.),lineBand*smoothstep(.075,.18,along)*(1.-smoothstep(.82,.93,along)));
    // Restore the painted crease only inside the lash zone, excluding fringe.
    float zone=smoothstep(-11.,-6.,slope)*(1.-smoothstep(2.,4.,slope));
    zone*=smoothstep(.06,.14,along)*(1.-smoothstep(.86,.94,along));
    float keep=zone*smoothstep(.7,.985,uEyeState.x)*smoothstep(-9.,-4.5,slope)*smoothstep(.14,.35,along)*(1.-smoothstep(.78,.89,along));
    vec2 dx=vec2(.013,0.);
    vec3 paint=mix(original(vUv),.5*(original(vUv-dx)+original(vUv+dx)),.58*(1.-smoothstep(-5.,-2.,slope)));
    // Exclude dark points from adjacent fringe meshes above the crease.
    keep*=max(smoothstep(-4.,-2.,slope),smoothstep(.34,.59,paint.r));
    keep=max(keep,smoothstep(-7.,-4.,slope)*(1.-smoothstep(2.5,4.5,slope))*smoothstep(.14,.22,along)*(1.-smoothstep(.8,.91,along)));
    ink=mix(ink,vec4(paint,1.),keep);
    float lid=smoothstep(-12.,-8.,slope)*(1.-smoothstep(-5.,-2.,slope));
    lid*=smoothstep(.15,.28,along)*(1.-smoothstep(.78,.90,along));
    // Cover leftover fragments of the original lid with a single tapered crease.
    float mid=smoothstep(.12,.26,along)*(1.-smoothstep(.8,.91,along));
    float lineY=slope+7.4-5.5*pow(abs(along-.56)*2.,2.);
    if(left)lineY+=1.0-3.3*smoothstep(.59,.88,along);
    float fold=(1.-smoothstep(.15,1.28,abs(lineY)))*mid;
    vec3 shade=mix(vec3(.979,.918,.885),vec3(.657,.536,.525),.51*fold);
    // Preserve the slanted crease from the lid texture. Bound its
    // contrast to keep the separate fringe clear at oblique angles.
    vec2 slopeStep=vec2(.022,(left?6.:10.)*.022/uSource.w);
    vec3 foldInk=.5*ref+.25*(original(vUv-slopeStep)+original(vUv+slopeStep));
    float inside=smoothstep(.19,.30,along)*(1.-smoothstep(.66,.8,along));
    float fringe=left?smoothstep(.49,.56,x):1.-smoothstep(.49,.56,x);
    float mask=fringe*smoothstep(.65,.83,foldInk.r)*smoothstep(-10.,-7.,slope);
    // Preserve a continuous crease where fringe is excluded.
    float value=clamp(dot(foldInk,vec3(.31,.59,.10)),.76,.96);
    vec3 wash=vec3(.99,.929,.89)-.64*(.96-value);
    shade=mix(shade,wash,inside*mask*.57);
    // A tapered upper fold on the nose side of the lifted eyelid.
    float accent=(1.-smoothstep(.4,1.85,abs(slope+8.-2.*smoothstep(.63,.85,x))));
    if(left)shade-=vec3(.095,.082,.066)*accent*smoothstep(.56,.74,x)*(1.-smoothstep(.78,.9,x));
    // Isolate the part of the crease between the two moving locks.
    float gap=(left?smoothstep(.54,.63,x)*(1.-smoothstep(.81,.89,x)):
                    smoothstep(.28,.33,x)*(1.-smoothstep(.50,.57,x)));
    float exposed=gap*smoothstep(-13.,-9.,slope)*(1.-smoothstep(-5.,-3.,slope));
    shade=mix(shade,foldInk,exposed);
    ink=mix(ink,vec4(shade,1.),max(lid*mid,exposed));
    if(left) ink*=smoothstep(.082,.116,x);
    else ink*=1.-smoothstep(.91,.958,x)*smoothstep(5.,10.,slope);
    col=mix(col,ink,smoothstep(.62,.95,uEyeState.x));
  }
  if(standingArt()){
    // Trace the original upper line along each moving eyelid. Neither
    // the iris nor the nearby bangs may be carried down during a blink.
    vec2 p=uSource.xy+vUv*uSource.zw;
    bool left=uSource.x<660.;
    float x=left?p.x-584.:766.-p.x;
    float dy=p.y-(left?235.6+.105*x:247.-.095*x);
    float under=1.-smoothstep(3.1,5.1,dy);
    float hook=1.-smoothstep(4.,8.,abs(x-.26*dy));
    float end=1.-smoothstep(10.,16.,dy);
    float top=smoothstep(-7.,-4.,dy);
    float block=smoothstep(-3.,0.,x)*(1.-smoothstep(54.,59.,x));
    float band=top*max(under,hook*end)*block;
    vec3 paint=original(vUv);
    float alpha=band*(1.-smoothstep(.44,.84,paint.r));
    alpha=max(alpha,band*smoothstep(1.,6.,x)*(1.-smoothstep(49.,56.,x))*smoothstep(-5.,-2.,dy));
    float gap=smoothstep(left?31.:39.,left?35.:43.,x)*(1.-smoothstep(52.,55.,x));
    alpha=max(alpha,gap*smoothstep(-14.,-9.,dy)*(1.-smoothstep(-5.,-2.,dy)));
    col=mix(col,vec4(paint,1.)*alpha,smoothstep(.55,.92,uEyeState.x));
  }
  if(uSource.z>0.){
    // The top edge is asymmetric. Only take the ink inside the moving
    // lash strip, suppressing the fringe and the iris on either side.
    bool left=uSource.x<600.;
    vec2 p=uSource.xy+vUv*uSource.zw;
    float x=left?vUv.x:1.-vUv.x;
    float y=standingArt()?(left?235.5+.104*(p.x-584.):246.8-.108*(766.-p.x)):
                           (left?194.+.113*(p.x-511.):216.-.154*(672.-p.x));
    float dy=p.y-y;
    float low=1.-smoothstep(2.2,4.2,dy);
    float outer=1.-smoothstep(.19,.27,x);
    float upper=smoothstep(-8.,-4.,dy);
    float band=upper*low*smoothstep(.038,.125,x)*(1.-smoothstep(.893,.985,x));
    float gap=smoothstep(.55,.63,x)*(1.-smoothstep(.813,.907,x));
    band=max(band,gap*smoothstep(-15.,-10.,dy)*low);
    vec3 paint=original(vUv);
    float ink=1.-smoothstep(.38,.71,paint.r);
    float tail=outer*ink*smoothstep(.045,.11,x)*smoothstep(-5.,-2.,dy);
    float preserve=max(band,tail)*smoothstep(.7,.98,uEyeState.x);
    // Do not carry the fringe down with the lash in a near-blink.
    preserve*=1.-smoothstep(.07,.13,1.-uEyeState.x)*gap*(1.-smoothstep(-7.,-3.,dy));
    col=mix(col,vec4(paint,1.),preserve);
    // Match the shallow top fold without introducing any lower lashes.
    float fold=smoothstep(.58,.68,x)*(1.-smoothstep(.812,.933,x));
    fold*=smoothstep(-17.,-12.,dy)*(1.-smoothstep(-10.,-4.,dy));
    fold*=smoothstep(.78,.98,uEyeState.x)*smoothstep(.625,.814,paint.r);
    col=mix(col,vec4(paint,1.),fold);
  }
  // Fade the outer hook and crease as the eye closes. The mesh already
  // accounts for eyelid travel, so the arc uses the unposed atlas frame.
  float shut=1.-smoothstep(.15,.68,uEyeState.x);
  float x=(vUv.x-.5)/.399;
  float y=vUv.y*uRestLid.x;
  float curve=uRestLid.y+uRestLid.z*x+uRestLid.w*(1.-x*x);
  float taper=1.-smoothstep(.72,1.04,abs(x));
  float alpha=(1.-smoothstep(.33,1.59,abs(y-curve)))*taper;
  // Avoid a double line during the crossing frame.
  float transition=smoothstep(.01,.34,shut);
  float band=1.-smoothstep(1.45,3.65,abs(y-curve));
  col*=1.-transition*(1.-band);
  gl_FragColor=mix(col,vec4(vec3(.274,.201,.264)*alpha,alpha),smoothstep(.14,.83,shut));
}
`;

// Translucent anime brow-over-bangs pass: renders delicate brows softly through bangs
// (classic Madoka Magica / Live2D technique so all 7 expressions read clearly!).
const BROW_OVER_FRAGMENT_SHADER = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
uniform float uAlpha;

void main() {
  vec4 col = texture2D(uSampler, vUv);
  gl_FragColor = col * uAlpha;
}
`;

// Subtle 2.5D yaw/pitch-driven anime hair specular sheen (hair_crown & bangs_l/c/r).
// Lighting stays off at rest; coverage repair is independent of the pose.
const HAIR_SHEEN_FRAGMENT_SHADER = `
precision highp float;
${PLATE_GLSL}
varying vec2 vUv;
uniform sampler2D uSampler;
uniform vec4 uLayerRect;  // [x, y, w, h] in artwork canvas px
uniform vec2 uHeadCenter; // [cx, cy] in artwork canvas px
uniform vec4 uSheenState; // [yawNorm, pitchNorm, strength, timePhase]

void main() {
  vec4 col = texture2D(uSampler, vUv);
  if(uSource.z>0. && !standingArt() && uLayerRect.z<110.){
    vec3 ref=original(vUv);
    vec2 p=uSource.xy+vUv*uSource.zw;
    float coverage=1.-smoothstep(.62,.87,ref.r);
    // Keep the original painted highlight intact at the root.
    float root=1.-smoothstep(126.,143.,p.y);
    vec4 atlas=col;
    // Keep the moving fringe clear of the brows and eyelids.
    float reach=smoothstep(.02,.45,col.a);
    if(uSource.x==549.){
      // Central wisps end in separate tips, with clear skin between.
      float right=616.-.061*(p.y-165.);
      float left=576.+.305*(p.y-160.)+.001*(p.y-160.)*(p.y-160.);
      float wisp=570.+.109*(p.y-160.)+.0013*(p.y-160.)*(p.y-160.);
      float h=smoothstep(138.,160.,p.y);
      float thin=(1.-smoothstep(2.,4.5,abs(p.x-wisp)))*(1.-smoothstep(211.,222.,p.y));
      float wide=smoothstep(left-2.,left+1.,p.x)*(1.-smoothstep(right,right+1.,p.x));
      // Resolve the opening between the two painted tips in lock space.
      float end=smoothstep(196.,215.,p.y);
      float gate=1.-smoothstep(.864,.977,ref.r);
      coverage=mix(coverage,gate,.95*h);
      reach=mix(reach,max(thin,wide),h);
      reach=max(reach,end*smoothstep(587.,593.,p.x)*(1.-smoothstep(613.,615.,p.x)));
      reach*=1.-smoothstep(231.,234.,p.y);
    }else if(uSource.x==617.){
      // Follow the two painted tips independently. Their edge coverage
      // stays in the bang mesh and never inherits the blink transform.
      float z=p.y-180.;
      float axis=622.45+.213*z+.0029*z*z;
      float width=2.12-.82*smoothstep(165.,192.,p.y)-1.25*smoothstep(189.,209.,p.y);
      float strand=(1.-smoothstep(width-.32,width+.96,abs(p.x-axis)))
                   *(1.-smoothstep(202.,210.,p.y));
      float edge=636.+.512*z+.0055*z*z;
      float wide=smoothstep(edge-2.,edge+.6,p.x)*(1.-smoothstep(659.7,661.4,p.x));
      wide*=1.-smoothstep(208.,211.,p.y);
      float temple=smoothstep(661.+z*.482,663.+z*.482,p.x)*(1.-smoothstep(206.,211.,p.y));
      reach=mix(reach,max(strand,max(wide,temple)),smoothstep(145.,166.,p.y));
      coverage=1.-smoothstep(.82,.966,ref.r);
      if(p.x<edge-2. && p.y>154.){
        float k=smoothstep(154.,166.,p.y);
        ref=mix(ref,mix(vec3(.366,.286,.33),clamp(ref,vec3(.25),vec3(.55,.46,.48)),.42),k);
        coverage=mix(coverage,1.,k);
      }
    }else{
      float tip=smoothstep(528.,531.,p.x)*(1.-smoothstep(535.,537.,p.x));
      reach=max(reach,tip*smoothstep(181.,185.,p.y));
      reach*=1.-smoothstep(187.,191.,p.y);
      float taper=smoothstep(179.,190.,p.y)*smoothstep(521.,525.,p.x);
      reach*=1.-taper*smoothstep(1.1,3.5,abs(p.x-533.));
    }
    float a=coverage*reach;
    col=mix(vec4(ref*a,a),atlas,root);
  }
  if(standingArt() && uLayerRect.z<110.){
    // Every lock retains its own spring and vertex grid. Intersect its
    // cut with the painted hair/skin boundary, instead of the box end.
    vec2 q=uSource.xy+vUv*uSource.zw;
    float x=q.x,y=q.y;
    vec3 ink=original(vUv);
    float gate=1.-smoothstep(.67,.95,ink.r);
    float footprint;
    if(uSource.x==571.){
      footprint=smoothstep(595.,600.,x)*(1.-smoothstep(632.,636.,x));
      footprint*=1.-smoothstep(230.,234.,y);
      float tip=1.-smoothstep(4.,8.,abs(x-607.));
      footprint*=mix(1.,tip,smoothstep(218.,229.,y));
      footprint*=1.-smoothstep(622.-.43*(y-194.),626.-.43*(y-194.),x);
    }else if(uSource.x==627.){
      float slim=645.+.208*(y-191.)+.00154*(y-191.)*(y-191.);
      float small=(1.-smoothstep(3.4,6.,abs(x-slim)))*(1.-smoothstep(254.,260.,y));
      float line=651.+.42*(y-190.)+.0016*(y-190.)*(y-190.);
      float broad=smoothstep(line-4.,line-.5,x)*(1.-smoothstep(697.,699.,x));
      // The wisp on the far side starts inside the centre mesh.
      // Keep it on one spring instead of cutting it at the neighbour's UV.
      float thin=705.+.39*(y-218.)+.0027*(y-218.)*(y-218.);
      float strip=(1.-smoothstep(2.4,4.4,abs(x-thin)))*(1.-smoothstep(231.,236.,y));
      footprint=max(strip,max(small,broad));
      float divide=678.5+.51*(y-246.);
      float notch=smoothstep(243.,254.,y)*(1.-smoothstep(.6,1.95,abs(x-divide)));
      footprint*=1.-notch;
    }else{

      float root=716.+.62*(y-207.)+.003*(y-207.)*(y-207.);
      footprint=smoothstep(root-3.,root,x);
      // Round the final points above the outer lid.
      float tip=smoothstep(219.,237.,y);
      footprint*=1.-tip*smoothstep(1.,5.,abs(x-744.))*(1.-smoothstep(749.,756.,x));
      footprint*=1.-smoothstep(235.,238.,y);
    }
    float a=gate*footprint;
    col=mix(col,vec4(ink*a,a),smoothstep(167.,191.,y));
  }
  // Fit the exposed crown to a continuous arc in local artwork coordinates.
  // Blend into the native side locks below the temples, away from the part.
  bool tuck=uLayerRect.z==301. && uLayerRect.w==199.;
  bool stand=uLayerRect.z==339. && uLayerRect.w==207.;
  if(tuck || stand){
    vec2 xy=vUv*uLayerRect.zw;
    bool left=xy.x<(tuck?161.9:171.2);
    if(stand && !left) col*=1.-smoothstep(329.,335.,xy.x)*smoothstep(166.,191.,xy.y);
    vec2 center=tuck?vec2(156.,174.):vec2(169.,185.);
    vec2 radius=tuck?vec2(left?151.:140.,171.):vec2(left?164.:165.,182.);
    // A single silhouette fitted to the nontransparent edge of each
    // original PNG. Blend back to the temple attachment below the arch.
    if(uSource.z>0.){
      float crown=1.-smoothstep(tuck?86.:97.,tuck?153.:178.,xy.y);
      center=mix(center,tuck?vec2(161.9,159.5):vec2(171.2,153.5),crown);
      vec2 fit=tuck?vec2(left?159.1:137.1,157.):vec2(left?160.3:155.,150.);
      radius=mix(radius,fit,crown);
    }
    vec2 q=(xy-center)/radius;
    float d=(1.-length(q))*length(q)/max(length(q/radius),.000001);
    float endY=left?(tuck?144.:166.):(tuck?182.:192.);
    float mask=(1.-smoothstep(endY-32.,endY,xy.y))*(1.-smoothstep(8.,18.,d));
    if(mask>0. && length(q)>.5){
      vec2 inward=-normalize(q/radius);
      vec2 uv=(xy+inward*max(0.,14.-d))/uLayerRect.zw;
      vec2 tangent=vec2(-inward.y,inward.x)*2.3/uLayerRect.zw;
      vec4 sampleCol=.4*texture2D(uSampler,uv)
        +.2*(texture2D(uSampler,uv+tangent)+texture2D(uSampler,uv-tangent))
        +.1*(texture2D(uSampler,uv+2.*tangent)+texture2D(uSampler,uv-2.*tangent));
      vec3 base=mix(vec3(.61,.525,.56),sampleCol.rgb/max(.01,sampleCol.a),smoothstep(.6,.95,sampleCol.a));
      base=mix(base,vec3(.61,.525,.56),.53*(1.-smoothstep(1.,14.,d)));
      vec3 ink=vec3(.315,.253,.289);
      float alpha=smoothstep(-.7,.7,d);
      vec3 hair=mix(ink,base,smoothstep(1.15,3.05,d));
      col=mix(col,vec4(hair*alpha,alpha),mask);
    }
  }
  if(uSource.z>0. && (stand || tuck)){
    // Preserve the painted top contour and its fine changes in line weight.
    vec2 pt=uSource.xy+vUv*uSource.zw;
    float top=1.-smoothstep(stand?82.:55.,stand?108.:75.,pt.y);
    vec4 pigment=texture2D(uPlate,pt/uPlateSize);
    // Keep one clean contour. The source contributes the tone and
    // shading inside it, never a second offset rim during rotation.
    float edge=smoothstep(.98,1.,col.a)*smoothstep(.985,1.,pigment.a);
    vec2 delta=vec2(0.,5./uPlateSize.y);
    vec4 topInk=texture2D(uPlate,pt/uPlateSize-delta);
    edge*=smoothstep(.85,1.,topInk.a);
    col.rgb=mix(col.rgb,pigment.rgb*col.a,top*edge*.95);
  }
  // Repair sub-texel pinholes only inside a lock. Keep open gaps between
  // separate strands when either side is transparent.
  if(uSource.z==0. && uLayerRect.z<110. && col.a<.92) {
    vec2 dx=vec2(1.35/uLayerRect.z,0.);
    vec4 a=texture2D(uSampler,vUv-dx),b=texture2D(uSampler,vUv+dx);
    col+=.5*(a+b)*smoothstep(.62,.96,min(a.a,b.a))*(1.-col.a);
  }
  float strength = clamp(uSheenState.z, 0.0, 1.0);
  if (strength <= 0.001 || col.a <= 0.02) {
    gl_FragColor = col;
    return;
  }

  vec2 p = uLayerRect.xy + vUv * uLayerRect.zw;
  // Curved anime hair-halo band across upper crown/bangs arc, gliding smoothly with head yaw/pitch
  float relX = (p.x - (uHeadCenter.x + uSheenState.x * 58.0)) / 145.0;
  float arcY = (uHeadCenter.y - 98.0) + relX * relX * 26.0 - uSheenState.y * 22.0;
  float dy = (p.y - arcY) / 26.0;
  float band = exp(-dy * dy) * exp(-relX * relX * 0.72);

  // Protect crisp dark lineart and very bright highlights: illuminate only mid-tone hair fill
  vec3 unpre = col.rgb / max(col.a, 0.001);
  float luma = dot(unpre, vec3(0.299, 0.587, 0.114));
  float midMask = smoothstep(0.20, 0.36, luma) * (1.0 - smoothstep(0.68, 0.86, luma));

  // Warm pearl-lilac luster (never shifts warm hair cool/grey; strictly clamped to premultiplied alpha)
  vec3 sheen = vec3(0.085, 0.075, 0.085) * band * midMask * strength * col.a;
  gl_FragColor = vec4(min(col.rgb + sheen, vec3(col.a)), col.a);
}
`;

// Mouth shader:
// uMode = 0.0 -> closed mouth artwork (cross-fades out smoothly when mouth opens)
// uMode = 1.0 -> 6-viseme open mouth (sculpted anime mouth interior + lips, blends with
//                mouth_open artwork texture if available for color harmony!)
const MOUTH_FRAGMENT_SHADER = `
precision highp float;
${PLATE_GLSL}
varying vec2 vUv;
uniform sampler2D uSampler;
uniform vec4 uLayerRect;   // [x, y, w, h] of rendered quad in artwork canvas px
uniform vec4 uTexRect;     // [x, y, w, h] of mouth_open texture in artwork canvas px
uniform vec4 uMouthGeom;   // [cx, cy, halfW, maxOpenH] in artwork canvas px
uniform vec4 uMouthState;  // [open, form, width, closedAlpha]
uniform vec4 uMouthDetail; // [widthScale, heightScale, teethAlpha, tongueAlpha]
uniform float uMode;       // 0.0 closed artwork, 1.0 viseme open mouth
uniform float uHasOpenTex; // 1.0 if dedicated mouth_open texture is bound

void main() {
  if (uMode < 0.5) {
    vec4 col = texture2D(uSampler, vUv);
    if(uSource.z>0.){
      vec3 ref=original(vUv);
      // Remove the paper tone before alpha blending. This preserves the
      // faint middle of the lip as the closed layer fades into speech.
      vec3 paper=vec3(.977,.913,.872);
      float a=clamp((paper.r-ref.r)*1.7,0.,1.);
      col=vec4(clamp(ref-paper*(1.-a),vec3(0.),vec3(a)),a);
    }
    // Keep one unbroken lip instead of two specks on the standing atlas.
    if(uSource.z==0. && abs(uTexRect.z-25.)<.1){
      float x=(vUv.x-.48)/.318;
      float y=vUv.y*14.-6.25-1.05*x*x;
      float a=(1.-smoothstep(.28,1.49,abs(y)))*(1.-smoothstep(.74,1.06,abs(x)));
      col=vec4(vec3(.375,.26,.303)*a,a);
    }
    gl_FragColor = col * uMouthState.w;
    return;
  }

  float openVal = clamp(uMouthState.x, 0.0, 1.0);
  float openAlpha = 1.0 - uMouthState.w;
  if (openAlpha <= 0.001) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec2 p = uLayerRect.xy + vUv * uLayerRect.zw;
  float form = clamp(uMouthState.y, -1.0, 1.0);
  float width = clamp(uMouthState.z, -1.0, 1.0);

  float halfW = max(5.2, uMouthGeom.z * (0.74 + (uMouthDetail.x - 1.0) * 0.72));
  halfW = mix(uMouthGeom.z * 0.54, halfW, smoothstep(0.045, 0.19, openVal));
  float openH = clamp(uMouthGeom.w * uMouthDetail.y * 0.65, 0.15, 6.2);

  // Normalized horizontal coordinate x in [-1, 1]
  float x = (p.x - uMouthGeom.x) / halfW;
  float x2 = x * x;
  float arch = max(0.0, 1.0 - x2);

  // Smile / frown corner curve (positive form lifts corners upward -> negative Y)
  // At low intensity, converge on the slight downturn of the resting line.
  float seal = 1.0 - smoothstep(0.08, 0.32, openVal);
  float cornerCurve = (0.65 * seal - form * 2.65) * x2;
  float y = (p.y - uMouthGeom.y) - cornerCurve;

  // Rounded-anime upper & lower lip boundaries (softer oval for U/O, crisper wide for I/E)
  float roundPow = mix(0.68, 0.92, clamp(width * 0.5 + 0.5, 0.0, 1.0));
  float upperY = -(0.52 + openH * 0.22) * pow(arch, roundPow);
  float lowerY = (0.62 + openH * 0.70) * pow(arch, 0.80 + 0.26 * width);

  float edgeSoft = 1.35;
  float insideY = smoothstep(upperY - edgeSoft, upperY + edgeSoft * 0.4, y)
                * (1.0 - smoothstep(lowerY - edgeSoft * 0.4, lowerY + edgeSoft, y));
  float insideX = 1.0 - smoothstep(0.86, 1.03, abs(x));
  float inside = insideY * insideX;

  // Subtle dark plum-brown anime lip outline around the aperture
  float outlineW = 1.15 - 0.32 * smoothstep(0.6, 1.0, abs(x));
  float outerY = smoothstep(upperY - outlineW - edgeSoft, upperY - outlineW + edgeSoft * 0.5, y)
               * (1.0 - smoothstep(lowerY + outlineW * 0.75 - edgeSoft * 0.5, lowerY + outlineW * 0.75 + edgeSoft, y));
  float outerX = 1.0 - smoothstep(0.92, 1.09, abs(x));
  float outer = outerY * outerX;

  if (outer <= 0.001) {
    gl_FragColor = vec4(0.0);
    return;
  }

  // Interior vertical progress t in [0, 1] from upper lip to lower lip
  float span = max(1.0, lowerY - upperY);
  float t = clamp((y - upperY) / span, 0.0, 1.0);

  // Tasteful Madoka Magica anime interior palette (deep plum-rose upper -> warm muted rose lower)
  vec3 deepInterior = vec3(0.42, 0.20, 0.27);
  vec3 midInterior  = vec3(0.60, 0.30, 0.36);
  vec3 tongueColor  = vec3(0.84, 0.52, 0.56);
  vec3 teethColor   = vec3(0.98, 0.96, 0.97);
  vec3 outlineColor = vec3(0.28, 0.19, 0.24);

  vec3 interior = mix(deepInterior, midInterior, smoothstep(0.08, 0.78, t));

  // Subtle curved tongue highlight in lower half for A / O / E
  float tongueCurve = 0.54 + 0.24 * x2;
  float tongueMask = smoothstep(tongueCurve - 0.12, tongueCurve + 0.10, t) * uMouthDetail.w;
  interior = mix(interior, tongueColor, tongueMask * 0.85);

  // Crisp delicate upper teeth sliver right beneath upper lip for A / I / E
  float teethEdge = 0.24 - 0.06 * x2;
  float teethMask = (1.0 - smoothstep(teethEdge - 0.06, teethEdge + 0.08, t)) * uMouthDetail.z;
  interior = mix(interior, teethColor, teethMask * 0.70);

  // If a dedicated hand-painted mouth_open texture is supplied, sample it directly
  // via viseme-warped UVs so lineart, teeth, and rosy interior match the base artwork!
  if (uHasOpenTex > 0.5) {
    float sx = max(0.55, 0.78 + (uMouthDetail.x - 1.0) * 0.45);
    float sy = max(0.24, uMouthDetail.y * 0.64 + 0.10);
    vec2 rel = vec2((p.x - uMouthGeom.x) / sx, ((p.y - uMouthGeom.y) - cornerCurve) / sy);
    vec2 openUv = (uMouthGeom.xy + rel - uTexRect.xy) / max(uTexRect.zw, vec2(1.0));
    float inTex = step(0.0, openUv.x) * step(openUv.x, 1.0) * step(0.0, openUv.y) * step(openUv.y, 1.0);
    vec4 texCol = texture2D(uSampler, clamp(openUv, 0.0, 1.0)) * inTex;
    // Sample pigment only in the interior. Keep a single animated outline.
    vec3 pigment=texCol.rgb/max(texCol.a,.01);
    interior=mix(interior,pigment,.21*smoothstep(.75,1.,texCol.a)*inside);
    gl_FragColor = vec4(mix(outlineColor,interior,inside)*outer,outer)*openAlpha;
    return;
  }

  vec3 finalRgb = mix(outlineColor, interior, inside);
  float finalAlpha = outer * openAlpha;

  // Premultiplied alpha output (PIXI default blend mode)
  gl_FragColor = vec4(finalRgb * finalAlpha, finalAlpha);
}
`;

export function createMagicalEyeShader(PIXI, { detail,
  texture,
  maskTexture,
  layerRect,
  texRect,
  maskRect,
  eyeGeom,
  side,
  isIris,
  closeBase,
  gazeRange
}) {
  const rx = Math.max(4, eyeGeom[2]);
  const ry = Math.max(4, eyeGeom[3]);
  const maxDx = Array.isArray(gazeRange) && Number.isFinite(gazeRange[0])
    ? gazeRange[0]
    : rx * 2 * FACE_TUNING.irisMaxShiftXRatio;
  const maxDy = Array.isArray(gazeRange) && Number.isFinite(gazeRange[1])
    ? gazeRange[1]
    : ry * 2 * FACE_TUNING.irisMaxShiftYRatio;
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER, EYE_FRAGMENT_SHADER, {
    ...plateUniforms(detail,texture),
    uSampler: texture,
    uMaskSampler: maskTexture || texture,
    uLayerRect: new Float32Array(layerRect),
    uTexRect: new Float32Array(texRect || layerRect),
    uMaskRect: new Float32Array(maskRect || layerRect),
    uEyeGeom: new Float32Array(eyeGeom),
    uEyeState: new Float32Array([1, 0, 0, 0]),
    uLidTilt: 0.0,
    uShimmer: 0.0,
    uSide: side < 0 ? -1.0 : 1.0,
    uMode: isIris ? 1.0 : 0.0,
    uCloseBase: Number.isFinite(closeBase) ? closeBase : (1 - 2 * FACE_TUNING.eyeCloseRatioFromBottom),
    uIrisMaxShift: new Float32Array([maxDx, maxDy]),
    translationMatrix: new PIXI.Matrix().toArray(true)
  });
}

export function createMagicalLashShader(PIXI, { detail, texture }) {
  const h=texture.height;
  const guide={30:[16,3,1.3],39:[16.5,3.3,1.5],31:[14.5,2.4,1.5],35:[13.5,.1,1.8]}[h] || [h*.46,0,1.4];
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER, LASH_FRAGMENT_SHADER, {
    ...plateUniforms(detail,texture),
    uRestLid:new Float32Array([h,...guide]),
    uSampler: texture,
    uEyeState: new Float32Array([1, 0, 0, 0]),
    translationMatrix: new PIXI.Matrix().toArray(true)
  });
}

export function createMagicalBrowOverShader(PIXI, { texture, alpha }) {
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER, BROW_OVER_FRAGMENT_SHADER, {
    uSampler: texture,
    uAlpha: Number.isFinite(alpha) ? alpha : FACE_TUNING.browOverBangsAlpha,
    translationMatrix: new PIXI.Matrix().toArray(true)
  });
}

export function createMagicalHairShader(PIXI, { detail, texture, layerRect, headCenter }) {
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER, HAIR_SHEEN_FRAGMENT_SHADER, {
    ...plateUniforms(detail,texture),
    uSampler: texture,
    uLayerRect: new Float32Array(layerRect),
    uHeadCenter: new Float32Array(headCenter || [678, 245]),
    uSheenState: new Float32Array([0, 0, 0, 0]),
    translationMatrix: new PIXI.Matrix().toArray(true)
  });
}

export function createMagicalMouthShader(PIXI, { detail,
  texture,
  layerRect,
  texRect,
  mouthGeom,
  isOpenLayer,
  hasOpenTexture
}) {
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER, MOUTH_FRAGMENT_SHADER, {
    ...plateUniforms(detail,texture),
    uSampler: texture,
    uLayerRect: new Float32Array(layerRect),
    uTexRect: new Float32Array(texRect || layerRect),
    uMouthGeom: new Float32Array(mouthGeom),
    uMouthState: new Float32Array([0, 0, 0, 1]),
    uMouthDetail: new Float32Array([1, 0, 0, 0]),
    uMode: isOpenLayer ? 1.0 : 0.0,
    uHasOpenTex: hasOpenTexture ? 1.0 : 0.0,
    translationMatrix: new PIXI.Matrix().toArray(true)
  });
}

// Near-side little finger, bent toward the palm. Keep all coordinates in
// the raised hand's original atlas space so wrist IK also carries the tip.
export function createTuckHandShader(PIXI,texture,detail){
  return PIXI.Shader.from(MAGICAL_VERTEX_SHADER,`
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
${TUCK_INK}
${PLATE_GLSL}
float segment(vec2 p,vec2 a,vec2 b,float r,float s){
  vec2 v=b-a;
  float t=clamp(dot(p-a,v)/dot(v,v),0.,1.);
  return length(p-a-v*t)-mix(r,s,t);
}
float joinD(float a,float b){
  float k=max(2.5-abs(a-b),0.);
  return min(a,b)-.1*k*k;
}
void main(){
  vec2 p=vUv*vec2(125.,177.);
  vec4 c=texture2D(uSampler,vUv);
  vec2 a=vec2(44.,81.), b=vec2(54.,68.), d=vec2(68.,67.);
  vec2 e=vec2(76.,73.), f=vec2(80.7,75.8);
  float dist=joinD(segment(p,a,b,7.,5.6),segment(p,b,d,5.6,5.1));
  dist=joinD(dist,segment(p,d,e,5.1,3.9));
  dist=joinD(dist,segment(p,e,f,4.1,2.15));
  float root=smoothstep(41.,57.,p.x+.35*(80.-p.y));
  float shade=smoothstep(57.,85.,p.x);
  vec3 skin=mix(vec3(.947,.849,.793),vec3(.943,.725,.665),shade);
  skin+=.029*(1.-smoothstep(63.,73.,p.y));
  skin-=vec3(.036,.071,.063)*smoothstep(69.,75.,p.y-.46*max(p.x-68.,0.))*root;
  float nail=segment(p,vec2(75.,72.),vec2(80.4,75.4),1.2,.38);
  skin=mix(skin,vec3(1.,.829,.817),1.-smoothstep(-.6,.55,nail));
  // Feather the tucked little finger to match the painted fingers above it.
  float joint=exp(-abs(p.x-64.-.31*(p.y-68.))*.9)*smoothstep(66.,72.,p.y);
  skin-=vec3(.073,.115,.102)*joint;
  float line=smoothstep(-1.44,.06,dist);
  vec3 pigment=mix(skin,vec3(.49,.30,.30),line*.74);
  float cover=(1.-smoothstep(-.47,.95,dist))*root;
  c.rgb*=1.-.135*root*smoothstep(68.,74.,p.y)*(1.-smoothstep(.0,3.5,dist));
  // Let the thumb sit on the far side of the captured hair.
  // Coordinates below share the strand arcs, offset by the two layer origins.
  float path=177.45-95.*sqrt(max(0.,1.-pow(abs((p.y-87.)/76.),2.)));
  float second=176.-74.*sqrt(max(0.,1.-pow(abs((p.y-77.)/82.),2.)));
  float wrap=smoothstep(63.,80.,p.y)*(1.-smoothstep(108.,122.,p.y));

  float thumb=smoothstep(61.,70.,p.y)*smoothstep(73.,80.,p.x)*(1.-smoothstep(120.,132.,p.y));
  // Keep a small overlap at the thumb tip.
  if(p.x>90. && p.y>65. && p.y<114.){
    vec2 uv=p;
    uv.x+=smoothstep(90.,107.,p.x)*(1.-smoothstep(92.,114.,p.y));
    c=texture2D(uSampler,uv/vec2(125.,177.))*step(uv.x,124.);
  }
  c*=1.-thumb*(1.-smoothstep(1.27,2.25,abs(p.x-path)));
  // Fine inner edge of the grip curls toward the palm, with the
  // fingertip in front and the thumb behind. Fade before the wrist.
  float curl=path+8.-.32*(p.y-76.);
  float hairline=smoothstep(65.,72.,p.y)*(1.-smoothstep(87.,96.,p.y));
  float thread=hairline*(1.-smoothstep(.55,1.55,abs(p.x-curl)));
  c=mix(c,vec4(.283,.231,.295,1.),thread);

  c*=1.-wrap*(1.-smoothstep(3.85,5.25,abs(p.x-second)));
  if(uSource.z>0. && !standingArt()){
    // Keep the original painted fingertips and palm, excluding the hair
    // crossing the thumb and the cuff behind the moving wrist.
    vec3 paint=original(vUv);
    float skinOnly=smoothstep(.66,.87,paint.r);
    float amount=skinOnly*.99*(1.-smoothstep(126.,149.,p.y));
    c.rgb=mix(c.rgb,paint*c.a,.96*amount);
    // Recover the narrow skin windows between the captured strands.
    // Use only flesh-coloured coverage on this mesh. The free locks
    // remain on the hair mesh, visible through the negative space.
    float grip=smoothstep(74.,80.,p.x)*(1.-smoothstep(117.,122.,p.x))
              *smoothstep(63.,70.,p.y)*(1.-smoothstep(113.,124.,p.y));
    float matte=smoothstep(.55,.8,paint.r);
    float strand=smoothstep(81.,86.,p.x)*(1.-smoothstep(93.,97.,p.x))*(1.-smoothstep(88.,99.,p.y));
    float opacity=mix(matte,1.,strand);
    c=mix(c,vec4(paint*opacity,opacity),grip);

  }
  if(uSource.z>0.){
    // The narrow windows beside the fingertips move with the exact
    // same wrist weight as the strand. Keep the fifth finger distinct.
    vec4 ref=texture2D(uPlate,(uSource.xy+p)/uPlateSize);
    float mask=smoothstep(33.,53.,p.x)*(1.-smoothstep(108.,118.,p.x));
    mask*=smoothstep(6.,13.,p.y)*(1.-smoothstep(108.,121.,p.y));
    float edge=smoothstep(.46,.71,ref.r);
    float ink=smoothstep(.38,.53,ref.r)*smoothstep(.041,.071,ref.r-ref.g);
    c=mix(c,vec4(ref.rgb,1.)*max(edge,ink),mask);
    // Keep fine contact shadows and finger outlines in the same moving frame.
    float pinch=smoothstep(56.,70.,p.x)*(1.-smoothstep(118.,124.,p.x))
               *smoothstep(8.,16.,p.y)*(1.-smoothstep(91.,111.,p.y));
    c=mix(c,ref,pinch);
    float palm=smoothstep(68.,84.,p.y)*(1.-smoothstep(138.,156.,p.y));
    c.rgb=mix(c.rgb,ref.rgb*c.a,.96*palm*smoothstep(.67,.85,ref.r));
    // Retain the shadow where the fine lock meets the palm. Stop before
    // the free tip so it can lift off the hand without a second outline.
    float contact=smoothstep(71.,79.,p.x)*(1.-smoothstep(101.,109.,p.x))
                  *smoothstep(88.,95.,p.y)*(1.-smoothstep(109.,121.,p.y));
    c=mix(c,ref,contact);
    // Follow the curved base of the thumb down to the cuff. Keep the
    // rear lock on its own mesh where the old straight wrist was exposed.
    float u=p.y-121.;
    float side=88.2-.42*u-.026*u*u;
    side=mix(side,56.-.61*(p.y-145.),smoothstep(139.,146.,p.y));
    float border=smoothstep(116.,126.,p.y)*(1.-smoothstep(151.,161.,p.y));
    float rim=1.-smoothstep(-1.,1.6,p.x-side);
    c.rgb=mix(c.rgb,ref.rgb*c.a,border*smoothstep(side-8.,side-2.,p.x));
    c*=mix(1.,rim,border);
    // The bending finger casts a short soft shadow over the captured strand.
    float under=smoothstep(68.,73.,p.x)*smoothstep(73.,77.,p.y);
    float shadow=(1.-smoothstep(-.6,3.4,dist))*under;
    c.rgb*=1.-.24*shadow;
    float knuckle=smoothstep(5.,18.,p.x)*(1.-smoothstep(56.,68.,p.x));
    knuckle*=smoothstep(22.,39.,p.y)*(1.-smoothstep(81.,99.,p.y));
    c=mix(c,ref,knuckle);
    float pad=smoothstep(13.,32.,p.x)*(1.-smoothstep(61.,79.,p.x));
    pad*=smoothstep(74.,83.,p.y)*(1.-smoothstep(130.,140.,p.y));
    c=mix(c,ref,pad*smoothstep(.72,.87,ref.r));
    float fold=smoothstep(54.,72.,p.x);
    // Take a continuous skin sample below the knuckle instead of copying
    // the gaps and linework of the ring finger over the fifth finger.
    vec3 base=texture2D(uPlate,(uSource.xy+vec2(p.x,83.+.22*(p.y-67.)))/uPlateSize).rgb;
    float light=smoothstep(.72,.89,base.r);
    pigment=mix(pigment,base,.58*light*(1.-fold)*(1.-line));
    float bend=smoothstep(50.,64.,p.x);
    pigment=mix(pigment,ref.rgb,.36*edge*(1.-bend));
    c.rgb*=1.-.056*root*(1.-smoothstep(0.,3.6,dist))*smoothstep(68.,74.,p.y);
  }
  // Trim low-coverage fringe outside the painted hand only.
  if(uSource.z>0. && p.x<54.) c*=smoothstep(.13,.64,c.a);
  c=tuckInk(c,uSource.xy+p);
  gl_FragColor=mix(c,vec4(pigment,1.),cover);
}`,{...plateUniforms(detail,texture),...inkUniforms(detail,texture),uSampler:texture});
}
