import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createController,
  computeEyeOpen,
  computeMouth,
  computeBodyIdle,
  computeEyeSaccade,
  buildSpeechTimeline,
  planDialoguePerformance,
  charToViseme,
  computeTypingViseme,
  EXPRESSION_NAMES,
  EXPRESSION_TARGETS,
  GESTURE_NAMES,
  LIMITS,
  VISEME_NAMES,
  VISEME_PRESETS,
  stepBlink
} from './controller.js';

test('新表情取消旧计时器，neutral不保留眼头嘴状态', () => {
  const pending = new Map();
  let id = 0;
  const controller = createController({
    setTimeout: fn => { pending.set(++id, fn); return id; },
    clearTimeout: key => pending.delete(key)
  });
  let oldFired = false;
  controller.applyReplyExpression('silent', 1800, () => { oldFired = true; });
  controller.update(200, 1);
  assert.ok(controller.state.eyeOpen < 0.5);
  controller.applyReplyExpression('look_away', 2400, () => controller.setExpression('neutral'));
  assert.equal(pending.size, 1);
  controller.setTyping(true, '你');
  controller.update(200, 2);
  assert.ok(controller.state.eyeX < -0.6);
  [...pending.values()][0]();
  assert.equal(oldFired, false);
  assert.equal(controller.state.eyeX, 0);
  assert.equal(controller.state.eyeOpen, 1);
  assert.equal(controller.state.mouth, 0);
  assert.equal(controller.state.typing, false);
});

test('眨眼保留闭合，半眯不会把闭眼抬起；文字结束与标点必闭嘴', () => {
  assert.equal(computeEyeOpen(0, 0.45), 0);
  assert.equal(computeEyeOpen(1, 0.45), 0.45);
  assert.equal(computeMouth(true, '。', 0.16), 0);
  assert.equal(computeMouth(false, '你', 0.16), 0);
  assert.ok(computeMouth(true, '你', 0.16) > 0);
});

test('长时间运行和30/60FPS均受头眼嘴与呼吸边界限制', () => {
  for (const fps of [30, 60]) {
    const controller = createController();
    controller.setExpression('look_away');
    controller.setTyping(true, '你');
    for (let frame = 0; frame < fps * 30; frame++) {
      const p = controller.update(1000 / fps, frame / fps);
      for (const key of ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ']) assert.ok(Math.abs(p[key]) <= 12);
      assert.ok(Math.abs(p.ParamEyeBallX) <= 1 && Math.abs(p.ParamEyeBallY) <= 1);
      assert.ok(p.ParamBreath >= 0 && p.ParamBreath <= 1);
      assert.ok(p.ParamMouthOpenY >= 0 && p.ParamMouthOpenY <= 0.45);
    }
    controller.dispose();
    assert.equal(controller.state.mouth, 0);
  }
});

// ───────────────────────────── 新增：上身 / 嘴型 / 编排 ─────────────────────────────

test('七套表情姿态目标包含上身与嘴型，且取值落在约定范围内', () => {
  assert.deepEqual(Object.keys(EXPRESSION_TARGETS).sort(), [
    'look_away',
    'neutral',
    'resolve',
    'serious',
    'silent',
    'soft',
    'uneasy'
  ]);
  for (const name of Object.keys(EXPRESSION_TARGETS)) {
    const t = EXPRESSION_TARGETS[name];
    for (const key of ['angleX', 'angleY', 'angleZ', 'bodyX', 'bodyY', 'bodyZ', 'eyeX', 'eyeY', 'eyeOpen', 'mouthForm']) {
      assert.equal(typeof t[key], 'number', name + '.' + key + ' 应为数值');
      assert.ok(Number.isFinite(t[key]));
    }
    assert.ok(Math.abs(t.bodyX) <= 10 && Math.abs(t.bodyY) <= 10 && Math.abs(t.bodyZ) <= 10);
    assert.ok(Math.abs(t.angleX) <= 12 && Math.abs(t.angleY) <= 12 && Math.abs(t.angleZ) <= 12);
    assert.ok(Math.abs(t.mouthForm) <= 1);
    assert.ok(t.eyeOpen >= 0 && t.eyeOpen <= 1);
  }
  assert.equal(EXPRESSION_TARGETS.neutral.eyeOpen, 1);
  assert.equal(EXPRESSION_TARGETS.silent.eyeOpen, 0.45);
});

test('上身与嘴型参数在30/60FPS长时间运行下始终受边界限制且无NaN', () => {
  for (const fps of [30, 60]) {
    const controller = createController();
    controller.setExpression('look_away');
    controller.setTyping(true, '你');
    controller.setThinking(true);
    controller.triggerGesture('sway');
    for (let frame = 0; frame < fps * 40; frame++) {
      const t = frame / fps;
      if (frame % 90 === 0) controller.setPointer(Math.sin(t), Math.cos(t), true);
      if (frame % 200 === 0) controller.triggerGesture('sway');
      if (frame % 331 === 0) controller.triggerGesture('nod');
      if (frame % 417 === 0) controller.triggerGesture('glance');
      const p = controller.update(1000 / fps, t);
      for (const key of ['ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ']) {
        assert.ok(Number.isFinite(p[key]), key + ' 必须有限');
        assert.ok(Math.abs(p[key]) <= 10, key + ' 超出 ±10：' + p[key]);
      }
      assert.ok(Number.isFinite(p.ParamMouthForm));
      assert.ok(Math.abs(p.ParamMouthForm) <= 1);
      assert.ok(p.blinkOpen >= 0 && p.blinkOpen <= 1);
      assert.ok(Math.abs(p.ParamAngleX) <= 12 && Math.abs(p.ParamAngleY) <= 12 && Math.abs(p.ParamAngleZ) <= 12);
      assert.ok(Math.abs(p.ParamEyeBallX) <= 1 && Math.abs(p.ParamEyeBallY) <= 1);
      assert.ok(p.ParamBreath >= 0 && p.ParamBreath <= 1);
      assert.ok(p.ParamMouthOpenY >= 0 && p.ParamMouthOpenY <= 0.45);
      assert.ok(p.eyeOpenFactor >= 0 && p.eyeOpenFactor <= 1);
    }
    controller.dispose();
  }
});

test('上身idle与眼球微扫视有界、连续且幅度可见', () => {
  let maxBody = { x: 0, y: 0, z: 0 };
  let maxEye = { x: 0, y: 0 };
  let prevBody = null;
  let maxStep = 0;
  for (let i = 0; i <= 60 * 120; i++) {
    const t = i / 60;
    const b = computeBodyIdle(t);
    const e = computeEyeSaccade(t);
    for (const k of ['x', 'y', 'z']) {
      assert.ok(Number.isFinite(b[k]));
      maxBody[k] = Math.max(maxBody[k], Math.abs(b[k]));
    }
    for (const k of ['x', 'y']) {
      assert.ok(Number.isFinite(e[k]));
      maxEye[k] = Math.max(maxEye[k], Math.abs(e[k]));
    }
    if (prevBody) {
      maxStep = Math.max(
        maxStep,
        Math.abs(b.x - prevBody.x),
        Math.abs(b.y - prevBody.y),
        Math.abs(b.z - prevBody.z)
      );
    }
    prevBody = b;
  }
  assert.ok(
    maxBody.x <= LIMITS.bodyIdleAmpX + 1e-9 &&
      maxBody.y <= LIMITS.bodyIdleAmpY + 1e-9 &&
      maxBody.z <= LIMITS.bodyIdleAmpZ + 1e-9
  );
  assert.ok(maxBody.x > 1.0 && maxBody.z > 0.8, '上身idle应可见');
  assert.ok(maxEye.x <= LIMITS.saccadeAmpX + 1e-9 && maxEye.y <= LIMITS.saccadeAmpY + 1e-9);
  assert.ok(maxStep < 0.2, '相邻帧变化必须平滑（无跳变）');
});

// ───────────────────────────── 新增：指针视线跟随 ─────────────────────────────

test('指针跟随：眼球最快、头居中、上身最慢，且全部受边界限制', () => {
  const controller = createController();
  const fps = 60;
  let p = null;
  // 持续把指针停在右上角 1.2s
  for (let f = 0; f < fps * 1.2; f++) {
    controller.setPointer(1, -1, true);
    p = controller.update(1000 / fps, f / fps);
  }
  assert.ok(p.ParamAngleX > 5, '头应明显转向指针一侧：' + p.ParamAngleX);
  assert.ok(p.ParamAngleY > 2, '指针在上方时头应上抬：' + p.ParamAngleY);
  assert.ok(p.ParamBodyAngleX > 2, '上身应向指针一侧倾斜：' + p.ParamBodyAngleX);
  assert.ok(p.ParamEyeBallX > 0.7, '眼球应看向指针：' + p.ParamEyeBallX);
  assert.ok(Math.abs(p.ParamAngleX) <= 12 && Math.abs(p.ParamAngleY) <= 12 && Math.abs(p.ParamAngleZ) <= 12);
  assert.ok(Math.abs(p.ParamBodyAngleX) <= 10 && Math.abs(p.ParamBodyAngleY) <= 10 && Math.abs(p.ParamBodyAngleZ) <= 10);
  assert.ok(Math.abs(p.ParamEyeBallX) <= 1 && Math.abs(p.ParamEyeBallY) <= 1);

  // 眼球响应快于头，头快于上身：取 60ms 时的快照比较"到达度"
  const fresh = createController();
  fresh.setPointer(1, 0, true);
  let snap = null;
  for (let f = 0; f < 4; f++) snap = fresh.update(1000 / fps, f / fps);
  assert.ok(snap.ParamEyeBallX / LIMITS.pointerEyeGainX > snap.ParamAngleX / LIMITS.pointerHeadGainX);
  assert.ok(snap.ParamAngleX / LIMITS.pointerHeadGainX > snap.ParamBodyAngleX / LIMITS.pointerBodyGainX);
});

test('指针超时（>3.5s 无移动）或关闭跟随后平滑淡回自主idle', () => {
  const fps = 60;
  const controller = createController();
  let t = 0;
  for (let f = 0; f < fps; f++) {
    t = f / fps;
    controller.setPointer(-1, 0, true);
    controller.update(1000 / fps, t);
  }
  const engaged = controller.params(t);
  assert.ok(engaged.ParamAngleX < -5);
  assert.equal(controller.state.pointer.active, true);

  // 之后不再移动指针：3.5s 内仍保持，3.5s 后淡出
  for (let f = fps; f < fps * 3.4; f++) {
    t = f / fps;
    controller.update(1000 / fps, t);
  }
  assert.equal(controller.state.pointer.active, true, '3.5s 内不应提前淡出');
  for (let f = fps * 3.4; f < fps * 9; f++) {
    t = f / fps;
    controller.update(1000 / fps, t);
  }
  assert.equal(controller.state.pointer.active, false, '超时后应自动失活');
  const faded = controller.params(t);
  assert.ok(Math.abs(faded.ParamAngleX) <= LIMITS.idleAmpX + 1e-6, '头应回到 idle 幅度内：' + faded.ParamAngleX);
  assert.ok(Math.abs(faded.ParamBodyAngleX) <= LIMITS.bodyIdleAmpX + 1e-6);
  assert.ok(Math.abs(faded.ParamEyeBallX) <= LIMITS.saccadeAmpX + 1e-6);

  // 关闭跟踪：即使持续移动指针也不再跟随
  const off = createController();
  off.setPointerTracking(false);
  for (let f = 0; f < fps * 2; f++) {
    t = f / fps;
    off.setPointer(1, 1, true);
    const q = off.update(1000 / fps, t);
    assert.ok(Math.abs(q.ParamAngleX) <= LIMITS.idleAmpX + 1e-6);
    assert.ok(Math.abs(q.ParamBodyAngleX) <= LIMITS.bodyIdleAmpX + 1e-6);
  }
});

test('neutral清场会把指针状态重置为未激活（现有用例因此看到0）', () => {
  const controller = createController();
  controller.setPointer(1, 1, true);
  controller.update(16.7, 1);
  assert.equal(controller.state.pointer.active, true);
  controller.setExpression('neutral');
  assert.equal(controller.state.pointer.active, false);
  assert.equal(controller.state.pointer.nx, 0);
  assert.equal(controller.state.pointer.ny, 0);
  assert.equal(controller.state.pointer.headX, 0);
  assert.equal(controller.state.pointer.bodyX, 0);
  assert.equal(controller.state.pointer.tracking, true, '用户的开关设置应保留');
});

// ───────────────────────────── 新增：自主眨眼 ─────────────────────────────

test('随机眨眼：区间3.0–5.8s、偶发连眨、闭眼极值确实为0', () => {
  const blink = {
    open: 1,
    active: false,
    startSec: 0,
    nextSec: LIMITS.blinkFirstSec,
    count: 0,
    double: false,
    justDoubled: false
  };
  const starts = [];
  let prevOpen = 1;
  let minOpen = 1;
  for (let i = 0; i <= 60 * 120; i++) {
    const t = i / 60;
    stepBlink(blink, t);
    if (blink.open < 0.999 && prevOpen >= 0.999) starts.push(t);
    prevOpen = blink.open;
    minOpen = Math.min(minOpen, blink.open);
    assert.ok(blink.open >= 0 && blink.open <= 1);
  }
  assert.ok(starts.length >= 15, '120s 内应有多次眨眼：' + starts.length);
  assert.equal(minOpen, 0, '眨眼必须真正闭合到 0');

  const intervals = [];
  for (let i = 1; i < starts.length; i++) intervals.push(starts[i] - starts[i - 1]);
  const normal = intervals.filter((d) => d > 1);
  const quick = intervals.filter((d) => d <= 1);
  assert.ok(normal.length > 0);
  for (const d of normal) {
    // 间隔从"上一次眨眼完成"起算，因此 start-to-start 会多出 0.23s 的闭睁时间
    assert.ok(d >= LIMITS.blinkIntervalMinSec && d <= LIMITS.blinkIntervalMaxSec + 0.3, '间隔越界：' + d);
  }
  assert.ok(quick.length >= 1, '应出现偶发的快速连眨');
  assert.ok(quick.every((d) => d < 1), '连眨间隔应很短');
  // 不允许连成三连眨
  for (let i = 2; i < starts.length; i++) {
    assert.ok(!(starts[i] - starts[i - 1] <= 1 && starts[i - 1] - starts[i - 2] <= 1), '不应出现三连眨');
  }
});

test('眨眼合成：库autoBlink×blinkOpen 再乘表情系数，闭眼不被表情抬起', () => {
  // 原始不变量保持不变
  assert.equal(computeEyeOpen(0, 0.45), 0);
  assert.equal(computeEyeOpen(1, 0.45), 0.45);

  const controller = createController();
  controller.setExpression('serious');
  // 找到下一次眨眼的起点，再精确落在闭合时刻
  const next = controller.state.blink.nextSec;
  const closed = controller.update(16.7, next + LIMITS.blinkCloseSec);
  assert.ok(closed.blinkOpen < 0.01, '闭合时刻 blinkOpen 应≈0：' + closed.blinkOpen);
  const libraryRaw = 1; // 库未眨眼
  const composed = computeEyeOpen(libraryRaw * closed.blinkOpen, closed.eyeOpenFactor);
  assert.ok(composed < 0.01, '闭眼必须保留，即使表情要求睁眼：' + composed);

  // 睁眼时合成结果 = 库原始值 × 表情系数
  const open = controller.update(16.7, next + LIMITS.blinkCloseSec + LIMITS.blinkOpenSec + 0.5);
  assert.equal(open.blinkOpen, 1);
  assert.equal(computeEyeOpen(1 * open.blinkOpen, open.eyeOpenFactor), open.eyeOpenFactor);
});

// ───────────────────────────── 新增：思考 / 手势 ─────────────────────────────

test('setThinking：轻微歪头 + 向上/侧方一瞥，关闭后平滑复原', () => {
  const fps = 60;
  const base = createController();
  let t = 0;
  for (let f = 0; f < fps * 2; f++) {
    t = f / fps;
    base.update(1000 / fps, t);
  }
  const idleParams = base.params(t);

  const controller = createController();
  controller.setThinking(true);
  let p = null;
  for (let f = 0; f < fps * 2; f++) {
    t = f / fps;
    p = controller.update(1000 / fps, t);
  }
  assert.ok(Math.abs(p.ParamAngleZ - idleParams.ParamAngleZ) > 1.5, '思考时应明显歪头');
  assert.ok(p.ParamAngleY - idleParams.ParamAngleY > 0.8, '思考时应略微上抬');
  assert.ok(p.ParamEyeBallX - idleParams.ParamEyeBallX > 0.15, '思考时应侧瞥');
  assert.ok(p.ParamEyeBallY - idleParams.ParamEyeBallY > 0.1, '思考时应向上瞥');
  assert.ok(p.eyeOpenFactor < 1, '思考时眼睑略收');
  assert.ok(Math.abs(p.ParamAngleZ) <= 12);

  controller.setThinking(false);
  for (let f = 0; f < fps * 2; f++) {
    t = f / fps;
    p = controller.update(1000 / fps, t);
  }
  assert.ok(Math.abs(p.ParamAngleZ - idleParams.ParamAngleZ) < 0.05, '关闭后应复原');
});

test("triggerGesture('sway' | 'nod' | 'glance')：钟形脉冲、平滑且受边界限制", () => {
  const fps = 60;
  for (const type of ['sway', 'nod', 'glance']) {
    const controller = createController();
    assert.equal(controller.triggerGesture(type), true);
    assert.equal(controller.triggerGesture('nope'), false);

    const duration = LIMITS.gestureDurations[type];
    let peak = { body: 0, head: 0, eye: 0 };
    let prev = null;
    let maxStep = 0;
    let frames = 0;
    for (let f = 0; f <= Math.ceil(fps * (duration + 0.6)); f++) {
      const t = f / fps;
      const p = controller.update(1000 / fps, t);
      frames += 1;
      peak.body = Math.max(peak.body, Math.abs(p.ParamBodyAngleX), Math.abs(p.ParamBodyAngleY), Math.abs(p.ParamBodyAngleZ));
      peak.head = Math.max(peak.head, Math.abs(p.ParamAngleX), Math.abs(p.ParamAngleY), Math.abs(p.ParamAngleZ));
      peak.eye = Math.max(peak.eye, Math.abs(p.ParamEyeBallX), Math.abs(p.ParamEyeBallY));
      assert.ok(Math.abs(p.ParamBodyAngleX) <= 10 && Math.abs(p.ParamBodyAngleY) <= 10 && Math.abs(p.ParamBodyAngleZ) <= 10);
      assert.ok(Math.abs(p.ParamAngleX) <= 12 && Math.abs(p.ParamAngleY) <= 12 && Math.abs(p.ParamAngleZ) <= 12);
      assert.ok(Math.abs(p.ParamEyeBallX) <= 1 && Math.abs(p.ParamEyeBallY) <= 1);
      if (prev) {
        maxStep = Math.max(
          maxStep,
          Math.abs(p.ParamBodyAngleX - prev.ParamBodyAngleX),
          Math.abs(p.ParamAngleX - prev.ParamAngleX),
          Math.abs(p.ParamAngleY - prev.ParamAngleY)
        );
      }
      prev = p;
    }
    assert.ok(peak.body > 0.8 || peak.head > 2, type + ' 应产生可见脉冲');
    assert.ok(maxStep < 1.2, type + ' 脉冲必须平滑（无跳变）：' + maxStep);
    assert.equal(controller.state.gesture, null, type + ' 结束后应清空');
    assert.ok(frames > 10);
  }

  // nod 明显压低头部；sway 明显带动上身
  const nod = createController();
  nod.triggerGesture('nod');
  let minY = 0;
  for (let f = 0; f <= 60; f++) minY = Math.min(minY, nod.update(1000 / 60, f / 60).ParamAngleY);
  assert.ok(minY < -3, 'nod 应明显低头：' + minY);

  const sway = createController();
  sway.triggerGesture('sway');
  let maxBodyX = 0;
  for (let f = 0; f <= 140; f++) maxBodyX = Math.max(maxBodyX, Math.abs(sway.update(1000 / 60, f / 60).ParamBodyAngleX));
  assert.ok(maxBodyX > 3, 'sway 应明显带动上身：' + maxBodyX);
});

test('说话编排：打字时点头与上身轻摆，标点/停止时嘴严格为0', () => {
  const fps = 60;
  const controller = createController();
  controller.setTyping(true, '你');
  let t = 0;
  let p = null;
  for (let f = 0; f < fps * 2; f++) {
    t = f / fps;
    p = controller.update(1000 / fps, t);
  }
  assert.ok(p.ParamMouthOpenY > 0, '打字时嘴应张开');
  assert.equal(controller.state.talkBlend > 0.9, true);

  // 标点：嘴严格为 0，且编排量随之回落
  controller.setTyping(true, '。');
  p = controller.update(1000 / fps, t + 1 / fps);
  assert.equal(p.ParamMouthOpenY, 0);

  controller.stopTyping();
  p = controller.update(1000 / fps, t + 2 / fps);
  assert.equal(p.ParamMouthOpenY, 0);
  assert.equal(controller.state.mouth, 0);

  // 音节幅度有变化：不同字符的峰值不同
  const peak = (ch) => {
    const c = createController();
    c.setTyping(true, ch);
    let m = 0;
    for (let f = 0; f < 120; f++) m = Math.max(m, c.update(1000 / 60, f / 60).ParamMouthOpenY);
    return m;
  };
  const peaks = ['你', '好', '啊', '呢', '嗯'].map(peak);
  for (const v of peaks) assert.ok(v > 0 && v <= 0.45);
  assert.ok(new Set(peaks.map((v) => v.toFixed(4))).size > 1, '不同音节应有不同幅度');
});

test('对话分时轴：括号内舞台提示闭嘴（spoken=false），标点保留停顿时长', () => {
  const timeline = buildSpeechTimeline('（警觉地环顾四周）小心，别靠近。', 45);
  const full = timeline.map((s) => s.char).join('');
  assert.equal(full, '（警觉地环顾四周）小心，别靠近。');

  const stageSteps = timeline.slice(0, 9);
  assert.equal(stageSteps.every((s) => s.spoken === false), true, '舞台描写括号内不得触发口型');

  const spokenChars = timeline.filter((s) => s.spoken).map((s) => s.char).join('');
  assert.equal(spokenChars, '小心别靠近');

  const commaStep = timeline.find((s) => s.char === '，');
  const periodStep = timeline.find((s) => s.char === '。');
  assert.equal(commaStep.delayMs, 95);
  assert.equal(periodStep.delayMs, 180);
});

test('对话→Live2D 表演编排：根据动作标签、表情与台词推导手势与停留时长', () => {
  const alertPerf = planDialoguePerformance({
    text: '（警觉地环顾四周）……这里有异常波动，先停下。',
    expression: 'serious',
    actions: ['警觉地环顾四周'],
    durationMs: 2400
  });
  assert.equal(alertPerf.expression, 'serious');
  assert.equal(alertPerf.gesture, 'glance');
  assert.equal(alertPerf.gestureLabel, '侧目');
  assert.ok(alertPerf.holdDurationMs >= alertPerf.totalTypingMs + 1200, '表情停留必须覆盖整段台词打字时间');

  const silentPerf = planDialoguePerformance({
    text: '……嗯。',
    expression: 'silent',
    actions: ['沉默片刻'],
    durationMs: 1800
  });
  assert.equal(silentPerf.expression, 'silent');
  assert.equal(silentPerf.gesture, 'sway');

  const affirmPerf = planDialoguePerformance({
    text: '明白了。',
    expression: 'neutral',
    actions: [],
    durationMs: 0
  });
  assert.equal(affirmPerf.expression, 'neutral');
  assert.equal(affirmPerf.holdDurationMs, 0);
  assert.equal(affirmPerf.gesture, 'nod');
  assert.equal(affirmPerf.gestureLabel, '点头');

  const askPerf = planDialoguePerformance({
    text: '你是说那里有异常？',
    expression: 'neutral',
    actions: [],
    durationMs: 0
  });
  assert.equal(askPerf.gesture, 'glance');
});

// ───────────────────────────── 新增：10 种手势 ─────────────────────────────

// 与"无手势"的基线控制器逐帧做差，得到手势自身的净偏移
function runGesture(type, opts) {
  const fps = 60;
  const base = createController();
  const controller = createController();
  assert.equal(controller.triggerGesture(type, opts), true);
  const duration = LIMITS.gestureDurations[type];
  const frames = [];
  let maxStep = 0;
  let prev = null;
  for (let f = 0; f <= Math.ceil(fps * (duration + 0.6)); f++) {
    const t = f / fps;
    const b = base.update(1000 / fps, t);
    const p = controller.update(1000 / fps, t);
    for (const key of ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ']) {
      assert.ok(Math.abs(p[key]) <= 12, type + ' ' + key + ' 越界');
    }
    for (const key of ['ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ']) {
      assert.ok(Math.abs(p[key]) <= 10, type + ' ' + key + ' 越界');
    }
    assert.ok(Math.abs(p.ParamEyeBallX) <= 1 && Math.abs(p.ParamEyeBallY) <= 1);
    assert.ok(p.eyeOpenFactor >= 0 && p.eyeOpenFactor <= 1);
    assert.ok(p.ParamBreath >= 0 && p.ParamBreath <= 1);
    assert.ok(Math.abs(p.ParamHairBack) <= 1 && Math.abs(p.ParamHairSide) <= 1);
    frames.push({
      t,
      u: t / duration,
      p,
      d: {
        angleX: p.ParamAngleX - b.ParamAngleX,
        angleY: p.ParamAngleY - b.ParamAngleY,
        angleZ: p.ParamAngleZ - b.ParamAngleZ,
        bodyX: p.ParamBodyAngleX - b.ParamBodyAngleX,
        bodyY: p.ParamBodyAngleY - b.ParamBodyAngleY,
        bodyZ: p.ParamBodyAngleZ - b.ParamBodyAngleZ,
        eyeX: p.ParamEyeBallX - b.ParamEyeBallX,
        eyeY: p.ParamEyeBallY - b.ParamEyeBallY,
        eyeOpen: p.eyeOpenFactor - b.eyeOpenFactor,
        breath: p.ParamBreath - b.ParamBreath
      }
    });
    if (prev) {
      maxStep = Math.max(
        maxStep,
        Math.abs(p.ParamAngleX - prev.ParamAngleX),
        Math.abs(p.ParamAngleY - prev.ParamAngleY),
        Math.abs(p.ParamAngleZ - prev.ParamAngleZ),
        Math.abs(p.ParamBodyAngleX - prev.ParamBodyAngleX),
        Math.abs(p.ParamBodyAngleZ - prev.ParamBodyAngleZ),
        Math.abs(p.ParamEyeBallX - prev.ParamEyeBallX)
      );
    }
    prev = p;
  }
  return { frames, maxStep, controller, duration };
}

function peakOf(frames, key) {
  let best = frames[0];
  for (const f of frames) if (Math.abs(f.d[key]) > Math.abs(best.d[key])) best = f;
  return best;
}

function rejectsUnknownGesture() {
  const c = createController();
  return c.triggerGesture('nope') === false && c.triggerGesture('nod', {}) === true;
}

test('全部 10 种手势：包络从 0 起、0 止，平滑无跳变，结束后清空', () => {
  assert.deepEqual(GESTURE_NAMES.slice(), [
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
  ]);
  assert.equal(rejectsUnknownGesture(), true);

  for (const type of GESTURE_NAMES) {
    const { frames, maxStep, controller } = runGesture(type);
    // 起点与终点必须回到 0（C1 连续包络：不产生速度尖峰）
    const first = frames[0].d;
    const last = frames[frames.length - 1].d;
    for (const key of ['angleX', 'angleY', 'angleZ', 'bodyX', 'bodyY', 'bodyZ', 'eyeX', 'eyeY', 'eyeOpen', 'breath']) {
      assert.ok(Math.abs(first[key]) < 1e-6, type + ' 起点必须为 0：' + key);
      assert.ok(Math.abs(last[key]) < 1e-6, type + ' 终点必须回到 0：' + key);
    }
    assert.ok(maxStep < 2, type + ' 必须平滑（无跳变）：' + maxStep);
    assert.equal(controller.state.gesture, null, type + ' 结束后应清空');
    // 每种手势都必须有可见表现
    const visible = frames.some(
      (f) =>
        Math.abs(f.d.angleX) > 1.5 ||
        Math.abs(f.d.angleY) > 1.5 ||
        Math.abs(f.d.angleZ) > 1.5 ||
        Math.abs(f.d.bodyX) > 1 ||
        Math.abs(f.d.bodyY) > 1 ||
        Math.abs(f.d.eyeOpen) > 0.2
    );
    assert.ok(visible, type + ' 应产生可见脉冲');
  }
});

test('shake：双周期左右摇头 + 微幅反向 bodyZ', () => {
  const { frames } = runGesture('shake');
  let minX = 0;
  let maxX = 0;
  let signFlips = 0;
  let prevSign = 0;
  for (const f of frames) {
    minX = Math.min(minX, f.d.angleX);
    maxX = Math.max(maxX, f.d.angleX);
    const s = f.d.angleX > 0.2 ? 1 : f.d.angleX < -0.2 ? -1 : 0;
    if (s !== 0 && prevSign !== 0 && s !== prevSign) signFlips += 1;
    if (s !== 0) prevSign = s;
    // bodyZ 与 angleX 反向（颈肩反向补偿）
    if (Math.abs(f.d.angleX) > 2) {
      assert.ok(f.d.angleX * f.d.bodyZ < 0, 'bodyZ 应与 angleX 反向');
    }
  }
  assert.ok(minX < -3 && maxX > 3, '摇头应明显左右摆动：' + minX + ' / ' + maxX);
  assert.ok(signFlips >= 3, '双周期摇头应多次换向：' + signFlips);
});

test('scan：眼球先向左再向右，头部慢半拍跟进', () => {
  const { frames } = runGesture('scan');
  const eyeLeft = peakOf(frames.slice(0, Math.floor(frames.length / 2)), 'eyeX');
  const eyeRight = peakOf(frames.slice(Math.floor(frames.length / 2)), 'eyeX');
  assert.ok(eyeLeft.d.eyeX < -0.5, '前半段眼球应向左：' + eyeLeft.d.eyeX);
  assert.ok(eyeRight.d.eyeX > 0.5, '后半段眼球应向右：' + eyeRight.d.eyeX);

  const headLeft = peakOf(frames.slice(0, Math.floor(frames.length / 2)), 'angleX');
  const headRight = peakOf(frames.slice(Math.floor(frames.length / 2)), 'angleX');
  assert.ok(headLeft.d.angleX < -2.5 && headRight.d.angleX > 2.5, '头部应左右巡视');
  // 头部峰值必须晚于眼球峰值（先后关系）
  assert.ok(headLeft.u > eyeLeft.u, '头部应慢于眼球：' + headLeft.u + ' vs ' + eyeLeft.u);
  assert.ok(headRight.u > eyeRight.u, '头部应慢于眼球：' + headRight.u + ' vs ' + eyeRight.u);
});

test('tilt：angleZ 明显倾斜 + 轻微 eyeY 上抬', () => {
  const { frames } = runGesture('tilt');
  const tilt = peakOf(frames, 'angleZ');
  assert.ok(Math.abs(tilt.d.angleZ) > 3.5, '应明显偏头：' + tilt.d.angleZ);
  const eyeUp = peakOf(frames, 'eyeY');
  assert.ok(eyeUp.d.eyeY > 0.08, '应轻微上抬视线：' + eyeUp.d.eyeY);
});

test('lean_in：上身与头部微收 + 眼睑略收（眼神聚焦）', () => {
  const { frames } = runGesture('lean_in');
  const body = peakOf(frames, 'bodyY');
  const head = peakOf(frames, 'angleY');
  assert.ok(body.d.bodyY < -1.2, '上身应微收：' + body.d.bodyY);
  assert.ok(head.d.angleY < -1.5, '头应微收：' + head.d.angleY);
  const lid = peakOf(frames, 'eyeOpen');
  assert.ok(lid.d.eyeOpen < -0.02, '眼睑应略收：' + lid.d.eyeOpen);
});

test('sigh：上身微沉后复原 + 缓闭再睁眼 + 呼气波动', () => {
  const { frames } = runGesture('sigh');
  const sink = peakOf(frames, 'bodyY');
  assert.ok(sink.d.bodyY < -1.2, '上身应微沉：' + sink.d.bodyY);
  const lid = peakOf(frames, 'eyeOpen');
  assert.ok(lid.d.eyeOpen < -0.35, '应缓闭眼：' + lid.d.eyeOpen);
  const exhale = peakOf(frames, 'breath');
  assert.ok(exhale.d.breath < -0.1, '应有呼气波动：' + exhale.d.breath);
  // 闭眼发生在下沉之后、且最终完全睁回
  assert.ok(lid.u > 0.1 && lid.u < 0.9);
  const tail = frames[frames.length - 1].d;
  assert.ok(Math.abs(tail.eyeOpen) < 1e-6 && Math.abs(tail.bodyY) < 1e-6);
});

test('blink_slow：眼睑显著柔和下压 + 微低头', () => {
  const { frames } = runGesture('blink_slow');
  const lid = peakOf(frames, 'eyeOpen');
  assert.ok(lid.d.eyeOpen < -0.6, '眼睑应显著下压：' + lid.d.eyeOpen);
  const head = peakOf(frames, 'angleY');
  assert.ok(head.d.angleY < -1, '应微低头：' + head.d.angleY);
  // 眼睑下压必须平滑（逐帧变化很小）
  let maxLidStep = 0;
  for (let i = 1; i < frames.length; i++) {
    maxLidStep = Math.max(maxLidStep, Math.abs(frames[i].d.eyeOpen - frames[i - 1].d.eyeOpen));
  }
  assert.ok(maxLidStep < 0.08, '眼睑下压必须柔和：' + maxLidStep);
});

test('hair_toss：不对称肩头轻扬，快速激发后发与两鬓弹簧参数', () => {
  const { frames } = runGesture('hair_toss');
  const head = peakOf(frames, 'angleZ');
  assert.ok(Math.abs(head.d.angleZ) > 4, '头应快速甩动：' + head.d.angleZ);
  const body = peakOf(frames, 'bodyZ');
  assert.ok(Math.abs(body.d.bodyZ) > 2.5, '肩头应轻扬：' + body.d.bodyZ);
  // 峰值必须出现在前段（"快速激发"）
  assert.ok(head.u < 0.45, '激发必须足够快：' + head.u);
  let maxHair = 0;
  for (const f of frames) {
    maxHair = Math.max(maxHair, Math.abs(f.p.ParamHairBack), Math.abs(f.p.ParamHairSide));
  }
  assert.ok(maxHair > 0.4, '应激发后发 / 两鬓弹簧参数：' + maxHair);
  // 不对称：回摆幅度明显小于首次激发
  const counter = frames.filter((f) => f.u > 0.6);
  const counterPeak = peakOf(counter, 'angleZ');
  assert.ok(Math.abs(counterPeak.d.angleZ) < Math.abs(head.d.angleZ) * 0.5);
});

test('triggerGesture 支持 { intensity, gazeX, gazeY }：强度线性缩放、注视覆盖生效', () => {
  const full = runGesture('nod');
  const soft = runGesture('nod', { intensity: 0.4 });
  const peakFull = Math.abs(peakOf(full.frames, 'angleY').d.angleY);
  const peakSoft = Math.abs(peakOf(soft.frames, 'angleY').d.angleY);
  assert.ok(peakFull > 3, 'nod 应明显低头：' + peakFull);
  assert.ok(Math.abs(peakSoft / peakFull - 0.4) < 0.05, '强度应线性缩放：' + peakSoft / peakFull);

  // 注视覆盖：gesture 期间把视线带向指定方向
  const gazed = runGesture('tilt', { gazeX: -1, gazeY: 0.8 });
  const plain = runGesture('tilt');
  const eyeGazed = peakOf(gazed.frames, 'eyeX').d.eyeX;
  const eyePlain = peakOf(plain.frames, 'eyeX').d.eyeX;
  assert.ok(eyeGazed < eyePlain - 0.4, 'gazeX 应把视线带向左侧：' + eyeGazed + ' vs ' + eyePlain);
  assert.ok(peakOf(gazed.frames, 'eyeY').d.eyeY > peakOf(plain.frames, 'eyeY').d.eyeY + 0.2);

  // 非法 opts 不应抛错，且强度被钳制
  const c = createController();
  assert.equal(c.triggerGesture('nod', { intensity: 9 }), true);
  assert.equal(c.state.gesture.intensity, LIMITS.gestureIntensityMax);
  assert.equal(c.triggerGesture('nod', null), true);
  assert.equal(c.state.gesture.intensity, 1);
});

// ───────────────────────────── 新增：用户打字倾听态 ─────────────────────────────

test('setUserTyping：平滑进入注视对话框侧 + 倾听微姿态，1.8s 无输入自动淡回', () => {
  const fps = 60;
  const base = createController();
  const controller = createController();
  controller.setUserTyping(true, 'question');
  assert.equal(controller.state.listen.active, true);
  assert.equal(controller.state.listen.hint, 'question');

  let p = null;
  let b = null;
  for (let f = 0; f < fps * 1.5; f++) {
    const t = f / fps;
    b = base.update(1000 / fps, t);
    p = controller.update(1000 / fps, t);
  }
  // 轻微注视对话框侧（+X）与偏头
  assert.ok(p.ParamEyeBallX - b.ParamEyeBallX > 0.15, '应注视对话框侧：' + (p.ParamEyeBallX - b.ParamEyeBallX));
  assert.ok(p.ParamAngleX - b.ParamAngleX > 0.7, '头应轻微转向对话框');
  assert.ok(Math.abs(p.ParamAngleZ - b.ParamAngleZ) > 1.2, 'question 提示应带轻微偏头');
  assert.ok(Math.abs(p.ParamAngleX) <= 12 && Math.abs(p.ParamEyeBallX) <= 1);

  // 1.8s 内仍保持
  for (let f = fps * 1.5; f < fps * 1.75; f++) {
    const t = f / fps;
    b = base.update(1000 / fps, t);
    p = controller.update(1000 / fps, t);
  }
  assert.equal(controller.state.listen.active, true, '1.8s 内不应提前淡回');

  // 超过 1.8s 无输入 → 自动淡回
  for (let f = fps * 1.75; f < fps * 2.2; f++) {
    const t = f / fps;
    b = base.update(1000 / fps, t);
    p = controller.update(1000 / fps, t);
  }
  assert.equal(controller.state.listen.active, false, '停止输入 1.8s 后应淡回');
  for (let f = fps * 2.2; f < fps * 5; f++) {
    const t = f / fps;
    b = base.update(1000 / fps, t);
    p = controller.update(1000 / fps, t);
  }
  assert.ok(Math.abs(p.ParamAngleX - b.ParamAngleX) < 0.05, '淡回后不得残留偏移');
  assert.ok(Math.abs(p.ParamEyeBallX - b.ParamEyeBallX) < 0.02);
});

test('setUserTyping(false) 立即淡回；neutral 清场彻底清空倾听态', () => {
  const fps = 60;
  const base = createController();
  const controller = createController();
  controller.setUserTyping(true, 'alert');
  for (let f = 0; f < fps; f++) {
    const t = f / fps;
    base.update(1000 / fps, t);
    controller.update(1000 / fps, t);
  }
  controller.setUserTyping(false);
  let p = null;
  let b = null;
  for (let f = fps; f < fps * 4; f++) {
    const t = f / fps;
    b = base.update(1000 / fps, t);
    p = controller.update(1000 / fps, t);
  }
  assert.ok(Math.abs(p.ParamAngleX - b.ParamAngleX) < 0.05, '显式关闭后应淡回');

  // neutral 清场：倾听态必须被彻底清空
  controller.setUserTyping(true, 'warm');
  controller.update(16.7, 10);
  controller.setExpression('neutral');
  assert.equal(controller.state.listen.active, false);
  assert.equal(controller.state.listen.blend, 0);
  assert.equal(controller.state.listen.hint, 'neutral');
  for (const key of ['angleX', 'angleY', 'angleZ', 'bodyX', 'bodyY', 'bodyZ', 'eyeX', 'eyeY', 'eyeOpen', 'mouthForm']) {
    assert.equal(controller.state.listen[key], 0, 'listen.' + key + ' 必须清零');
  }
  const cleared = controller.update(16.7, 10.02);
  assert.ok(Math.abs(cleared.ParamAngleX) <= LIMITS.idleAmpX + 1e-6);
  assert.ok(Math.abs(cleared.ParamEyeBallX) <= LIMITS.saccadeAmpX + 1e-6);
});

// ───────────────────────────── 新增：情绪基调与呼吸节奏 ─────────────────────────────

test('setMood：柔和改变姿态基线 / 凝视微偏移 / 嘴型微差，且受 LIMITS 约束', () => {
  const fps = 60;
  const base = createController();
  const controller = createController();
  controller.setMood('distant', 1, 1);
  let p = null;
  let b = null;
  for (let f = 0; f < fps * 3; f++) {
    const t = f / fps;
    b = base.update(1000 / fps, t);
    p = controller.update(1000 / fps, t);
  }
  assert.equal(controller.state.mood.name, 'distant');
  assert.ok(p.ParamEyeBallX - b.ParamEyeBallX < -0.2, 'distant 应把视线带离：' + (p.ParamEyeBallX - b.ParamEyeBallX));
  assert.ok(p.ParamAngleX - b.ParamAngleX < -1.5, 'distant 应改变头部基线');
  assert.ok(p.ParamBodyAngleX - b.ParamBodyAngleX < -0.8, 'distant 应改变上身基线');
  assert.ok(Math.abs(p.ParamAngleX) <= 12 && Math.abs(p.ParamBodyAngleX) <= 10);

  // 嘴型微差：soft 明显比 calm 更柔和
  const soft = createController();
  soft.setMood('soft', 1, 1);
  for (let f = 0; f < fps * 3; f++) soft.update(1000 / fps, f / fps);
  assert.ok(soft.state.mood.cur_mouthForm > 0.08, 'soft 应带嘴型微差：' + soft.state.mood.cur_mouthForm);

  // 强度线性缩放
  const half = createController();
  half.setMood('distant', 0.5, 1);
  for (let f = 0; f < fps * 3; f++) half.update(1000 / fps, f / fps);
  assert.ok(Math.abs(half.state.mood.cur_eyeX - controller.state.mood.cur_eyeX * 0.5) < 0.02);

  // 非法输入安全回落 + 钳位
  const bad = createController();
  bad.setMood('nope', 9, 9);
  assert.equal(bad.state.mood.name, 'calm');
  assert.equal(bad.state.mood.intensity, 1);
  assert.equal(bad.state.mood.breathRate, LIMITS.breathRateMax);
  bad.setMood('alert', -3, 0);
  assert.equal(bad.state.mood.intensity, 0);
  assert.equal(bad.state.mood.breathRate, LIMITS.breathRateMin);
});

test('breath_rate：只改变呼吸相位增量，clearMood / neutral 归位 calm 与 1', () => {
  const fps = 60;
  const fast = createController();
  const normal = createController();
  fast.setMood('alert', 0.8, 1.35);
  for (let f = 0; f < fps * 6; f++) {
    const t = f / fps;
    fast.update(1000 / fps, t);
    normal.update(1000 / fps, t);
  }
  assert.ok(Math.abs(fast.state.mood.breathRateCur - 1.35) < 0.02, '呼吸倍速应收敛到目标');
  assert.ok(fast.state.mood.breathPhase > normal.state.mood.breathPhase * 1.2, '相位应推进得更快');
  const p = fast.params(fps * 6);
  assert.ok(p.ParamBreath >= 0 && p.ParamBreath <= 1);

  // clearMood：基线与呼吸倍速平滑归位
  fast.clearMood();
  assert.equal(fast.state.mood.name, 'calm');
  assert.equal(fast.state.mood.breathRate, 1);
  for (let f = 0; f < fps * 6; f++) fast.update(1000 / fps, (fps * 6 + f) / fps);
  assert.ok(Math.abs(fast.state.mood.cur_angleX) < 0.02, 'clearMood 后基线应归零');
  assert.ok(Math.abs(fast.state.mood.breathRateCur - 1) < 0.02);

  // reset（neutral）必须归位 mood='calm' / breathRate=1
  fast.setMood('guarded', 1, 0.75);
  fast.update(16.7, 30);
  fast.setExpression('neutral');
  assert.equal(fast.state.mood.name, 'calm');
  assert.equal(fast.state.mood.breathRate, 1);
  assert.equal(fast.state.mood.intensity, 0);
  assert.equal(fast.state.mood.cur_angleX, 0);
  const cleared = fast.update(16.7, 30.02);
  assert.ok(Math.abs(cleared.ParamAngleX) <= LIMITS.idleAmpX + 1e-6);
});

// ───────────────────────────── 新增：后端 performance 多节拍 ─────────────────────────────

test('planDialoguePerformance：精确消费后端 performance（mood / 节奏 / end_pose / beats）', () => {
  const text = '（警觉地环顾四周）前面有异常波动，先停下，别靠近。';
  const perf = planDialoguePerformance({
    text,
    expression: 'serious',
    actions: ['警觉地环顾四周'],
    durationMs: 2400,
    baseIntervalMs: 45,
    performance: {
      mood: 'alert',
      intensity: 0.8,
      user_reaction: 'alert_glance',
      breath_rate: 1.2,
      speech_cadence: 'slow',
      end_pose: 'settle_sigh',
      beats: [
        { at_ratio: 0, gesture: 'scan', expression: 'serious', gaze: { x: -0.6, y: 0.1 }, intensity: 0.9, label: '警觉环顾' },
        { at_ratio: 0.5, gesture: 'lean_in', expression: null, gaze: null, intensity: 0.6, label: '凝神戒备' },
        { at_ratio: 1, gesture: 'sigh', expression: 'silent', gaze: null, intensity: 0.5, label: '轻叹落定' }
      ]
    }
  });

  assert.equal(perf.fromBackend, true);
  assert.equal(perf.mood, 'alert');
  assert.equal(perf.moodIntensity, 0.8);
  assert.equal(perf.breathRate, 1.2);
  assert.equal(perf.cadence, 'slow');
  assert.equal(perf.userReaction, 'alert_glance');
  assert.equal(perf.endPose, 'settle_sigh');
  assert.equal(perf.endGesture, 'blink_slow'); // settle_sigh → 垂眸
  assert.equal(perf.endGestureLabel, '轻叹落定');

  assert.equal(perf.beats.length, 3);
  const len = perf.timeline.length;
  assert.equal(perf.beats[0].atIndex, 0, 'at_ratio=0 映射首字');
  assert.equal(perf.beats[1].atIndex, Math.round(0.5 * (len - 1)), 'at_ratio 精确映射到字符索引');
  assert.equal(perf.beats[2].atIndex, len - 1, 'at_ratio=1 映射末字');
  assert.ok(perf.beats[0].atIndex <= perf.beats[1].atIndex && perf.beats[1].atIndex <= perf.beats[2].atIndex);
  assert.equal(perf.beats[0].gesture, 'scan');
  assert.equal(perf.beats[0].expression, 'serious');
  assert.equal(perf.beats[0].gazeX, -0.6);
  assert.equal(perf.beats[0].gazeY, 0.1);
  assert.equal(perf.beats[0].intensity, 0.9);
  assert.equal(perf.beats[0].label, '警觉环顾');
  assert.equal(perf.beats[1].expression, null);
  assert.equal(perf.beats[1].gazeX, null);
  assert.equal(perf.beats[2].gesture, 'sigh');

  // slow 节奏：基准间隔 ×1.25、句末停顿 ×1.25
  const plain = perf.timeline.find((s) => s.spoken);
  assert.equal(plain.delayMs, 45 * 1.25);
  assert.equal(perf.timeline.find((s) => s.char === '。').delayMs, Math.round(180 * 1.25));
  assert.equal(perf.timeline.find((s) => s.char === '，').delayMs, Math.round(95 * 1.25));
  // 表情停留仍必须覆盖整段台词
  assert.ok(perf.holdDurationMs >= perf.totalTypingMs + 1200);
});

test('planDialoguePerformance：节奏倍率与非法 performance 的安全回落', () => {
  const text = '小心，别靠近。';
  const scaleOf = (cadence) =>
    planDialoguePerformance({
      text,
      expression: 'neutral',
      actions: [],
      durationMs: 0,
      baseIntervalMs: 45,
      performance: { mood: 'calm', speech_cadence: cadence, beats: [] }
    }).timeline.find((s) => s.spoken).delayMs;

  assert.equal(scaleOf('measured'), 45);
  assert.equal(scaleOf('slow'), 45 * 1.25);
  assert.equal(scaleOf('hesitant'), 45 * 1.3);
  assert.equal(scaleOf('crisp'), 45 * 0.85);

  // 非法字段：mood / cadence / end_pose / 越界数值全部安全回落，非法手势节拍被丢弃
  const bad = planDialoguePerformance({
    text,
    expression: 'neutral',
    actions: [],
    durationMs: 0,
    baseIntervalMs: 45,
    performance: {
      mood: 'nope',
      intensity: 7,
      breath_rate: 9,
      speech_cadence: 'nope',
      end_pose: 'nope',
      beats: [
        { at_ratio: 0.2, gesture: 'nope', intensity: 0.5, label: '无效' },
        { at_ratio: 0.4, gesture: 'nod', intensity: 9, label: '' },
        null
      ]
    }
  });
  assert.equal(bad.mood, 'calm');
  assert.equal(bad.moodIntensity, 1);
  assert.equal(bad.breathRate, LIMITS.breathRateMax);
  assert.equal(bad.cadence, 'measured');
  assert.equal(bad.endPose, 'neutral');
  assert.equal(bad.endGesture, null);
  assert.equal(bad.beats.length, 1);
  assert.equal(bad.beats[0].gesture, 'nod');
  assert.equal(bad.beats[0].intensity, LIMITS.gestureIntensityMax);
  assert.equal(bad.beats[0].label, '点头'); // 无标签时回落到手势中文标签
});

test('planDialoguePerformance：未传 performance 时保留本地多节拍回退', () => {
  const local = planDialoguePerformance({
    text: '（警觉地环顾四周）前面有异常波动……你觉得有危险吗？',
    expression: 'serious',
    actions: ['警觉地环顾四周'],
    durationMs: 2400
  });
  assert.equal(local.fromBackend, false);
  assert.equal(local.mood, 'calm');
  assert.equal(local.breathRate, 1);
  assert.equal(local.endPose, 'neutral');
  assert.ok(local.beats.length >= 2, '本地回退应推导多节拍：' + local.beats.length);
  assert.ok(local.beats.every((b) => b.atIndex >= 0 && b.atIndex < local.timeline.length));
  assert.ok(local.beats.some((b) => b.gesture === 'scan'), '危险语义应推导扫视节拍');
  assert.ok(local.beats.some((b) => b.gesture === 'tilt'), '问句应推导偏头节拍');
  // 原有单手势字段保持不变（向后兼容）
  assert.equal(local.gesture, 'glance');
  assert.equal(local.gestureLabel, '侧目');
});

// ───────────────────────────── 新增：7 种表情 ─────────────────────────────

test('7 种表情：名称与协议一致，三套新增差分各自克制且互不相同', () => {
  assert.deepEqual(EXPRESSION_NAMES.slice(), [
    'neutral',
    'silent',
    'look_away',
    'serious',
    'soft',
    'uneasy',
    'resolve'
  ]);
  // EXPRESSION_TARGETS 必须与 EXPRESSION_NAMES 一一对应（不漏不多）
  assert.deepEqual(Object.keys(EXPRESSION_TARGETS).sort(), EXPRESSION_NAMES.slice().sort());

  // 任务书给定的三套新增差分目标（逐字段核对）
  const soft = EXPRESSION_TARGETS.soft;
  assert.equal(soft.eyeOpen, 0.94);
  assert.equal(soft.mouthForm, 0.26);
  assert.ok(soft.eyeY > 0, 'soft 应微抬温和视线');

  const uneasy = EXPRESSION_TARGETS.uneasy;
  assert.equal(uneasy.angleY, -3.2);
  assert.equal(uneasy.angleZ, -1.6);
  assert.equal(uneasy.eyeOpen, 0.78);
  assert.equal(uneasy.mouthForm, -0.22);

  const resolve = EXPRESSION_TARGETS.resolve;
  assert.equal(resolve.angleY, -1.5);
  assert.equal(resolve.bodyY, 1.4);
  assert.equal(resolve.eyeOpen, 0.92);
  assert.equal(resolve.mouthForm, -0.18);

  // 7 个表情的姿态目标两两不同（每一种都必须在视觉上有清晰差分）
  const signature = (t) =>
    [t.angleX, t.angleY, t.angleZ, t.bodyX, t.bodyY, t.bodyZ, t.eyeX, t.eyeY, t.eyeOpen, t.mouthForm]
      .map((v) => v.toFixed(3))
      .join('|');
  const sigs = EXPRESSION_NAMES.map((n) => signature(EXPRESSION_TARGETS[n]));
  assert.equal(new Set(sigs).size, EXPRESSION_NAMES.length, '7 个表情的姿态目标必须互不相同');
});

test('7 种表情：setExpression 全部生效，切换平滑收敛且 neutral 清场', () => {
  const fps = 60;
  for (const name of EXPRESSION_NAMES) {
    const controller = createController();
    assert.equal(controller.setExpression(name), true);
    let p = null;
    for (let f = 0; f < fps * 2; f++) p = controller.update(1000 / fps, f / fps);
    assert.ok(Math.abs(p.ParamAngleX) <= 12 && Math.abs(p.ParamAngleY) <= 12 && Math.abs(p.ParamAngleZ) <= 12);
    assert.ok(Math.abs(p.ParamBodyAngleX) <= 10 && Math.abs(p.ParamBodyAngleY) <= 10 && Math.abs(p.ParamBodyAngleZ) <= 10);
    assert.ok(p.eyeOpenFactor >= 0 && p.eyeOpenFactor <= 1);
    assert.ok(Math.abs(p.ParamMouthForm) <= 1);
    assert.ok(Number.isFinite(p.ParamMouthWidth) && Math.abs(p.ParamMouthWidth) <= 1);
    // 2s 后必须已收敛到该表情的目标附近
    const target = EXPRESSION_TARGETS[name];
    if (name !== 'neutral') {
      assert.ok(Math.abs(controller.state.eyeOpen - target.eyeOpen) < 0.02, name + ' 眼睑应收敛');
      assert.ok(Math.abs(controller.state.mouthForm - target.mouthForm) < 0.02, name + ' 嘴型应收敛');
    }
    // neutral 清场：所有平滑量归位
    controller.setExpression('neutral');
    assert.equal(controller.state.eyeOpen, 1);
    assert.equal(controller.state.mouthForm, 0);
    assert.equal(controller.state.mouth, 0);
    assert.equal(controller.state.mouthWidth, 0);
    controller.dispose();
  }
  const bad = createController();
  assert.equal(bad.setExpression('nope'), false);
  bad.dispose();
});

test('新增表情不破坏 applyReplyExpression 的计时与回 neutral', () => {
  const pending = new Map();
  let id = 0;
  const controller = createController({
    setTimeout: (fn) => { pending.set(++id, fn); return id; },
    clearTimeout: (key) => pending.delete(key)
  });
  let fired = false;
  assert.equal(controller.applyReplyExpression('uneasy', 2400, () => { fired = true; }), 'uneasy');
  assert.equal(pending.size, 1);
  controller.update(200, 1);
  assert.ok(controller.state.angleY < -1, 'uneasy 应微微低头');
  assert.ok(controller.state.eyeOpen < 0.9, 'uneasy 应微垂眼睑');
  [...pending.values()][0]();
  assert.equal(fired, true);
  // 未知表情安全回落到 neutral
  assert.equal(controller.applyReplyExpression('nope', 100, () => {}), 'neutral');
  controller.dispose();
});

// ───────────────────────────── 新增：5 元音口型预设 ─────────────────────────────

test('VISEME_PRESETS：sil/A/I/U/E/O 六档预设，5 元音两两可区分', () => {
  assert.deepEqual(VISEME_NAMES.slice(), ['sil', 'A', 'I', 'U', 'E', 'O']);
  assert.deepEqual(Object.keys(VISEME_PRESETS).sort(), VISEME_NAMES.slice().sort());

  for (const name of VISEME_NAMES) {
    const v = VISEME_PRESETS[name];
    for (const key of ['open', 'form', 'width']) {
      assert.equal(typeof v[key], 'number', name + '.' + key + ' 应为数值');
      assert.ok(Number.isFinite(v[key]));
    }
    assert.ok(v.open >= 0 && v.open <= 1, name + ' open 越界');
    assert.ok(Math.abs(v.form) <= 1 && Math.abs(v.width) <= 1, name + ' form/width 越界');
  }

  // sil 必须完全闭嘴
  assert.equal(VISEME_PRESETS.sil.open, 0);
  // A 张得最大且宽窄居中
  assert.equal(VISEME_PRESETS.A.width, 0);
  for (const name of ['I', 'U', 'E', 'O']) {
    assert.ok(VISEME_PRESETS.A.open > VISEME_PRESETS[name].open, 'A 应张得最开：' + name);
  }
  // I / E 横展（width > 0），U / O 收圆（width < 0）
  assert.ok(VISEME_PRESETS.I.width > 0.5 && VISEME_PRESETS.E.width > 0);
  assert.ok(VISEME_PRESETS.U.width < -0.5 && VISEME_PRESETS.O.width < 0);
  // U 比 O 更收圆、O 比 U 张得更开
  assert.ok(VISEME_PRESETS.U.width < VISEME_PRESETS.O.width);
  assert.ok(VISEME_PRESETS.O.open > VISEME_PRESETS.U.open);
  // I 比 E 更扁
  assert.ok(VISEME_PRESETS.I.open < VISEME_PRESETS.E.open);

  // 6 档预设两两不同
  const sigs = VISEME_NAMES.map((n) =>
    [VISEME_PRESETS[n].open, VISEME_PRESETS[n].form, VISEME_PRESETS[n].width].map((v) => v.toFixed(3)).join('|')
  );
  assert.equal(new Set(sigs).size, VISEME_NAMES.length, '6 档口型预设必须互不相同');
});

// ───────────────────────────── 新增：LipSync 优先级栈 ─────────────────────────────

test('setViseme：外部口型覆盖打字机，open 可达 1.0；clearLipSync 平滑归回', () => {
  const fps = 60;
  const controller = createController();
  controller.setTyping(true, '你');

  // 纯打字机：严格受 0.45 上限约束
  let p = null;
  let typingPeak = 0;
  for (let f = 0; f < fps * 2; f++) {
    p = controller.update(1000 / fps, f / fps);
    typingPeak = Math.max(typingPeak, p.ParamMouthOpenY);
    assert.ok(p.ParamMouthOpenY <= LIMITS.mouthMax + 1e-9, '打字机路径不得突破 0.45');
  }
  assert.ok(typingPeak > 0, '打字时嘴应张开');
  assert.equal(p.lipSyncBlend, 0, '未接管时权重必须严格为 0');

  // 外部接管：setViseme('A') 允许冲到 1.0 附近
  assert.equal(controller.setViseme('A'), true);
  assert.equal(controller.setViseme('nope'), false);
  let externalPeak = 0;
  for (let f = 0; f < fps * 2; f++) {
    p = controller.update(1000 / fps, (fps * 2 + f) / fps);
    externalPeak = Math.max(externalPeak, p.ParamMouthOpenY);
  }
  assert.ok(externalPeak > LIMITS.mouthMax + 0.2, '外部口型必须能突破 0.45：' + externalPeak);
  assert.ok(externalPeak <= LIMITS.mouthMaxExternal + 1e-9, '外部口型不得超过 1.0');
  assert.ok(p.lipSyncBlend > 0.95, '权重应收敛到 1：' + p.lipSyncBlend);
  assert.equal(p.lipSyncViseme, 'A');
  assert.ok(Math.abs(p.ParamMouthWidth - VISEME_PRESETS.A.width) < 0.05);

  // 释放：平滑归回打字机（不得瞬间跳变），最终权重严格为 0
  controller.clearLipSync();
  let prev = p.ParamMouthOpenY;
  let maxStep = 0;
  for (let f = 0; f < fps * 2; f++) {
    p = controller.update(1000 / fps, (fps * 4 + f) / fps);
    maxStep = Math.max(maxStep, Math.abs(p.ParamMouthOpenY - prev));
    prev = p.ParamMouthOpenY;
    assert.ok(p.ParamMouthOpenY >= 0 && p.ParamMouthOpenY <= LIMITS.mouthMaxExternal);
  }
  assert.ok(maxStep < 0.2, '释放必须平滑（无跳变）：' + maxStep);
  assert.equal(p.lipSyncBlend, 0, '释放后权重必须严格归 0');
  assert.equal(p.lipSyncViseme, null);
  assert.ok(p.ParamMouthOpenY <= LIMITS.mouthMax + 1e-9, '归回后重新受 0.45 约束');

  // 停止打字 + 释放后嘴必须严格为 0
  controller.stopTyping();
  p = controller.update(1000 / fps, fps * 7);
  assert.equal(p.ParamMouthOpenY, 0);
  assert.equal(p.ParamMouthWidth, 0);
  controller.dispose();
});

test('setLipSync({ open, form, width, viseme })：逐字段注入、钳位与 viseme 兜底', () => {
  const fps = 60;
  const controller = createController();

  // 显式数值注入
  controller.setLipSync({ open: 0.6, form: -0.3, width: 0.5 });
  let p = null;
  for (let f = 0; f < fps; f++) p = controller.update(1000 / fps, f / fps);
  assert.ok(Math.abs(p.ParamMouthOpenY - 0.6) < 0.03, 'open 应收敛：' + p.ParamMouthOpenY);
  assert.ok(Math.abs(p.ParamMouthForm - -0.3) < 0.05, 'form 应收敛：' + p.ParamMouthForm);
  assert.ok(Math.abs(p.ParamMouthWidth - 0.5) < 0.05, 'width 应收敛：' + p.ParamMouthWidth);

  // 越界值被钳位到安全范围
  controller.setLipSync({ open: 9, form: -9, width: 9 });
  for (let f = 0; f < fps; f++) p = controller.update(1000 / fps, (fps + f) / fps);
  assert.ok(p.ParamMouthOpenY <= LIMITS.mouthMaxExternal + 1e-9);
  assert.ok(p.ParamMouthOpenY > 0.95, 'open 应钳到 1.0：' + p.ParamMouthOpenY);
  assert.ok(Math.abs(p.ParamMouthForm) <= 1 && Math.abs(p.ParamMouthWidth) <= 1);

  // 只给 viseme：其余字段回落到该音素预设
  controller.setLipSync({ viseme: 'U' });
  for (let f = 0; f < fps; f++) p = controller.update(1000 / fps, (fps * 2 + f) / fps);
  assert.ok(Math.abs(p.ParamMouthWidth - VISEME_PRESETS.U.width) < 0.05, 'width 应取 U 预设');
  assert.ok(Math.abs(p.ParamMouthOpenY - VISEME_PRESETS.U.open) < 0.05, 'open 应取 U 预设');

  // 显式字段覆盖 viseme 预设
  controller.setLipSync({ viseme: 'U', open: 0.9 });
  for (let f = 0; f < fps; f++) p = controller.update(1000 / fps, (fps * 3 + f) / fps);
  assert.ok(Math.abs(p.ParamMouthOpenY - 0.9) < 0.05, '显式 open 应覆盖 viseme 预设');

  // 非法输入不得抛错
  controller.setLipSync(null);
  controller.setLipSync(undefined);
  controller.setLipSync({ viseme: 'nope', open: NaN });
  controller.setLipSync(42);
  for (let f = 0; f < fps; f++) p = controller.update(1000 / fps, (fps * 4 + f) / fps);
  assert.ok(Number.isFinite(p.ParamMouthOpenY) && Number.isFinite(p.ParamMouthWidth));
  assert.ok(p.ParamMouthOpenY >= 0 && p.ParamMouthOpenY <= 1);

  // neutral 清场必须彻底释放外部口型
  controller.setViseme('O');
  controller.update(16.7, 100);
  controller.setExpression('neutral');
  assert.equal(controller.state.lipSync.active, false);
  assert.equal(controller.state.lipSync.blend, 0);
  assert.equal(controller.state.lipSync.cur.open, 0);
  controller.dispose();
});

test('打字机元音近似：charToViseme 确定性、标点闭嘴、幅度远小于外部 TTS', () => {
  // 英文字母直接取元音
  assert.equal(charToViseme('a'), 'A');
  assert.equal(charToViseme('i'), 'I');
  assert.equal(charToViseme('u'), 'U');
  assert.equal(charToViseme('e'), 'E');
  assert.equal(charToViseme('o'), 'O');
  // 中文特征字
  assert.equal(charToViseme('啊'), 'A');
  assert.equal(charToViseme('一'), 'I');
  assert.equal(charToViseme('乌'), 'U');
  assert.equal(charToViseme('我'), 'O');
  // 标点 / 空串 → sil
  assert.equal(charToViseme('。'), 'sil');
  assert.equal(charToViseme(''), 'sil');
  // 确定性：同一字符永远同一元音，且永远落在 5 元音之内
  for (const ch of ['你', '好', '焰', '魔', '女', '圆', 'x', '7']) {
    const a = charToViseme(ch);
    assert.equal(a, charToViseme(ch));
    assert.ok(VISEME_NAMES.indexOf(a) > 0, ch + ' 应映射到 5 元音之一：' + a);
  }

  // 打字机近似的幅度必须远小于外部 TTS 预设（不抢戏）
  let maxForm = 0;
  let maxWidth = 0;
  for (const ch of ['你', '好', '啊', '呢', '嗯', 'a', 'i', 'u', 'e', 'o']) {
    for (let f = 0; f < 120; f++) {
      const v = computeTypingViseme(true, ch, f / 60);
      assert.ok(Number.isFinite(v.form) && Number.isFinite(v.width));
      maxForm = Math.max(maxForm, Math.abs(v.form));
      maxWidth = Math.max(maxWidth, Math.abs(v.width));
    }
  }
  assert.ok(maxForm > 0 && maxForm <= LIMITS.typingVisemeForm + 1e-9);
  assert.ok(maxWidth > 0 && maxWidth <= LIMITS.typingVisemeWidth + 1e-9);

  // 标点 / 未打字时严格为 0（原有闭嘴不变量不被破坏）
  assert.deepEqual(computeTypingViseme(true, '。', 0.16), { form: 0, width: 0 });
  assert.deepEqual(computeTypingViseme(false, '你', 0.16), { form: 0, width: 0 });
});

test('原有打字机 0.45 上限在长跑与全部表情下依然 100% 成立', () => {
  for (const fps of [30, 60]) {
    for (const name of EXPRESSION_NAMES) {
      const controller = createController();
      controller.setExpression(name);
      controller.setTyping(true, '你');
      for (let frame = 0; frame < fps * 8; frame++) {
        const p = controller.update(1000 / fps, frame / fps);
        // 不注入外部口型时永远受 0.45 约束
        assert.ok(p.ParamMouthOpenY >= 0 && p.ParamMouthOpenY <= LIMITS.mouthMax + 1e-9);
        assert.ok(Math.abs(p.ParamMouthWidth) <= 1);
        assert.equal(p.lipSyncBlend, 0);
      }
      controller.dispose();
    }
  }
});

// ───────────────────────────── 新增：6 音素切换与释放回落边界 ─────────────────────────────

test('6 音素连续切换：逐帧平滑无跳变、始终有界、最终精确落在各预设', () => {
  const fps = 60;
  const controller = createController();
  const order = VISEME_NAMES.concat(VISEME_NAMES.slice().reverse());
  let p = null;
  for (let i = 0; i < order.length; i++) {
    const name = order[i];
    const preset = VISEME_PRESETS[name];
    assert.equal(controller.setViseme(name), true);
    let prev = p;
    let maxStep = 0;
    for (let f = 0; f < fps; f++) {
      const cur = controller.update(1000 / fps, (i * fps + f) / fps);
      for (const key of ['ParamMouthOpenY', 'ParamMouthForm', 'ParamMouthWidth']) {
        assert.ok(Number.isFinite(cur[key]), name + ' ' + key + ' 必须有限');
      }
      assert.ok(cur.ParamMouthOpenY >= 0 && cur.ParamMouthOpenY <= LIMITS.mouthMaxExternal + 1e-9);
      assert.ok(Math.abs(cur.ParamMouthForm) <= LIMITS.mouthFormMax + 1e-9);
      assert.ok(Math.abs(cur.ParamMouthWidth) <= LIMITS.mouthWidthMax + 1e-9);
      if (prev) {
        const stepNow = Math.max(
          Math.abs(cur.ParamMouthOpenY - prev.ParamMouthOpenY),
          Math.abs(cur.ParamMouthForm - prev.ParamMouthForm),
          Math.abs(cur.ParamMouthWidth - prev.ParamMouthWidth)
        );
        maxStep = Math.max(maxStep, stepNow);
        if (f === 0) {
          // 首帧不得瞬跳：一阶平滑每帧只推进剩余差距的一部分（宽度通道跨度最大）
          const remain = Math.max(
            Math.abs(preset.open - prev.ParamMouthOpenY),
            Math.abs(preset.form - prev.ParamMouthForm),
            Math.abs(preset.width - prev.ParamMouthWidth)
          );
          if (remain > 0.05) {
            assert.ok(
              stepNow <= remain * 0.5 + 1e-6,
              name + ' 首帧不得瞬跳：' + stepNow + ' / ' + remain
            );
          }
        }
        assert.ok(
          Math.abs(cur.ParamMouthOpenY - preset.open) <=
            Math.abs(prev.ParamMouthOpenY - preset.open) + 1e-6,
          name + ' 切换必须朝目标单调收敛'
        );
      }
      prev = cur;
      p = cur;
    }
    assert.ok(maxStep < 0.6, name + ' 切换不得跳变：' + maxStep);
    assert.ok(p.lipSyncBlend > 0.95, name + ' 权重应收敛到 1：' + p.lipSyncBlend);
    assert.equal(p.lipSyncViseme, name);
    assert.ok(Math.abs(p.ParamMouthOpenY - preset.open) < 0.05, name + ' open 应收敛：' + p.ParamMouthOpenY);
    assert.ok(Math.abs(p.ParamMouthForm - preset.form) < 0.05, name + ' form 应收敛：' + p.ParamMouthForm);
    assert.ok(Math.abs(p.ParamMouthWidth - preset.width) < 0.05, name + ' width 应收敛：' + p.ParamMouthWidth);
  }
  controller.dispose();
});

test('clearLipSync 边界：未接管为 no-op、释放单调收敛并严格归零、重复释放与中途再接管均无跳变', () => {
  const fps = 60;
  const controller = createController();

  // 未接管时释放是 no-op：权重严格 0、嘴完全闭合
  controller.clearLipSync();
  let p = controller.update(1000 / fps, 0);
  assert.equal(p.lipSyncBlend, 0);
  assert.equal(p.lipSyncViseme, null);
  assert.equal(p.ParamMouthOpenY, 0);
  assert.equal(p.ParamMouthWidth, 0);

  // 接管到最开的 A 后释放：单调回落、无跳变、最终严格归零
  assert.equal(controller.setViseme('A'), true);
  for (let f = 0; f < fps; f++) p = controller.update(1000 / fps, (1 + f) / fps);
  assert.ok(p.ParamMouthOpenY > LIMITS.mouthMax, 'A 必须突破打字机 0.45 上限：' + p.ParamMouthOpenY);

  controller.clearLipSync();
  let prevOpen = p.ParamMouthOpenY;
  let maxStep = 0;
  let settledFrame = -1;
  for (let f = 0; f < fps * 3; f++) {
    p = controller.update(1000 / fps, (2 + f) / fps);
    assert.ok(Number.isFinite(p.ParamMouthOpenY) && Number.isFinite(p.ParamMouthWidth));
    assert.ok(p.ParamMouthOpenY <= prevOpen + 1e-9, '释放必须单调回落：' + p.ParamMouthOpenY);
    maxStep = Math.max(maxStep, prevOpen - p.ParamMouthOpenY);
    prevOpen = p.ParamMouthOpenY;
    if (settledFrame < 0 && p.lipSyncBlend === 0) settledFrame = f;
  }
  assert.ok(maxStep < 0.3, '释放不得跳变：' + maxStep);
  assert.ok(settledFrame > 0, '3 秒内权重必须归零');
  assert.equal(p.lipSyncBlend, 0);
  assert.equal(p.lipSyncViseme, null);
  assert.equal(p.ParamMouthOpenY, 0, 'idle 下释放后嘴必须严格为 0');
  assert.equal(p.ParamMouthWidth, 0);
  assert.ok(Math.abs(p.ParamMouthForm) < 1e-9, '释放后嘴角弧度必须归零：' + p.ParamMouthForm);

  // 重复释放不产生任何变化
  controller.clearLipSync();
  controller.clearLipSync();
  p = controller.update(1000 / fps, 10);
  assert.equal(p.ParamMouthOpenY, 0);
  assert.equal(p.lipSyncBlend, 0);

  // 释放途中立刻再接管：同样不得跳变，最终收敛到新预设
  assert.equal(controller.setViseme('O'), true);
  for (let f = 0; f < fps; f++) p = controller.update(1000 / fps, (11 + f) / fps);
  controller.clearLipSync();
  for (let f = 0; f < 6; f++) p = controller.update(1000 / fps, (12 + f) / fps);
  assert.ok(p.lipSyncBlend > 0 && p.lipSyncBlend < 1, '此刻应处于释放途中：' + p.lipSyncBlend);
  assert.equal(controller.setViseme('I'), true);
  let prev = p.ParamMouthOpenY;
  let reMaxStep = 0;
  for (let f = 0; f < fps * 2; f++) {
    p = controller.update(1000 / fps, (13 + f) / fps);
    assert.ok(Number.isFinite(p.ParamMouthOpenY));
    assert.ok(p.ParamMouthOpenY >= 0 && p.ParamMouthOpenY <= LIMITS.mouthMaxExternal + 1e-9);
    reMaxStep = Math.max(reMaxStep, Math.abs(p.ParamMouthOpenY - prev));
    prev = p.ParamMouthOpenY;
  }
  assert.ok(reMaxStep < 0.4, '中途再接管不得跳变：' + reMaxStep);
  assert.equal(p.lipSyncViseme, 'I');
  assert.ok(Math.abs(p.ParamMouthOpenY - VISEME_PRESETS.I.open) < 0.05);
  assert.ok(Math.abs(p.ParamMouthWidth - VISEME_PRESETS.I.width) < 0.05);
  controller.dispose();
});

