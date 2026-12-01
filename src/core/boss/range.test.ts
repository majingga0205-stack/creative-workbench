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
  dodgeCheck,
  dragHandle,
  drawTo,
  inspectSpot,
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

describe('손잡이', () => {
  it('손잡이를 제자리에서 놓으면 값이 그대로다 (모든 모양, 보스 앞·뒤)', () => {
    const variants: Pattern[] = [
      ...SHAPES.map((s) => pat(s)),
      pat('projectile', {}, { aim: 'fixed', angleDeg: 200 }),
      pat('projectile', {}, { aim: 'spiral', angleDeg: 90, spreadDeg: 40 }),
      pat('area', {}, { form: 'circle', size: 200 }),
      pat('area', {}, { at: 'boss' }),
      pat('arc', {}, { direction: 'fixed', angleDeg: 90 }),
    ];
    for (const dummyX of [160, 900]) {
      for (const p of variants) {
        const { ctx, snap } = rangeScene(p, boss, dummyX);
        for (const h of rangeHandles(p, ctx, snap)) {
          expect({ shape: p.shape, key: h.key, params: dragHandle(p, h.key, h, ctx, snap) }).toEqual({ shape: p.shape, key: h.key, params: p.params });
        }
      }
    }
  });

  it('찌르기: 길이·폭 손잡이와 빈 곳 끌기', () => {
    const p = pat('thrust');
    const { ctx, snap } = rangeScene(p, boss, 160); // 플레이어가 왼쪽 → 보스는 왼쪽을 본다
    const front = 800 - BOSS_W / 2;
    expect(dragHandle(p, 'length', { x: front - 301, y: 0 }, ctx, snap).length).toBe(300);
    expect(dragHandle(p, 'width', { x: 0, y: THRUST_Y + 31 }, ctx, snap).width).toBe(60);
    expect(drawTo(p, { x: front - 150, y: THRUST_Y - 25 }, ctx, snap)).toMatchObject({ length: 150, width: 50 });
    // 아주 짧게 끌어도 최소값
    expect(dragHandle(p, 'length', { x: front + 50, y: 0 }, ctx, snap).length).toBe(10);
  });

  it('플레이어가 보스 뒤에 있으면 보스가 돌아서고 손잡이도 오른쪽에 있다', () => {
    const p = pat('thrust');
    const { ctx, snap } = rangeScene(p, boss, 900);
    expect(snap.facing).toBe(1);
    const len = rangeHandles(p, ctx, snap).find((h) => h.key === 'length')!;
    expect(len.x).toBe(800 + BOSS_W / 2 + 220);
  });

  it('휘두르기 반지름·각도, 돌진 거리·폭, 탄막 방향·퍼짐, 범위 크기', () => {
    const arc = pat('arc');
    const a = rangeScene(arc, boss, 160);
    expect(dragHandle(arc, 'radius', { x: 800 - 200, y: ARC_Y }, a.ctx, a.snap).radius).toBe(200);
    // 위쪽 45° → 부채꼴 전체 90°
    expect(dragHandle(arc, 'angle', { x: 800 - 100, y: ARC_Y + 100 }, a.ctx, a.snap).angleDeg).toBe(90);

    const dash = pat('dash');
    const d = rangeScene(dash, boss, 160);
    expect(dragHandle(dash, 'distance', { x: 800 - 500, y: 0 }, d.ctx, d.snap).distance).toBe(500);
    expect(dragHandle(dash, 'dashWidth', { x: 800 - 400 - 50, y: 0 }, d.ctx, d.snap).width).toBe(100);

    const fixed = pat('projectile', {}, { aim: 'fixed' });
    const f = rangeScene(fixed, boss, 160);
    const muzzle = rangeDrawing(fixed, f.ctx, f.snap).paths[0];
    expect(dragHandle(fixed, 'direction', { x: muzzle.x1 - 100, y: muzzle.y1 + 100 }, f.ctx, f.snap).angleDeg).toBe(135);
    expect(drawTo(fixed, { x: muzzle.x1 - 100, y: muzzle.y1 + 100 }, f.ctx, f.snap).angleDeg).toBe(135);

    const area = pat('area');
    const ar = rangeScene(area, boss, 300); // 위치 player → 더미 발밑
    expect(dragHandle(area, 'size', { x: 300 + 120, y: 10 }, ar.ctx, ar.snap).size).toBe(240);
    expect(dragHandle(area, 'size', { x: 300 + 10, y: 200 }, ar.ctx, ar.snap).size).toBe(250); // 높이로 끌면 높이 = 크기×0.8
  });

  it('탄막 그리기: 조준 player면 탄 길이 플레이어 쪽, 탄 수만큼', () => {
    const p = pat('projectile');
    const { ctx, snap } = rangeScene(p, boss, 160);
    const paths = rangeDrawing(p, ctx, snap).paths;
    expect(paths).toHaveLength(5);
    for (const q of paths) expect(q.x2).toBeLessThan(q.x1);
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
