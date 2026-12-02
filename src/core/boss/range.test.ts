import { describe, expect, it } from 'vitest';
import type { Pattern, PatternShape } from '../../db/types';
import {
  ARC_Y,
  BOSS_W,
  DEFAULT_PRESSURE,
  THRUST_Y,
  activeBounds,
  analyzeRange,
  describeExtent,
  describeSpan,
  addBend,
  boxFields,
  bulletHandles,
  bulletPath,
  bulletToward,
  bulletsFromParams,
  dodgeCheck,
  dragPieceEdge,
  drawPiece,
  hazardHits,
  lifetimeMs,
  moveBulletOrigin,
  moveBulletPoint,
  movePiece,
  moveRangeAll,
  newBullet,
  pieceHandles,
  removeBend,
  dragHandle,
  drawBox,
  effectiveParams,
  fieldsToParams,
  inspectSpot,
  makeContext,
  moveRange,
  movable,
  patternHazards,
  rangeBox,
  rangeReadout,
  newBossDefaults,
  newPattern,
  openWarnings,
  patternPressure,
  patternTerms,
  patternWarnings,
  rangeDrawing,
  rangeHandles,
  rangeScene,
  rangeWarnings,
  scanRange,
  setWarningMark,
  spotChecker,
  walkNeedMs,
} from './testkit';

const boss = newBossDefaults(); // 아레나 960×400, 보스 x=800(앞 768), 플레이어 32×56·속도 280·점프 120/700·회피 140/300/무적 200
const pat = (shape: PatternShape, extra: Partial<Pattern> = {}, params: Record<string, number | string> = {}): Pattern => {
  const p = newPattern(`p-${shape}`, shape);
  return { ...p, ...extra, params: { ...p.params, ...params } };
};
const SHAPES: PatternShape[] = ['projectile', 'arc', 'thrust', 'area', 'dash'];

describe('자리 하나 판정 (spotChecker)', () => {
  it('가까움·중간·멀음 검사와 같은 자리에서 같은 결과', () => {
    for (const shape of SHAPES) {
      const p = pat(shape);
      const sc = spotChecker(p, boss);
      for (const d of dodgeCheck(p, boss)) {
        const x = 768 - d.gapPx - 16;
        const c = sc.check(x);
        expect({ shape, ...c }).toEqual({ shape, hitWhenStill: d.hitWhenStill, walk: d.walk, dodge: d.dodge, jump: d.jump });
      }
    }
  });
});

describe('예전 패턴 (2026-12-01 전 값만 있음)', () => {
  it('새 값이 없으면 판정 모양이 예전과 같다', () => {
    const ctx = makeContext(boss, [], { kind: 'phase', phase: { id: 'x', patterns: [], sequence: [] } });
    const snap = { slot: 0, patternId: 'p', start: 0, facing: -1 as const, targetX: 160, targetY: 28, aim: Math.PI };
    const legacy = (shape: PatternShape, params: Record<string, number | string>): Pattern => ({ ...newPattern('p', shape), params });
    // 찌르기: 보스 앞(768)에서 시작, 가운데 높이 48
    expect(patternHazards(legacy('thrust', { length: 220, width: 40 }), snap, 0, ctx)[0].shape).toEqual({ kind: 'rect', x: 768 - 220, y: 28, w: 220, h: 40 });
    // 휘두르기: 가운데 높이 52.8, 수평
    expect(patternHazards(legacy('arc', { radius: 140, angleDeg: 120, direction: 'player' }), snap, 0, ctx)[0].shape).toMatchObject({ kind: 'sector', cy: ARC_Y, mid: Math.PI });
    // 범위: 높이 = 크기 × 0.8
    expect(patternHazards(legacy('area', { form: 'rect', size: 160, at: 'player' }), snap, 0, ctx)[0].shape).toEqual({ kind: 'rect', x: 80, y: 0, w: 160, h: 128 });
    // 돌진: 높이 = 보스 키
    expect(patternHazards(legacy('dash', { distance: 400, width: 60 }), snap, 0, ctx)[0].shape).toMatchObject({ h: 96 });
    // 화면에 보이는 값도 같은 값
    expect(effectiveParams(legacy('arc', { radius: 140, angleDeg: 120, direction: 'player' })).centerY).toBe(ARC_Y);
    expect(effectiveParams(legacy('area', { form: 'rect', size: 200, at: 'boss' })).height).toBe(160);
  });
});

describe('범위 위치·높이 값', () => {
  it('찌르기 시작 거리·가운데 높이, 휘두르기 기울기·중심 높이, 범위 가로 위치·높이, 돌진 높이', () => {
    const { ctx, snap } = rangeScene(pat('thrust'), boss, 160); // 보스는 왼쪽을 본다
    expect(patternHazards(pat('thrust', {}, { offset: 50, length: 200, centerY: 60, width: 60 }), snap, 0, ctx)[0].shape).toEqual({ kind: 'rect', x: 768 - 250, y: 30, w: 200, h: 60 });
    const arc = patternHazards(pat('arc', {}, { tiltDeg: 30, centerY: 70 }), snap, 0, ctx)[0].shape;
    expect(arc).toMatchObject({ kind: 'sector', cy: 70 });
    expect((arc as { mid: number }).mid).toBeCloseTo(Math.PI - Math.PI / 6, 9); // 왼쪽을 보며 위로 30°
    expect(patternHazards(pat('area', {}, { at: 'boss', shift: 100, height: 200 }), snap, 0, ctx)[0].shape).toEqual({ kind: 'rect', x: 800 - 100 - 80, y: 0, w: 160, h: 200 });
    expect(patternHazards(pat('dash', {}, { height: 40 }), snap, 0, ctx)[0].shape).toMatchObject({ h: 40 });
  });
});

describe('손잡이 · 그리기 · 옮기기', () => {
  const variants: Pattern[] = [
    ...SHAPES.map((s) => pat(s)),
    pat('projectile', {}, { aim: 'fixed', angleDeg: 200 }),
    pat('projectile', {}, { aim: 'spiral', angleDeg: 90, spreadDeg: 40 }),
    pat('area', {}, { form: 'circle', size: 200 }),
    pat('area', {}, { at: 'boss', shift: 50 }),
    pat('arc', {}, { direction: 'fixed', angleDeg: 90, tiltDeg: 20 }),
    pat('thrust', {}, { offset: 40, centerY: 70, width: 30 }),
  ];

  it('손잡이를 제자리에서 놓으면 값이 그대로다 (모든 모양, 보스 앞·뒤, 끌기 단위 1px·맞추지 않음)', () => {
    for (const unit of [0, 1]) {
      for (const dummyX of [160, 900]) {
        for (const p of variants) {
          const { ctx, snap } = rangeScene(p, boss, dummyX);
          for (const h of rangeHandles(p, ctx, snap)) {
            expect({ shape: p.shape, key: h.key, unit, params: dragHandle(p, h.key, h, ctx, snap, unit) }).toEqual({ shape: p.shape, key: h.key, unit, params: effectiveParams(p) });
          }
        }
      }
    }
  });

  it('찌르기: 끈 상자가 그대로 범위가 된다 (보스 앞 50~250px, 높이 30~90px)', () => {
    const p = pat('thrust');
    const { ctx, snap } = rangeScene(p, boss, 160);
    const front = 800 - BOSS_W / 2;
    const params = drawBox(p, { x: front - 250, y: 90 }, { x: front - 50, y: 30 }, ctx, snap);
    expect(params).toMatchObject({ offset: 50, length: 200, width: 60, centerY: 60 });
    const after = { ...p, params };
    expect(activeBounds(after, boss, 160)).toEqual({ x1: front - 250, x2: front - 50, y1: 30, y2: 90 });
    expect(boxFields(after, ctx, snap)).toEqual({ near: 50, far: 250, bottom: 30, top: 90 });
    expect(rangeReadout(after, ctx, snap)).toBe('보스 앞 50~250px · 높이 30~90px');
  });

  it('찌르기: 네 변 손잡이는 그 변만 움직인다', () => {
    const p = pat('thrust', {}, { offset: 50, length: 200, width: 60, centerY: 60 });
    const { ctx, snap } = rangeScene(p, boss, 160);
    const front = 800 - BOSS_W / 2;
    // 왼쪽 끝(먼 쪽)을 보스 앞 300px로 → 시작은 그대로 50
    expect(dragHandle(p, 'left', { x: front - 300, y: 0 }, ctx, snap)).toMatchObject({ offset: 50, length: 250 });
    // 오른쪽 끝(가까운 쪽)을 보스 앞 100px로 → 끝(250)은 그대로
    expect(dragHandle(p, 'right', { x: front - 100, y: 0 }, ctx, snap)).toMatchObject({ offset: 100, length: 150 });
    // 윗변 120 → 아랫변 30 그대로
    expect(dragHandle(p, 'top', { x: 0, y: 120 }, ctx, snap)).toMatchObject({ width: 90, centerY: 75 });
    // 아랫변 0 → 윗변 90 그대로
    expect(dragHandle(p, 'bottom', { x: 0, y: -20 }, ctx, snap)).toMatchObject({ width: 90, centerY: 45 });
    // 변이 서로 넘어가지 않는다
    expect(dragHandle(p, 'top', { x: 0, y: 0 }, ctx, snap)).toMatchObject({ width: 5 });
  });

  it('끌기 단위 5px: 끄는 변만 5의 배수에 맞고 나머지는 그대로', () => {
    const p = pat('thrust'); // 아랫변 28, 윗변 68
    const { ctx, snap } = rangeScene(p, boss, 160);
    expect(dragHandle(p, 'top', { x: 0, y: 71 }, ctx, snap, 5)).toMatchObject({ width: 42, centerY: 49 }); // 윗변 70, 아랫변 28 그대로
    expect(dragHandle(p, 'left', { x: 768 - 252, y: 0 }, ctx, snap, 5)).toMatchObject({ offset: 0, length: 250, width: 40, centerY: 48 });
  });

  it('끌기 단위: 1px이면 그대로, 25px이면 25 단위', () => {
    const p = pat('thrust');
    const { ctx, snap } = rangeScene(p, boss, 160);
    const front = 800 - BOSS_W / 2;
    expect(drawBox(p, { x: front - 237, y: 81 }, { x: front - 13, y: 27 }, ctx, snap, 1)).toMatchObject({ offset: 13, length: 224, width: 54, centerY: 54 });
    // 13 → 25, 237 → 225, 27 → 25, 81 → 75
    expect(drawBox(p, { x: front - 237, y: 81 }, { x: front - 13, y: 27 }, ctx, snap, 25)).toMatchObject({ offset: 25, length: 200, width: 50, centerY: 50 });
  });

  it('찌르기·범위는 잡고 옮기면 크기는 그대로 자리만 바뀐다', () => {
    const p = pat('thrust', {}, { offset: 50, length: 200, width: 60, centerY: 60 });
    const { ctx, snap } = rangeScene(p, boss, 160);
    expect(moveRange(p, { x: -40, y: 20 }, ctx, snap)).toMatchObject({ offset: 90, length: 200, width: 60, centerY: 80 });
    // 보스 쪽으로 너무 밀면 시작은 0에서 멈춘다
    expect(moveRange(p, { x: 500, y: 0 }, ctx, snap)).toMatchObject({ offset: 0 });
    const area = pat('area', {}, { at: 'boss', shift: 0, size: 160, height: 100 });
    const a = rangeScene(area, boss, 160);
    expect(moveRange(area, { x: -200, y: 50 }, a.ctx, a.snap)).toMatchObject({ shift: 200, size: 160, height: 100 });
    expect(movable(pat('dash'))).toBe(false);
    expect(moveRange(pat('arc'), { x: 0, y: 30 }, a.ctx, a.snap)).toMatchObject({ centerY: 85 });
  });

  it('사각 범위: 끈 상자의 가로가 폭·위치, 윗변이 높이 (아랫변은 바닥)', () => {
    const p = pat('area', {}, { at: 'boss' });
    const { ctx, snap } = rangeScene(p, boss, 160);
    const params = drawBox(p, { x: 300, y: 40 }, { x: 420, y: 210 }, ctx, snap);
    expect(params).toMatchObject({ size: 120, shift: 440, height: 210 });
    expect(patternHazards({ ...p, params }, snap, 0, ctx)[0].shape).toEqual({ kind: 'rect', x: 300, y: 0, w: 120, h: 210 });
    expect(boxFields({ ...p, params }, ctx, snap)).toEqual({ near: 348, far: 468, bottom: 0, top: 210 });
    // 위치 player면 보스 기준 숫자는 없다
    expect(boxFields(pat('area'), ctx, snap)).toBeNull();
  });

  it('보스 기준 숫자를 넣으면 맞추지 않고 그대로', () => {
    const p = pat('thrust');
    const { ctx, snap } = rangeScene(p, boss, 160);
    const params = fieldsToParams(p, { near: 12, far: 233, bottom: 31, top: 77 }, ctx, snap);
    expect(params).toMatchObject({ offset: 12, length: 221, width: 46, centerY: 54 });
    expect(boxFields({ ...p, params }, ctx, snap)).toEqual({ near: 12, far: 233, bottom: 31, top: 77 });
  });

  it('휘두르기: 반지름 손잡이는 반지름과 기울기, 그리기도 같음, 각도 손잡이', () => {
    const arc = pat('arc', {}, { centerY: 50 });
    const a = rangeScene(arc, boss, 160);
    // 보스에서 왼쪽 위 45°, 거리 200 → 반지름 200, 기울기 45
    const pt = { x: 800 - 200 * Math.SQRT1_2, y: 50 + 200 * Math.SQRT1_2 };
    expect(dragHandle(arc, 'radius', pt, a.ctx, a.snap)).toMatchObject({ radius: 200, tiltDeg: 45 });
    expect(drawBox(arc, { x: 0, y: 0 }, pt, a.ctx, a.snap)).toMatchObject({ radius: 200, tiltDeg: 45 });
    // 수평에서 위로 45° → 부채꼴 전체 90°
    expect(dragHandle(arc, 'angle', { x: 800 - 100, y: 50 + 100 }, a.ctx, a.snap).angleDeg).toBe(90);
  });

  it('돌진 거리·폭·높이, 탄막 방향, 둥근 범위 크기', () => {
    const dash = pat('dash');
    const d = rangeScene(dash, boss, 160);
    expect(dragHandle(dash, 'distance', { x: 800 - 500, y: 0 }, d.ctx, d.snap).distance).toBe(500);
    expect(dragHandle(dash, 'dashWidth', { x: 800 - 400 - 50, y: 0 }, d.ctx, d.snap).width).toBe(100);
    expect(dragHandle(dash, 'top', { x: 0, y: 61 }, d.ctx, d.snap).height).toBe(60);
    expect(drawBox(dash, { x: 700, y: 10 }, { x: 800 - 300, y: 70 }, d.ctx, d.snap)).toMatchObject({ distance: 300, height: 70 });

    const fixed = pat('projectile', {}, { aim: 'fixed' });
    const f = rangeScene(fixed, boss, 160);
    const muzzle = rangeDrawing(fixed, f.ctx, f.snap).paths[0];
    expect(dragHandle(fixed, 'direction', { x: muzzle.pts[0].x - 100, y: muzzle.pts[0].y + 100 }, f.ctx, f.snap).angleDeg).toBe(135);
    expect(drawBox(fixed, { x: 0, y: 0 }, { x: muzzle.pts[0].x - 100, y: muzzle.pts[0].y + 100 }, f.ctx, f.snap).angleDeg).toBe(135);

    const circle = pat('area', {}, { form: 'circle' });
    const c = rangeScene(circle, boss, 300); // 위치 player → 더미 발밑
    expect(dragHandle(circle, 'size', { x: 300 + 120, y: 0 }, c.ctx, c.snap).size).toBe(240);
  });

  it('플레이어가 보스 뒤에 있으면 보스가 돌아서고 범위도 오른쪽으로 나간다', () => {
    const p = pat('thrust');
    const { ctx, snap } = rangeScene(p, boss, 900);
    expect(snap.facing).toBe(1);
    expect(rangeBox(p, ctx, snap)).toMatchObject({ xl: 832, xr: 832 + 220 });
  });

  it('탄막 그리기: 조준 player면 탄 길이 플레이어 쪽, 탄 수만큼', () => {
    const p = pat('projectile');
    const { ctx, snap } = rangeScene(p, boss, 160);
    const paths = rangeDrawing(p, ctx, snap).paths;
    expect(paths).toHaveLength(5);
    for (const q of paths) expect(q.pts[q.pts.length - 1].x).toBeLessThan(q.pts[0].x);
    expect(rangeReadout(p, ctx, snap)).toBe('플레이어 조준 · 퍼짐 30° · 탄 5개');
  });
});

describe('범위 분석', () => {
  it('찌르기: 판정 테두리, 닿지 않는 자리, 보스 앞 거리', () => {
    const p = pat('thrust');
    const b = activeBounds(p, boss, 160)!;
    expect(b).toEqual({ x1: 768 - 220, x2: 768, y1: THRUST_Y - 20, y2: THRUST_Y + 20 });
    const s = scanRange(p, boss);
    // 플레이어 오른쪽 끝(x+16)이 548보다 왼쪽이면 안 닿는다
    for (const spot of s.spots) if (spot.x + 16 < 548 - 1) expect(spot.kind).toBe('safe');
    expect(s.hitPct).toBeGreaterThan(0);
    expect(s.hitPct).toBeLessThan(100);
  });

  it('범위(위치 player): 걸어서 빠져나가는 데 필요한 전조 ≈ (크기/2 + 몸 폭/2) ÷ 속도', () => {
    const p = pat('area', { telegraphMs: 100 });
    const need = walkNeedMs(p, boss, 300)!;
    const expected = ((80 + 16) / 280) * 1000; // 343ms
    expect(need).toBeGreaterThanOrEqual(expected - 20);
    expect(need).toBeLessThanOrEqual(expected + 30);
    expect(inspectSpot(p, boss, 300).walk).toBe(false);
    expect(inspectSpot({ ...p, telegraphMs: need + 20 }, boss, 300).walk).toBe(true);
    // 안 닿는 자리는 필요 없음
    expect(walkNeedMs(pat('thrust'), boss, 100)).toBeUndefined();
  });

  it('아레나 전체를 덮고 점프보다 높고 무적보다 길면 어디서도 못 피한다 → 경고', () => {
    const p = pat('area', { telegraphMs: 300, activeMs: 1000 }, { at: 'boss', size: 2000 });
    const a = analyzeRange(p, boss, { dummyX: 160 });
    expect(a.hitPct).toBe(100);
    expect(a.unavoidablePct).toBe(100);
    expect(a.walkNeedMs).toBeNull();
    expect(a.dummy.kind).toBe('none');
    const { ctx } = rangeScene(p, boss, 160);
    const ws = rangeWarnings(p, a, ctx);
    expect(ws.map((w) => w.kind)).toEqual(['unavoidable', 'counter']);
    expect(ws[0].message).toContain('보스 앞 0~');
  });

  it('의도한 대응이 점프인데 휘두르기가 점프보다 높으면 → 대응 경고. 대응이 패링이면 경고 없음', () => {
    const jumpArc = pat('arc', { counter: '점프' });
    const s = scanRange(jumpArc, boss);
    expect(s.counterFails.length).toBeGreaterThan(0);
    const { ctx } = rangeScene(jumpArc, boss, 160);
    expect(rangeWarnings(jumpArc, s, ctx).some((w) => w.kind === 'counter')).toBe(true);
    expect(scanRange({ ...jumpArc, counter: '패링' }, boss).counterFails).toEqual([]);
  });

  it('같은 입력이면 같은 결과, 압박도는 패턴 하나의 네 항', () => {
    const p = pat('projectile');
    expect(scanRange(p, boss)).toEqual(scanRange(p, boss));
    const a = analyzeRange(p, boss, { dummyX: 160 });
    const t = patternTerms(p, boss.player.maxHp);
    const w = DEFAULT_PRESSURE.weights;
    expect(a.terms).toEqual(t);
    expect(a.pressure).toBeCloseTo(10 * (w.D * t.D + w.R * t.R + w.H * t.H + w.P * t.P), 6);
    expect(patternPressure(p, boss.player.maxHp).pressure).toBe(a.pressure);
  });

  it('자리 구간을 보스와의 거리로 쓴다', () => {
    const { ctx } = rangeScene(pat('thrust'), boss, 160);
    expect(describeSpan({ x1: 400, x2: 600 }, ctx)).toBe('보스 앞 152~352px');
    expect(describeSpan({ x1: 880, x2: 944 }, ctx)).toBe('보스 뒤 32~96px');
    expect(describeSpan({ x1: 700, x2: 900 }, ctx)).toBe('보스 앞 0~52px, 보스 뒤 0~52px');
    // 판정 범위: 찌르기 220px은 보스 앞 0~220px
    const b = activeBounds(pat('thrust'), boss, 160)!;
    expect(describeExtent(b.x1, b.x2, ctx)).toBe('보스 앞 0~220px');
    expect(describeExtent(700, 900, ctx)).toBe('보스 앞 0~68px · 보스 몸 · 보스 뒤 0~68px');
  });
});

describe('경고 처리 (의도함 · 무시)', () => {
  it('처리한 경고에는 mark가 붙고, 열린 경고에서 빠진다', () => {
    const p = pat('thrust', { telegraphMs: 100, recoveryMs: 0 });
    expect(openWarnings(patternWarnings(p)).map((w) => w.kind)).toEqual(['telegraph', 'recovery']);
    const marked = { ...p, ...setWarningMark(p, 'telegraph', '의도함') };
    const ws = patternWarnings(marked);
    expect(ws.find((w) => w.kind === 'telegraph')?.mark).toBe('의도함');
    expect(openWarnings(ws).map((w) => w.kind)).toEqual(['recovery']);
    const both = { ...marked, ...setWarningMark(marked, 'recovery', '무시') };
    expect(openWarnings(patternWarnings(both))).toEqual([]);
    // 되돌리기: 마지막 처리를 지우면 warningMarks가 없어진다
    const back = { ...both, ...setWarningMark({ ...both, ...setWarningMark(both, 'telegraph', undefined) }, 'recovery', undefined) };
    expect(back.warningMarks).toBeUndefined();
    expect(openWarnings(patternWarnings(back))).toHaveLength(2);
  });

  it('범위 경고에도 처리가 붙는다', () => {
    const p = pat('area', { telegraphMs: 300, activeMs: 1000, warningMarks: { unavoidable: '무시' } }, { at: 'boss', size: 2000 });
    const { ctx } = rangeScene(p, boss, 160);
    const ws = rangeWarnings(p, scanRange(p, boss), ctx);
    expect(ws.find((w) => w.kind === 'unavoidable')?.mark).toBe('무시');
    expect(openWarnings(ws).map((w) => w.kind)).toEqual(['counter']);
  });
});

describe('빈 칸 · 안쪽 빈 반지름 · 더한 상자', () => {
  it('찌르기 안의 빈 칸에 몸이 다 들어가면 안 맞고, 걸치면 맞는다 (정확한 계산)', () => {
    // 찌르기: 보스 앞 0~220 (x 548~768), 높이 28~68. 빈 칸: 보스 앞 80~140 (x 628~688), 바닥~200
    const p = pat('thrust', { cuts: [{ id: 'c1', from: 80, to: 140, bottom: 0, top: 200 }] });
    const sc = spotChecker(p, boss);
    expect(sc.hit(658)).toBe(false); // 몸 642~674 → 빈 칸 안
    expect(sc.hit(620)).toBe(true); // 몸 604~636 → 604~628은 찌르기
    expect(sc.hit(600)).toBe(true);
    const { ctx, snap } = rangeScene(p, boss, 160);
    expect(hazardHits(patternHazards(p, snap, 600, ctx)[0], { kind: 'rect', x: 642, y: 0, w: 32, h: 56 })).toBe(false);
  });

  it('둥근 범위에 안쪽 빈 반지름을 두면 가운데는 안전하다 (도넛)', () => {
    const p = pat('area', {}, { form: 'circle', at: 'boss', size: 400, innerRadius: 120 });
    const sc = spotChecker(p, boss);
    expect(sc.hit(800)).toBe(false); // 몸 모서리까지 보스 가운데에서 58px 안
    expect(sc.hit(640)).toBe(true); // 144~176px
    expect(sc.hit(560)).toBe(false); // 200px 밖
    expect(sc.hit(800 - 105)).toBe(true); // 몸 오른쪽 끝은 안, 왼쪽은 링에 걸침
  });

  it('휘두르기 안쪽 빈 반지름', () => {
    const p = pat('arc', {}, { radius: 200, innerRadius: 100, angleDeg: 180 });
    const sc = spotChecker(p, boss);
    expect(sc.hit(800 - 32 - 16 - 10)).toBe(false); // 보스 바로 앞: 안쪽 빈 곳
    expect(sc.hit(800 - 150)).toBe(true);
  });

  it('더한 상자는 같은 시간에 따로 맞는다 (꺾인 모양)', () => {
    const p = pat('thrust', { extras: [{ id: 'e1', from: 300, to: 360, bottom: 0, top: 40 }] });
    const sc = spotChecker(p, boss);
    expect(sc.hit(768 - 330)).toBe(true);
    expect(sc.hit(768 - 270)).toBe(false); // 찌르기(0~220)와 상자(300~360) 사이
    const { ctx, snap } = rangeScene(p, boss, 160);
    const hz = patternHazards(p, snap, 600, ctx);
    expect(hz).toHaveLength(2);
    expect(hz.every((h) => h.key === hz[0].key)).toBe(true); // 한 번 공격에 한 번만 맞음
    const d = rangeDrawing(p, ctx, snap);
    expect(d.zones).toHaveLength(1);
    expect(d.extras[0].rect).toEqual({ kind: 'rect', x: 768 - 360, y: 0, w: 60, h: 40 });
  });

  it('상자 그리기·옮기기·변 끌기 (기준점에서 보는 쪽으로 잰 값)', () => {
    const p = pat('thrust');
    const { ctx, snap } = rangeScene(p, boss, 160);
    const pc = drawPiece('n', p, { x: 768 - 140, y: 0 }, { x: 768 - 80, y: 200 }, ctx, snap);
    expect(pc).toEqual({ id: 'n', from: 80, to: 140, bottom: 0, top: 200 });
    expect(movePiece(pc, { x: -20, y: -30 }, p, ctx, snap)).toEqual({ id: 'n', from: 100, to: 160, bottom: 0, top: 200 });
    expect(movePiece(pc, { x: 0, y: 20 }, p, ctx, snap)).toEqual({ id: 'n', from: 80, to: 140, bottom: 20, top: 220 });
    expect(dragPieceEdge(pc, 'top', { x: 0, y: 151 }, p, ctx, snap)).toEqual({ id: 'n', from: 80, to: 140, bottom: 0, top: 150 });
    expect(dragPieceEdge(pc, 'left', { x: 768 - 201, y: 0 }, p, ctx, snap)).toEqual({ id: 'n', from: 80, to: 200, bottom: 0, top: 200 });
    for (const h of pieceHandles(pc, p, ctx, snap)) expect(dragPieceEdge(pc, h.key, h, p, ctx, snap, 1)).toEqual(pc);
  });

  it('찌르기를 옮기면 더한 상자·빈 칸도 같이 옮겨진다. 범위는 가운데 기준이라 그대로 따라감', () => {
    const p = pat('thrust', { extras: [{ id: 'e', from: 300, to: 360, bottom: 0, top: 40 }], cuts: [{ id: 'c', from: 50, to: 60, bottom: 0, top: 100 }] });
    const { ctx, snap } = rangeScene(p, boss, 160);
    const moved = moveRangeAll(p, { x: -40, y: 10 }, ctx, snap);
    expect(moved.params).toMatchObject({ offset: 40, centerY: 58 });
    expect(moved.extras).toEqual([{ id: 'e', from: 340, to: 400, bottom: 10, top: 50 }]);
    expect(moved.cuts).toEqual([{ id: 'c', from: 90, to: 100, bottom: 10, top: 110 }]);
    const area = pat('area', { cuts: [{ id: 'c', from: -10, to: 10, bottom: 0, top: 50 }] }, { at: 'boss' });
    const a = rangeScene(area, boss, 160);
    expect(moveRangeAll(area, { x: -100, y: 0 }, a.ctx, a.snap)).toEqual({ params: expect.objectContaining({ shift: 100 }) });
  });
});

describe('탄 하나하나 · 꺾이는 탄', () => {
  const T = 500;
  it('지나가는 점에서 꺾인다', () => {
    // 앞으로 100px 간 뒤 아래로 꺾임 (보스는 왼쪽을 봄)
    const b = { ...newBullet('b'), origin: { x: 0, y: 58 }, points: [{ x: 100, y: 0 }, { x: 100, y: -58 }] };
    const p = pat('projectile', { bullets: [b] });
    const { ctx, snap } = rangeScene(p, boss, 160);
    const at = (ms: number) => patternHazards(p, snap, T + ms, ctx).find((h) => h.phase === 'active')!.shape as { cx: number; cy: number };
    expect(at(125)).toMatchObject({ cx: 750, cy: 58 }); // 50px 앞
    const q = at(375); // 150px: 앞 100 + 아래 50
    expect(q.cx).toBeCloseTo(700, 6);
    expect(q.cy).toBeCloseTo(8, 6);
    // 마지막 점을 지나면 그 방향(아래)으로 계속 → 바닥 밑으로 나가면 사라짐
    expect(patternHazards(p, snap, T + 600, ctx).filter((h) => h.phase === 'active')).toHaveLength(0);
    // 전조 동안 길이 선으로 보인다
    expect(patternHazards(p, snap, 100, ctx).filter((h) => h.shape.kind === 'line')).toHaveLength(2);
  });

  it('한꺼번에 값을 하나하나로 바꿔도 탄이 똑같이 날아간다 (조준 player·fixed·spiral, 보스 앞·뒤)', () => {
    const variants = [pat('projectile'), pat('projectile', {}, { aim: 'fixed', angleDeg: 200, spreadDeg: 40 }), pat('projectile', {}, { aim: 'spiral', angleDeg: 90, spreadDeg: 50 })];
    let n = 0;
    for (const dummyX of [160, 900]) {
      for (const p of variants) {
        const { ctx, snap } = rangeScene(p, boss, dummyX);
        const q = { ...p, bullets: bulletsFromParams(p, snap, () => `b${n++}`) };
        for (const ms of [T + 50, T + 230, T + 610]) {
          const a = patternHazards(p, snap, ms, ctx).filter((h) => h.phase === 'active').map((h) => h.shape as { cx: number; cy: number });
          const b = patternHazards(q, snap, ms, ctx).filter((h) => h.phase === 'active').map((h) => h.shape as { cx: number; cy: number });
          expect(b.length).toBe(a.length);
          a.forEach((s, k) => {
            expect(b[k].cx).toBeCloseTo(s.cx, 0);
            expect(b[k].cy).toBeCloseTo(s.cy, 0);
          });
        }
      }
    }
  });

  it('손잡이: 지나가는 점·발사 위치 옮기기, 새 탄, 꺾는 점 더하기·빼기 (조준을 켜도 점이 그 자리로)', () => {
    for (const aim of [false, true]) {
      const b = { ...newBullet('b'), aim, points: [{ x: 100, y: 0 }, { x: 200, y: 50 }] };
      const p = pat('projectile', { bullets: [b] });
      const { ctx, snap } = rangeScene(p, boss, 160);
      const moved = moveBulletPoint(b, 1, { x: 500, y: 150 }, ctx, snap, 1);
      const pts = bulletPath(moved, snap, ctx);
      expect(pts[2].x).toBeCloseTo(500, 0);
      expect(pts[2].y).toBeCloseTo(150, 0);
      for (const h of bulletHandles(b, ctx, snap)) {
        const again = h.key === 'origin' ? moveBulletOrigin(b, h, ctx, snap, 0) : moveBulletPoint(b, h.key, h, ctx, snap, 0);
        expect(bulletPath(again, snap, ctx).map((q) => [Math.round(q.x * 1000), Math.round(q.y * 1000)])).toEqual(bulletPath(b, snap, ctx).map((q) => [Math.round(q.x * 1000), Math.round(q.y * 1000)]));
      }
    }
    const b = newBullet('b');
    const { ctx, snap } = rangeScene(pat('projectile'), boss, 160);
    expect(moveBulletOrigin(b, { x: 700, y: 121 }, ctx, snap).origin).toEqual({ x: 100, y: 120 });
    const t = bulletToward('n', b, { x: 800 - 100, y: 158 }, ctx, snap);
    expect(t).toMatchObject({ id: 'n', speed: 400, points: [{ x: 100, y: 100 }] });
    const bent = addBend(b);
    expect(bent.points).toEqual([{ x: 100, y: 0 }, { x: 200, y: 0 }]);
    expect(removeBend(bent, 1).points).toEqual([{ x: 100, y: 0 }]);
    expect(removeBend(removeBend(bent, 1), 0).points).toHaveLength(1); // 첫 방향 점은 남김
  });

  it('하나하나 탄도 피할 수 있나 검사와 분석에 그대로 쓰인다', () => {
    // 바닥 높이로 플레이어 쪽으로 오는 탄 하나 → 점프로 넘을 수 있음
    const b = { ...newBullet('b'), origin: { x: 0, y: 10 }, points: [{ x: 100, y: 0 }], radius: 6 };
    const p = pat('projectile', { bullets: [b] });
    const s = inspectSpot(p, boss, 300);
    expect(s.hitWhenStill).toBe(true);
    expect(s.jump).toBe(true);
    expect(lifetimeMs(p, rangeScene(p, boss, 160).ctx)).toBeGreaterThan(T + (800 / 400) * 1000);
  });
});
